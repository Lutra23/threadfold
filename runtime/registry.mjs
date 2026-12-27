import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { isId } from './history.mjs';

const validName = name => typeof name === 'string' && name.length <= 128 && !!name.trim();
const scopeOf = (agentId, id) => `${agentId}:${id}`;

function parse(raw) {
  const doc = JSON.parse(raw);
  const ids = new Set();
  function valid(row) {
    if (!isId(row?.id) || ids.has(row.id) || !validName(row.name)) return false;
    ids.add(row.id);
    return true;
  }
  if (doc?.version !== 1 || !Array.isArray(doc.agents) || !Array.isArray(doc.topics) ||
      !doc.agents.every(a => valid(a) && Object.keys(a).length === 2) ||
      !doc.topics.every(t => valid(t) && Object.keys(t).length === 4 &&
        doc.agents.some(a => a.id === t.agentId) && t.scope === scopeOf(t.agentId, t.id))) {
    throw new Error('INVALID_REGISTRY');
  }
  return doc;
}

// One handle per data root, owned by the main process. Readers see only committed rows.
export async function openRegistry(root, io = fs) {
  await io.mkdir(root, { recursive: true, mode: 0o700 });
  const path = join(root, 'registry.json');
  let state;
  try {
    state = parse(await io.readFile(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    state = { version: 1, agents: [], topics: [] };
  }

  let tail = Promise.resolve();
  function write(name, change) {
    const task = tail.then(async () => {
      if (!validName(name)) return { error: 'INVALID' };
      const next = structuredClone(state);
      const row = change(next, name.trim());
      if (!row) return { error: 'FORBIDDEN' };
      const tmp = `${path}.${randomUUID()}.tmp`;
      try {
        await io.writeFile(tmp, JSON.stringify(next), { flag: 'wx', mode: 0o600 });
        // A Windows file indexer can briefly deny replacement. Never replay change().
        for (let retry = 0; ; retry++) {
          try {
            await io.rename(tmp, path);
            break;
          } catch (error) {
            if (retry >= 3 || !['EPERM', 'EBUSY'].includes(error.code)) throw error;
            await delay(15 * 2 ** retry);
          }
        }
      } catch (error) {
        await io.unlink(tmp).catch(() => {});
        throw error;
      }
      state = next;
      return { ...row };
    });
    tail = task.catch(() => {});
    return task;
  }

  function rename(row, name) {
    if (row) row.name = name;
    return row;
  }
  const owned = (doc, agentId, id) => doc.topics.find(t => t.agentId === agentId && t.id === id);
  return {
    listAgents: () => structuredClone(state.agents),
    listTopics: agentId => state.agents.some(a => a.id === agentId)
      ? structuredClone(state.topics.filter(t => t.agentId === agentId)) : { error: 'FORBIDDEN' },
    select: (agentId, id) => structuredClone(owned(state, agentId, id) ?? { error: 'FORBIDDEN' }),
    createAgent: name => write(name, (doc, name) => {
      const row = { id: randomUUID(), name };
      doc.agents.push(row);
      return row;
    }),
    renameAgent: (id, name) => write(name, (doc, name) => rename(doc.agents.find(a => a.id === id), name)),
    createTopic: (agentId, name) => write(name, (doc, name) => {
      if (!doc.agents.some(a => a.id === agentId)) return;
      const id = randomUUID();
      const row = { id, agentId, name, scope: scopeOf(agentId, id) };
      doc.topics.push(row);
      return row;
    }),
    renameTopic: (agentId, id, name) => write(name, (doc, name) => rename(owned(doc, agentId, id), name)),
  };
}
