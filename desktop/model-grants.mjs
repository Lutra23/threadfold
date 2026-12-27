import { createResponder, respond } from '../runtime/agent.mjs';

import { createPrompt } from '../runtime/prompt/template.mjs';

// Only the main process supplies confirmed profiles. Grants never survive restart.
export function modelGrants() {
  const grants = new Map();
  function revoke(scope) {
    const grant = grants.get(scope);
    if (!grant) return;
    grants.delete(scope);
    grant.profile.revoke();
    grant.controller.abort();
  }
  function clear() {
    for (const scope of grants.keys()) revoke(scope);
  }
  function enable(scope, profile, prompt, report, readers) {
    if (!scope || grants.has(scope)) throw new Error('INVALID_GRANT');
    const controller = new AbortController();
    const stats = { current: null };
    const observe = sample => {
      const row = stats.current;
      if (row?.id === sample.runId) {
        row.total.requests++;
        for (const key of ['input', 'output']) {
          const n = sample.usage[key];
          row.total[key] = n == null || row.total[key] == null ? null : row.total[key] + n;
        }
      }
      return report?.(sample);
    };
    const execute = createResponder(profile, prompt, observe, readers);
    grants.set(scope, { profile, controller, execute, stats, report: observe, prompt, readers, sources: new Map(), runs: new Set() });
  }
  function setSource(scope, identity, kind, value) {
    const grant = grants.get(scope);
    if (!grant || identity !== grant.controller.signal || !['tools', 'memory'].includes(kind)) throw new Error('FORBIDDEN');
    const old = grant.sources.get(kind);
    grant.sources.delete(kind);
    old?.controller.abort();
    if (value != null) grant.sources.set(kind, { value, controller: new AbortController() });
  }
  async function executeForTopic(scope, input) {
    const grant = grants.get(scope);
    if (!grant) return respond(input);
    const { turns } = input.history;
    // A dialog can race an offline send. Never project a turn from before approval.
    if (turns.at(-1)?.runId !== input.runId || turns.slice(0, -1).some(t => !grant.runs.has(t.runId))) {
      revoke(scope);
      throw new Error('FORBIDDEN');
    }
    grant.runs.add(input.runId);
    const total = { requests: 0, reads: 0, input: 0, output: 0 };
    grant.stats.current = { id: input.runId, total };
    const signal = AbortSignal.any([input.signal, grant.controller.signal,
      ...Array.from(grant.sources.values(), s => s.controller.signal)]);
    if (grant.sources.size) {
      const recall = grant.sources.get('memory')?.value;
      const query = turns.at(-1).user;
      const memory = recall && createPrompt({
        system: 'You are a helpful assistant.<---VCP记忆思维区Start--->{{Recall}}<---VCP记忆思维区End--->',
        data: { Recall: ({ signal }) => recall(query, signal) },
      });
      const prompt = memory && grant.prompt ? {
        signal: grant.prompt.signal,
        async snapshot(signal) {
          const base = await grant.prompt.snapshot(signal);
          const extra = await memory.snapshot(signal);
          return { ...base, tail: [base.tail, extra.tail].filter(Boolean).join('\n') };
        },
      } : memory || grant.prompt;
      const execute = createResponder(grant.profile, prompt, grant.report,
        grant.sources.get('tools')?.value.map(reader => ({ ...reader,
          async read(...args) {
            const result = await reader.read(...args);
            total.reads++;
            return result;
          },
        })) ?? grant.readers);
      return execute({ ...input, signal });
    }
    return grant.execute({ ...input, signal });
  }
  return Object.freeze({ enable, revoke, clear, executeForTopic, setSource,
    usage(scope) {
      const total = grants.get(scope)?.stats.current?.total;
      return total?.requests ? { ...total } : null;
    },
    memoryStatus: scope => grants.get(scope)?.sources.get('memory')?.value.status?.() ?? null,
    endpoint: scope => grants.get(scope)?.profile.config.baseUrl,
    hasSource: (scope, kind) => grants.get(scope)?.sources.has(kind) ?? false,
    identity: scope => grants.get(scope)?.controller.signal,
    enabled: scope => grants.has(scope) });
}
