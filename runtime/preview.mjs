import { randomUUID } from 'node:crypto';
import { lstat, open, opendir } from 'node:fs/promises';
import { basename, extname, join, isAbsolute } from 'node:path';

const text = /^\.(txt|md|js|mjs|cjs|ts|css|html|json|toml|py|rs|ya?ml)$/i;
const eligible = name => !name.startsWith('.') && !/[\\/:\p{Cc}]/u.test(name) && text.test(extname(name));
const denied = { error: 'REVOKED' };
const same = (a, b) => a.dev === b.dev && a.ino === b.ino;
const fail = () => { throw new Error('UNAVAILABLE'); };

async function read(path, max, expected) {
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.size > max || before.nlink !== 1n ||
      (expected && !same(before, expected))) fail();
  const file = await open(path, 'r');
  try {
    const stat = await file.stat({ bigint: true });
    if (!same(stat, before) || stat.size > max || stat.nlink !== 1n) fail();
    const bytes = Buffer.alloc(Number(stat.size));
    let offset = 0;
    while (offset < bytes.length) {
      const result = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!result.bytesRead) fail();
      offset += result.bytesRead;
    }
    const after = await file.stat({ bigint: true });
    if (after.size !== stat.size || after.mtimeNs !== stat.mtimeNs) fail();
    return bytes;
  } finally { await file.close(); }
}

async function image(path) {
  if (extname(path).toLowerCase() !== '.png') fail();
  const bytes = await read(path, 2 ** 21);
  if (bytes.length < 33 || bytes.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452') fail();
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (!width || !height || width > 2048 || height > 2048) fail();
  return { id: randomUUID(), name: basename(path), bytes };
}

async function workspace(root) {
  const stat = await lstat(root, { bigint: true });
  if (!stat.isDirectory()) fail();
  const entries = new Map();
  const dir = await opendir(root);
  let scanned = 0;
  for await (const entry of dir) {
    if (++scanned > 512 || entries.size >= 128) break;
    if (!entry.isFile() || !eligible(entry.name)) continue;
    const path = join(root, entry.name);
    const info = await lstat(path, { bigint: true });
    if (info.isFile() && info.nlink === 1n && info.size <= 131072n) {
      entries.set(randomUUID(), { path, name: entry.name, info });
    }
  }
  async function checkRoot() {
    const current = await lstat(root, { bigint: true });
    if (!current.isDirectory() || !same(current, stat)) fail();
  }
  await checkRoot();
  return {
    list: { name: basename(root), files: Array.from(entries, ([id, { name }]) => ({ id, name })),
      limited: scanned > 512 || entries.size >= 128 },
    async open(id) {
      const item = entries.get(id);
      if (!item) return denied;
      await checkRoot();
      const bytes = await read(item.path, 131072, item.info);
      await checkRoot();
      if (bytes.includes(0)) fail();
      return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
    },
  };
}

// Window-local capabilities. Only the host can supply the picker and real paths.
export function createPreview(pick) {
  let active, closed = false, busy = false, epoch = 0;
  function clear() { epoch++; active = undefined; }
  async function command(input) {
    if (closed) return denied;
    const op = input?.op;
    if (!['image', 'workspace', 'open', 'clear'].includes(op) || input.v !== 1 ||
        Object.keys(input).length !== (op === 'open' ? 3 : 2) ||
        !Object.hasOwn(input, 'v') || !Object.hasOwn(input, 'op') ||
        (op === 'open' && (!Object.hasOwn(input, 'id') || typeof input.id !== 'string'))) return { error: 'INVALID' };
    if (op === 'clear') { clear(); return { cleared: true }; }
    if (busy) return { error: 'BUSY' };
    busy = true;
    const start = epoch;
    try {
      if (op === 'open') {
        if (!active) return denied;
        const result = await active.open(input.id);
        return start === epoch ? result : denied;
      }
      const path = await pick(op);
      if (start !== epoch) return denied;
      if (!path) return { cancelled: true };
      if (!isAbsolute(path) || /^[/\\]{2}/.test(path)) fail();
      if (op === 'image') {
        const item = await image(path);
        return start === epoch ? item : denied;
      }
      const next = await workspace(path);
      if (start !== epoch) return denied;
      active = next;
      return next.list;
    } catch { return start === epoch ? { error: 'UNAVAILABLE' } : denied; }
    finally { busy = false; }
  }
  return { command, close() { closed = true; clear(); } };
}
