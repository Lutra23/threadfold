import { constants as fsConstants, promises as fs } from 'node:fs';
import path from 'node:path';
import { TextDecoder, types } from 'node:util';
import { isBindingName } from '../prompt/template.mjs';

const MAX_BYTES = 65536;
const ERROR_CODES = new Set(['INVALID_RESOURCES', 'FORBIDDEN', 'ABORTED', 'RESOURCE_UNAVAILABLE']);
const DEVICE_NAMES = new Set(['CON', 'PRN', 'AUX', 'NUL']);
const OPEN_FLAGS = fsConstants.O_RDONLY
  | (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0);

function fail(code) {
  throw new Error(code);
}

function preserveError(error) {
  if (error instanceof Error && ERROR_CODES.has(error.message)) throw error;
  fail('RESOURCE_UNAVAILABLE');
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  try {
    if (types.isProxy(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  } catch {
    return false;
  }
}

function copyInput(input) {
  if (!isPlainObject(input)) fail('INVALID_RESOURCES');
  let keys;
  try {
    keys = Reflect.ownKeys(input);
  } catch {
    fail('INVALID_RESOURCES');
  }
  if (keys.length !== 2) fail('INVALID_RESOURCES');
  const values = Object.create(null);
  for (const key of keys) {
    if (typeof key !== 'string' || (key !== 'root' && key !== 'files')) fail('INVALID_RESOURCES');
    let descriptor;
    try {
      descriptor = Object.getOwnPropertyDescriptor(input, key);
    } catch {
      fail('INVALID_RESOURCES');
    }
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')
      || Object.hasOwn(descriptor, 'get') || Object.hasOwn(descriptor, 'set')) {
      fail('INVALID_RESOURCES');
    }
    values[key] = descriptor.value;
  }
  if (typeof values.root !== 'string' || !path.isAbsolute(values.root) || values.root.includes('\0')) {
    fail('INVALID_RESOURCES');
  }
  // Reject UNC, device namespaces and current-drive roots before any I/O.
  if (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/u.test(values.root)) {
    fail('INVALID_RESOURCES');
  }
  return values;
}

function isControlCharacter(character) {
  const code = character.charCodeAt(0);
  return code <= 0x1f || code === 0x7f;
}

function validateDeviceName(filename) {
  const stem = filename.split('.')[0].replace(/[ .]+$/u, '').toUpperCase();
  if (DEVICE_NAMES.has(stem) || /^(?:COM|LPT)[1-9¹²³]$/u.test(stem)) {
    fail('INVALID_RESOURCES');
  }
}

function validateRelativeFile(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) {
    fail('INVALID_RESOURCES');
  }
  for (const character of value) {
    if (isControlCharacter(character) || character === '\\' || character === ':' || character === '%') {
      fail('INVALID_RESOURCES');
    }
  }
  if (value.startsWith('/') || /^[A-Za-z]:/u.test(value)) fail('INVALID_RESOURCES');
  const match = /^(Agent|TVStxt)\/([^/]+)$/u.exec(value);
  if (!match) fail('INVALID_RESOURCES');
  const filename = match[2];
  if (!filename.endsWith('.txt') || filename === '.' || filename === '..'
    || filename.endsWith('.') || filename.endsWith(' ')) {
    fail('INVALID_RESOURCES');
  }
  validateDeviceName(filename);
  return match[1];
}

function copyFiles(files) {
  if (!isPlainObject(files)) fail('INVALID_RESOURCES');
  let keys;
  try {
    keys = Reflect.ownKeys(files);
  } catch {
    fail('INVALID_RESOURCES');
  }
  if (keys.length < 1 || keys.length > 64) fail('INVALID_RESOURCES');
  const mapping = Object.create(null);
  let agentCount = 0;
  for (const key of keys) {
    if (!isBindingName(key)) fail('INVALID_RESOURCES');
    let descriptor;
    try {
      descriptor = Object.getOwnPropertyDescriptor(files, key);
    } catch {
      fail('INVALID_RESOURCES');
    }
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')
      || Object.hasOwn(descriptor, 'get') || Object.hasOwn(descriptor, 'set')) {
      fail('INVALID_RESOURCES');
    }
    const category = validateRelativeFile(descriptor.value);
    if (category === 'Agent') agentCount += 1;
    mapping[key] = descriptor.value;
  }
  if (agentCount > 1) fail('INVALID_RESOURCES');
  return Object.freeze(mapping);
}

function samePath(left, right) {
  return path.relative(left, right) === '' && path.relative(right, left) === '';
}

function isWithin(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..'
    && !relative.startsWith(`..${path.sep}`));
}

async function lstatNoLinks(target) {
  const absolute = path.resolve(target);
  const parsed = path.parse(absolute);
  let current = parsed.root;
  const remainder = absolute.slice(parsed.root.length);
  const segments = remainder.split(path.sep).filter(Boolean);
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]);
    let stat;
    try {
      stat = await fs.lstat(current);
    } catch {
      fail('RESOURCE_UNAVAILABLE');
    }
    if (stat.isSymbolicLink()) fail('RESOURCE_UNAVAILABLE');
    if (index < segments.length - 1 && !stat.isDirectory()) fail('RESOURCE_UNAVAILABLE');
  }
  try {
    return await fs.lstat(absolute, { bigint: true });
  } catch {
    fail('RESOURCE_UNAVAILABLE');
  }
}

async function prepareRoot(root) {
  const absolute = path.resolve(root);
  const stat = await lstatNoLinks(absolute);
  if (!stat.isDirectory()) fail('INVALID_RESOURCES');
  let realRoot;
  try {
    realRoot = await fs.realpath(absolute);
  } catch {
    fail('INVALID_RESOURCES');
  }
  if (!samePath(absolute, realRoot)) fail('INVALID_RESOURCES');
  return realRoot;
}

function sameFileIdentity(left, right) {
  return left.dev === right.dev && left.ino === right.ino;
}

function readableFile(stat) {
  return stat.isFile() && stat.nlink === 1n && stat.size <= MAX_BYTES;
}

function validateSignal(signal) {
  if (signal === undefined) return;
  if (signal === null || typeof signal !== 'object'
    || typeof signal.aborted !== 'boolean'
    || typeof signal.addEventListener !== 'function'
    || typeof signal.removeEventListener !== 'function') {
    fail('RESOURCE_UNAVAILABLE');
  }
}

function assertActive(revoked, signal) {
  if (revoked()) fail('FORBIDDEN');
  if (signal?.aborted) fail('ABORTED');
}

async function readFileAt(root, relative, callerSignal, revoked) {
  let handle;
  try {
    assertActive(revoked, callerSignal);
    const [category, filename] = relative.split('/');
    const candidate = path.resolve(root, category, filename);
    if (!isWithin(root, candidate)) fail('RESOURCE_UNAVAILABLE');
    const before = await lstatNoLinks(candidate);
    if (!readableFile(before)) fail('RESOURCE_UNAVAILABLE');
    let realCandidate;
    try {
      realCandidate = await fs.realpath(candidate);
    } catch {
      fail('RESOURCE_UNAVAILABLE');
    }
    if (!samePath(candidate, realCandidate) || !isWithin(root, realCandidate)) {
      fail('RESOURCE_UNAVAILABLE');
    }
    assertActive(revoked, callerSignal);
    try {
      handle = await fs.open(candidate, OPEN_FLAGS);
    } catch {
      fail('RESOURCE_UNAVAILABLE');
    }
    const opened = await handle.stat({ bigint: true });
    if (!readableFile(opened) || !sameFileIdentity(before, opened)) {
      fail('RESOURCE_UNAVAILABLE');
    }
    const size = Number(opened.size);
    const buffer = Buffer.allocUnsafe(size);
    let offset = 0;
    while (offset < size) {
      assertActive(revoked, callerSignal);
      const result = await handle.read(buffer, offset, size - offset, offset);
      if (result.bytesRead < 1) fail('RESOURCE_UNAVAILABLE');
      offset += result.bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (!readableFile(after) || !sameFileIdentity(opened, after) || after.size !== opened.size) {
      fail('RESOURCE_UNAVAILABLE');
    }
    assertActive(revoked, callerSignal);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      fail('RESOURCE_UNAVAILABLE');
    }
  } catch (error) {
    preserveError(error);
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // The read result is already governed by the fixed error contract.
      }
    }
  }
}

export async function openVcpResources(input) {
  const values = copyInput(input);
  const mapping = copyFiles(values.files);
  let root;
  try {
    root = await prepareRoot(values.root);
  } catch (error) {
    if (error instanceof Error && error.message === 'INVALID_RESOURCES') throw error;
    fail('INVALID_RESOURCES');
  }

  const controller = new AbortController();
  let revoked = false;
  const isRevoked = () => revoked;

  async function read(name, options = {}) {
    if (revoked) fail('FORBIDDEN');
    if (typeof name !== 'string' || !Object.hasOwn(mapping, name)) fail('FORBIDDEN');
    if (options === null || typeof options !== 'object') fail('RESOURCE_UNAVAILABLE');
    const callerSignal = options.signal;
    validateSignal(callerSignal);
    const text = await readFileAt(root, mapping[name], callerSignal, isRevoked);
    // Revoke/cancel may have raced the asynchronous file close.
    assertActive(isRevoked, callerSignal);
    return text;
  }

  function revoke() {
    if (!revoked) {
      revoked = true;
      controller.abort();
    }
  }

  return Object.freeze({
    read,
    signal: controller.signal,
    revoke
  });
}