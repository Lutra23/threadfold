import { createResponder, respond } from '../runtime/agent.mjs';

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
    const execute = createResponder(profile, prompt, report, readers);
    grants.set(scope, { profile, controller, execute, runs: new Set() });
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
    const signal = AbortSignal.any([input.signal, grant.controller.signal]);
    return grant.execute({ ...input, signal });
  }
  return Object.freeze({ enable, revoke, clear, executeForTopic, enabled: scope => grants.has(scope) });
}
