import { randomUUID } from 'node:crypto';
import { isId, isText } from './history.mjs';
import { respond } from './agent.mjs';

// One instance per registered scope. No writer other than this session.
export function createSession(history, notify = () => {}, execute = respond, deadline = 30000) {
  // Identity only; no topic name, path or durable telemetry ID.
  const meterScope = Object.freeze({});
  let active;
  let closing = false;
  function publish(run, type) {
    const event = { type, runId: run.runId, seq: ++run.seq };
    try { notify(event); } catch { /* A disposed window is not a failed run. */ }
  }
  function snapshot(known) {
    const run = active;
    const live = run && run.phase !== 'starting' ? {
      runId: run.runId, seq: run.seq, phase: run.phase, text: run.text,
    } : null;
    return known !== undefined && known === history.revision ? { revision: known, live } : { ...history.read(), live };
  }
  async function commit(run) {
    run.phase = 'saving';
    try {
      await history.finish(run.runId, run.revision, run.status, run.text);
      active = undefined;
      publish(run, 'settled');
      return true;
    } catch {
      run.phase = 'unsaved';
      publish(run, 'unsaved');
      return false;
    }
  }
  async function drive(run) {
    const { signal } = run.controller;
    const timer = setTimeout(() => run.controller.abort('timeout'), deadline);
    const aborted = Promise.withResolvers();
    const interrupt = () => aborted.resolve(null);
    signal.addEventListener('abort', interrupt, { once: true });
    function delta(chunk) {
      if (active !== run || signal.aborted || run.phase !== 'running') return;
      if (typeof chunk !== 'string' || run.text.length + chunk.length > 8192) return run.controller.abort('limit');
      run.text += chunk;
      publish(run, 'text');
    }
    try {
      signal.throwIfAborted();
      const answer = await Promise.race([aborted.promise, execute({ history: history.read(), runId: run.runId, signal, delta, meterScope })]);
      signal.throwIfAborted();
      if (!isText(answer)) throw new Error('INVALID_REPLY');
      run.text = answer;
      run.status = 'completed';
    } catch {
      run.status = signal.reason === 'stop' ? 'cancelled' : 'failed';
      run.text = '';
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', interrupt);
    }
    return commit(run);
  }
  function send(input) {
    if (closing) return { error: 'CLOSED' };
    const { requestId, user, revision } = input;
    if (!isId(requestId) || !isText(user) || !Number.isSafeInteger(revision) || revision < 0) return { error: 'INVALID' };
    if (active?.requestId === requestId) return active.user === user ? active.ack : { error: 'CONFLICT' };
    const prior = history.receipt(requestId, user);
    if (prior) return prior;
    if (active) return { error: active.phase === 'unsaved' ? 'UNSAVED' : 'BUSY' };
    if (revision !== history.revision) return { error: 'STALE' };
    const run = { requestId, user, runId: randomUUID(), controller: new AbortController(),
      revision: revision + 1, phase: 'starting', seq: 0, text: '' };
    active = run;
    run.ack = history.begin({ requestId, user, revision }, run.runId).then(() => {
      run.phase = 'running';
      publish(run, 'started');
      run.done = drive(run);
      return { runId: run.runId, revision: run.revision, status: 'pending' };
    }, error => {
      active = undefined;
      return { error: error.code === 'ENOSPC' || error.message === 'FULL' ? 'FULL' : 'STORAGE' };
    });
    return run.ack;
  }
  function stop(runId) {
    if (active?.runId !== runId || active?.phase !== 'running') return false;
    active.controller.abort('stop');
    return true;
  }
  function retry(runId) {
    if (active?.phase !== 'unsaved' || active.runId !== runId) return false;
    return active.done = commit(active);
  }
  async function close() {
    closing = true;
    const run = active;
    if (!run) return true;
    if (['starting', 'running'].includes(run.phase)) run.controller.abort('stop');
    await run.ack;
    return run.done ?? true;
  }
  function resume() { closing = false; }
  return { snapshot, send, stop, retry, close, resume };
}
