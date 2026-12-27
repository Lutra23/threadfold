import { join } from 'node:path';
import { openHistory } from './history.mjs';
import { createSession } from './session.mjs';

export function topicSessions(root, registry, topics, notify, open = openHistory, executeForTopic) {
  const pending = new Map();
  let closing = false;
  async function select(agentId, id) {
    const row = registry.select(agentId, id);
    if (row.error || topics.has(row.scope)) return row;
    if (closing) return { error: 'CLOSED' };
    const { scope } = row;
    if (!pending.has(scope)) {
      // Only validated registry IDs reach the filesystem, never the opaque scope.
      const path = join(root, `topic-${row.agentId}-${row.id}`);
      pending.set(scope, open(path).then(history => {
        // Resolve on each run: an already open topic can gain or lose authorization.
        const execute = executeForTopic && (run => executeForTopic(scope, run));
        topics.set(scope, createSession(history, event => notify(scope, event), execute));
      }).finally(() => pending.delete(scope)));
    }
    await pending.get(scope);
    return closing ? { error: 'CLOSED' } : registry.select(agentId, id);
  }
  async function close() {
    closing = true;
    await Promise.allSettled(pending.values());
    return Promise.all([...topics.values()].map(session => session.close()));
  }
  function resume() {
    for (const session of topics.values()) session.resume();
    closing = false;
  }
  return { directory: { ...registry, select }, close, resume };
}
