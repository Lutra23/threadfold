import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';

export const isId = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
export const isText = value => typeof value === 'string' && value.length <= 8192 && !!value.trim();
const maxBytes = 2 * 1024 * 1024;

function parse(raw) {
  const doc = JSON.parse(raw);
  const ids = new Set();
  const valid = doc?.version === 1 && Array.isArray(doc.turns) && doc.turns.length <= 512 &&
    doc.revision === doc.turns.length * 2 - Number(doc.turns.at(-1)?.status === 'pending') &&
    doc.turns.every((t, i) => {
      if (!isId(t?.requestId) || !isId(t.runId) || ids.has(t.requestId) || ids.has(t.runId) ||
          t.requestId === t.runId || !isText(t.user)) return false;
      ids.add(t.requestId).add(t.runId);
      if (t.status === 'completed') return isText(t.assistant);
      return !Object.hasOwn(t, 'assistant') && (['failed', 'cancelled', 'interrupted'].includes(t.status) ||
        (t.status === 'pending' && i === doc.turns.length - 1));
    });
  if (!valid) throw new Error('INVALID_HISTORY');
  return doc;
}

// Only the main process opens one handle per registered topic. The directory
// is created once; a missing file inside an existing directory is not a new chat.
export async function openHistory(dir, io = fs) {
  const path = join(dir, 'history.json');
  try {
    await io.mkdir(dir, { mode: 0o700 });
    await io.writeFile(path, JSON.stringify({ version: 1, revision: 0, turns: [] }), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  async function load() {
    const stat = await io.lstat(path);
    if (!stat.isFile() || stat.size > maxBytes) throw new Error('INVALID_HISTORY');
    return io.readFile(path, 'utf8');
  }
  let raw = await load();
  let doc = parse(raw);
  let writing = false;
  async function commit(turns) {
    if (writing) throw new Error('BUSY');
    const next = { version: 1, revision: doc.revision + 1, turns };
    const data = JSON.stringify(next);
    // Reserve space for the worst-case escaped final text before dispatch.
    const room = turns.at(-1).status === 'pending' ? 6 * 8192 + 128 : 0;
    if (turns.length > 512 || Buffer.byteLength(data) + room > maxBytes) throw new Error('FULL');
    const tmp = path + '.' + randomUUID() + '.tmp';
    writing = true;
    try {
      await io.writeFile(tmp, data, { flag: 'wx', mode: 0o600, flush: true });
      if (await load() !== raw) throw new Error('HISTORY_CHANGED');
      try { await io.rename(tmp, path); }
      catch (error) { if (await load() !== data) throw error; }
      raw = data;
      doc = next;
    } finally {
      await io.rm(tmp, { force: true }).catch(() => {});
      writing = false;
    }
  }
  const history = {
    get revision() { return doc.revision; },
    read: () => structuredClone(doc),
    receipt(requestId, user) {
      const prior = doc.turns.find(t => t.requestId === requestId);
      if (!prior) return;
      if (prior.user !== user) return { error: 'CONFLICT' };
      return { runId: prior.runId, revision: doc.revision, status: prior.status };
    },
    async begin({ requestId, user, revision }, runId) {
      if (!isId(requestId) || !isId(runId) || !isText(user) || runId === requestId) throw new Error('INVALID');
      if (doc.revision !== revision || doc.turns.at(-1)?.status === 'pending' ||
          doc.turns.some(t => [requestId, runId].some(id => id === t.requestId || id === t.runId))) throw new Error('CONFLICT');
      await commit([...doc.turns, { requestId, runId, user, status: 'pending' }]);
    },
    async finish(runId, revision, status, assistant) {
      const last = doc.turns.at(-1);
      if (doc.revision !== revision || last?.runId !== runId || last.status !== 'pending') throw new Error('CONFLICT');
      if (!['completed', 'failed', 'cancelled', 'interrupted'].includes(status) ||
          (status === 'completed' && !isText(assistant))) throw new Error('INVALID');
      const turn = { ...last, status };
      if (status === 'completed') turn.assistant = assistant;
      await commit([...doc.turns.slice(0, -1), turn]);
    },
  };
  const tail = doc.turns.at(-1);
  if (tail?.status === 'pending') await history.finish(tail.runId, doc.revision, 'interrupted');
  return history;
}
