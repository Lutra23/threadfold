import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { isId, openHistory } from './history.mjs';
import { createSession } from './session.mjs';

const limit = { agents: 128, topics: 512 };
const validName = s => typeof s === 'string' && s.length > 0 && s.length <= 80 &&
  s === s.trim() && s.isWellFormed() && !/\p{Cc}/u.test(s);
const exact = (value, keys) => !!value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));

function parse(raw) {
  const data = JSON.parse(raw);
  const ids = new Set();
  function unique(id) {
    if (!isId(id) || ids.has(id)) return false;
    ids.add(id);
    return true;
  }
  if (!exact(data, ['version', 'agents', 'topics']) || data.version !== 1 ||
      !Array.isArray(data.agents) || data.agents.length > limit.agents ||
      !Array.isArray(data.topics) || data.topics.length > limit.topics ||
      !data.agents.every(a => exact(a, ['id', 'name']) && unique(a.id) && validName(a.name)) ||
      !data.topics.every(t => exact(t, ['id', 'agentId', 'name', 'scope']) && unique(t.id) &&
        unique(t.scope) && validName(t.name) && data.agents.some(a => a.id === t.agentId))) {
    throw new Error('INVALID_REGISTRY');
  }
  return data;
}

const fields = new Map([
  ['list', []], ['createAgent', ['name']], ['renameAgent', ['agentId', 'name']],
  ['createTopic', ['agentId', 'name']], ['renameTopic', ['agentId', 'topicId', 'name']],
]);

// One owner per trusted data root. Never repair an existing directory by reseeding it.
export async function openRegistry(root, notify = () => {}, execute) {
  const dir = join(root, 'registry');
  const path = join(dir, 'index.json');
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  try {
    await fs.mkdir(dir, { mode: 0o700 });
    await fs.writeFile(path, JSON.stringify({ version: 1, agents: [], topics: [] }),
      { flag: 'wx', mode: 0o600, flush: true });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  async function read() {
    if (!(await fs.lstat(dir)).isDirectory()) throw new Error('INVALID_ROOT');
    const stat = await fs.lstat(path);
    if (!stat.isFile() || stat.size > 512 * 1024) throw new Error('INVALID_REGISTRY');
    return fs.readFile(path, 'utf8');
  }
  let raw = await read();
  let doc = parse(raw);
  let writing, closed = false;
  const sessions = new Map();

  async function persist(next, item, createHistory) {
    const tmp = `${path}.${randomUUID()}.tmp`;
    const data = JSON.stringify(next);
    try {
      if (await read() !== raw) return { error: 'STORAGE' };
      await fs.writeFile(tmp, data, { flag: 'wx', mode: 0o600, flush: true });
      // Publish only initialized topics. An interrupted write can leave an unlisted
      // UUID directory; never adopt or delete an unknown directory on recovery.
      if (createHistory) await openHistory(join(dir, item.id));
      if (await read() !== raw) return { error: 'STORAGE' };
      await fs.rename(tmp, path);
      raw = data;
      doc = next;
      return { ...item };
    } catch {
      return { error: 'STORAGE' };
    } finally {
      await fs.rm(tmp, { force: true }).catch(() => {});
    }
  }

  async function command(input) {
    if (closed) return { error: 'CLOSED' };
    const keys = fields.get(input?.op);
    if (!keys || input.v !== 1 || !exact(input, ['v', 'op', ...keys])) return { error: 'INVALID' };
    const { op, agentId, topicId, name } = input;
    if (op === 'list') return structuredClone({ agents: doc.agents, topics: doc.topics });
    if (!validName(name) || (keys.includes('agentId') && !isId(agentId)) ||
        (keys.includes('topicId') && !isId(topicId))) return { error: 'INVALID' };
    if (writing) return { error: 'BUSY' };
    if (agentId && !doc.agents.some(a => a.id === agentId)) return { error: 'FORBIDDEN' };
    const kind = op.endsWith('Agent') ? 'agents' : 'topics';
    const next = structuredClone(doc);
    const items = next[kind];
    let item;
    if (op.startsWith('create')) {
      if (items.length >= limit[kind]) return { error: 'FULL' };
      item = { id: randomUUID(), name };
      if (kind === 'topics') Object.assign(item, { agentId, scope: randomUUID() });
      items.push(item);
    } else {
      item = items.find(x => kind === 'agents' ? x.id === agentId : x.id === topicId && x.agentId === agentId);
      if (!item) return { error: 'FORBIDDEN' };
      item.name = name;
    }
    writing = persist(next, item, op === 'createTopic');
    try { return await writing; } finally { writing = undefined; }
  }

  // Simultaneous snapshot/send must share a single history owner, including during open.
  function get(scope) {
    if (closed) return;
    if (sessions.has(scope)) return sessions.get(scope);
    const topic = doc.topics.find(t => t.scope === scope);
    if (!topic) return;
    const folder = join(dir, topic.id);
    const pending = (async () => {
      if (!(await fs.lstat(dir)).isDirectory() || !(await fs.lstat(folder)).isDirectory()) {
        throw new Error('INVALID_ROOT');
      }
      const history = await openHistory(folder);
      return createSession(history, event => notify(scope, event), execute);
    })();
    sessions.set(scope, pending);
    pending.catch(() => sessions.delete(scope));
    return pending;
  }

  async function close() {
    closed = true;
    await writing;
    const saved = await Promise.all([...sessions.values()].map(p => p.then(s => s.close(), () => false)));
    return saved.every(Boolean);
  }
  return { command, get, close };
}
