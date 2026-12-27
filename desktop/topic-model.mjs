import { isDeepStrictEqual } from 'node:util';
import { createResponder, respond } from '../runtime/agent.mjs';

export function createTopicModel(publish, search = null) {
  let active = null;

  function state() {
    return { modelId: active?.profile.config.modelId ?? null, online: !!active?.online, usage: active?.usage ?? null };
  }

  function notify() {
    try { publish(state()); } catch { /* A disposed window cannot undo a grant change. */ }
  }

  function replace(next) {
    const previous = active;
    active = next;
    if (previous) {
      previous.controller.abort();
      previous.profile.revoke();
      previous.resources?.revoke();
    }
    notify();
  }

  // Rebind on permission changes, never per turn: each responder owns its prefix meter.
  function bind(grant, note, memory) {
    const controller = new AbortController();
    const prompt = grant.prompt;
    const source = memory ? {
      signal: prompt?.signal,
      async snapshot(signal, user) {
        const base = await prompt?.snapshot(signal);
        const hits = memory.recall(user, signal);
        return { ...base, tail: [base?.tail, hits].filter(Boolean).join('\n') };
      },
    } : prompt;
    const readers = note ? [{ ...note.reader, read(args, signal) {
      const text = note.reader.read(args, signal);
      grant.current.reads++;
      return text;
    } }] : [];
    if (search) readers.push(search);
    const run = createResponder(grant.profile, source, ({ runId, usage }) => {
      const row = grant.current;
      if (active !== grant || controller.signal.aborted || row?.id !== runId) return;
      if (!row.total) row.total = { ...usage };
      else for (const key of Object.keys(usage)) {
        const a = row.total[key], b = usage[key];
        row.total[key] = a == null || b == null || !Number.isSafeInteger(a + b) ? null : a + b;
      }
      row.requests++;
    }, readers);
    grant.controller?.abort();
    Object.assign(grant, { controller, run, note, memory });
  }

  function activate(profile, prompt, resources) {
    const grant = { profile, prompt, resources, usage: null, online: true, runs: new Set() };
    bind(grant);
    replace(grant);
  }

  function sources() {
    return { tools: active?.note?.name ?? null, memory: active?.memory?.recall.status() ?? null };
  }

  function setSource(signal, kind, value) {
    if (!active || signal !== active.controller.signal || signal.aborted) throw new Error('FORBIDDEN');
    if (kind === 'tools') bind(active, value, active.memory);
    else if (kind === 'memory') bind(active, active.note, value);
    else throw new Error('INVALID_SOURCE');
  }

  function select(online) {
    active.online = online;
    notify();
  }

  function revoke() {
    if (active) replace(null);
  }

  async function execute(input) {
    const grant = active;
    if (!grant?.online) return respond(input);

    // Offline turns can sit between two online turns. Never replay them on resume.
    grant.runs.add(input.runId);
    const row = grant.current = { id: input.runId, requests: 0, reads: 0 };
    const signal = AbortSignal.any([input.signal, grant.controller.signal]);
    let answer;
    try {
      answer = await grant.run({
        ...input, signal, history: { turns: input.history.turns.filter(turn => grant.runs.has(turn.runId)) },
        delta(chunk) { if (!signal.aborted) input.delta(chunk); },
      });
    } finally {
      if (active === grant && grant.current === row && row.total && !signal.aborted) {
        const latest = grant.note ? { ...row.total, requests: row.requests, reads: row.reads } :
          Object.values(row.total).some(n => n !== null) ? row.total : null;
        if (!isDeepStrictEqual(grant.usage, latest)) {
          grant.usage = latest;
          notify();
        }
      }
    }
    signal.throwIfAborted();
    return answer;
  }

  return { execute, activate, select, revoke, state, sources, setSource,
    get identity() { return active?.controller.signal; }, get config() { return active?.profile.config; } };
}
