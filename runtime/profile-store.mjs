import { constants as fsConstants, promises as fs } from 'node:fs';
import path from 'node:path';
import { TextDecoder, types } from 'node:util';
import { isBindingName } from './prompt/template.mjs';
import { createModelProfile } from './model-profile.mjs';

const PROFILE_FILE = 'profile.json';
const MAX_BYTES = 64 * 1024;
const MAX_ALIASES = 128;
const ERROR_CODES = new Set(['INVALID_SETTINGS', 'SETTINGS_STORAGE']);
const FAKE_KEY = 'profile-store-validation-fixture-only';
const OPEN_FLAGS = fsConstants.O_RDONLY
  | (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0);

function fail(code) {
  throw new Error(code);
}

function preserveStorageError(error) {
  if (error instanceof Error && ERROR_CODES.has(error.message)) throw error;
  fail('SETTINGS_STORAGE');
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

function ownDataSnapshot(value, allowedKeys, exactCount) {
  if (!isPlainObject(value)) fail('INVALID_SETTINGS');
  let keys;
  try {
    keys = Reflect.ownKeys(value);
  } catch {
    fail('INVALID_SETTINGS');
  }
  if (exactCount !== undefined && keys.length !== exactCount) fail('INVALID_SETTINGS');
  const snapshot = Object.create(null);
  for (const key of keys) {
    if (typeof key !== 'string' || !allowedKeys.has(key)) fail('INVALID_SETTINGS');
    let descriptor;
    try {
      descriptor = Object.getOwnPropertyDescriptor(value, key);
    } catch {
      fail('INVALID_SETTINGS');
    }
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')
      || Object.hasOwn(descriptor, 'get') || Object.hasOwn(descriptor, 'set')) {
      fail('INVALID_SETTINGS');
    }
    snapshot[key] = descriptor.value;
  }
  return snapshot;
}

function snapshotAliases(value) {
  if (!Array.isArray(value) || types.isProxy(value) || value.length > MAX_ALIASES) {
    fail('INVALID_SETTINGS');
  }
  let keys;
  try {
    keys = Reflect.ownKeys(value);
  } catch {
    fail('INVALID_SETTINGS');
  }
  const snapshot = new Array(value.length);
  const seen = new Set();
  for (const key of keys) {
    if (key === 'length') continue;
    if (typeof key !== 'string' || !/^(0|[1-9]\d*)$/u.test(key)) fail('INVALID_SETTINGS');
    const index = Number(key);
    if (!Number.isSafeInteger(index) || index < 0 || index >= value.length || String(index) !== key) {
      fail('INVALID_SETTINGS');
    }
    let descriptor;
    try {
      descriptor = Object.getOwnPropertyDescriptor(value, key);
    } catch {
      fail('INVALID_SETTINGS');
    }
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')
      || Object.hasOwn(descriptor, 'get') || Object.hasOwn(descriptor, 'set')) {
      fail('INVALID_SETTINGS');
    }
    const alias = descriptor.value;
    if (!isBindingName(alias)) fail('INVALID_SETTINGS');
    if (seen.has(alias)) fail('INVALID_SETTINGS');
    seen.add(alias);
    snapshot[index] = alias;
  }
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(snapshot, index)) fail('INVALID_SETTINGS');
  }
  return snapshot;
}

function normalizeConfig(value) {
  try {
    const profile = createModelProfile(value, FAKE_KEY);
    const normalized = { ...profile.config };
    profile.revoke();
    return Object.freeze(normalized);
  } catch {
    fail('INVALID_SETTINGS');
  }
}

function snapshotSettings(value) {
  const snapshot = ownDataSnapshot(value, new Set(['config', 'aliases']), 2);
  return Object.freeze({
    config: normalizeConfig(snapshot.config),
    aliases: Object.freeze(snapshotAliases(snapshot.aliases))
  });
}

function deepFreezeSettings(config, aliases) {
  return Object.freeze({
    config: Object.freeze({ ...config }),
    aliases: Object.freeze([...aliases])
  });
}

function samePath(left, right) {
  return path.relative(left, right) === '' && path.relative(right, left) === '';
}

function sameIdentity(left, right) {
  return left.dev === right.dev && left.ino === right.ino;
}

async function prepareDirectory(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir) || dir.includes('\0')) {
    fail('INVALID_SETTINGS');
  }
  const absolute = path.resolve(dir);
  let stat;
  try {
    stat = await fs.lstat(absolute);
  } catch {
    fail('INVALID_SETTINGS');
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail('INVALID_SETTINGS');
  let real;
  try {
    real = await fs.realpath(absolute);
  } catch {
    fail('INVALID_SETTINGS');
  }
  if (!samePath(absolute, real)) fail('INVALID_SETTINGS');
  return { path: real, identity: stat };
}

async function verifyDirectory(directory) {
  let stat;
  try {
    stat = await fs.lstat(directory.path);
  } catch {
    fail('SETTINGS_STORAGE');
  }
  if (!stat.isDirectory() || stat.isSymbolicLink() || !sameIdentity(directory.identity, stat)) {
    fail('SETTINGS_STORAGE');
  }
  let real;
  try {
    real = await fs.realpath(directory.path);
  } catch {
    fail('SETTINGS_STORAGE');
  }
  if (!samePath(directory.path, real)) fail('SETTINGS_STORAGE');
}

function profilePath(directory) {
  return path.join(directory.path, PROFILE_FILE);
}

function validateRegularProfileStat(stat) {
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1 || stat.size > MAX_BYTES) {
    fail('SETTINGS_STORAGE');
  }
}

async function readProfileBytes(directory) {
  const file = profilePath(directory);
  let before;
  try {
    before = await fs.lstat(file);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    fail('SETTINGS_STORAGE');
  }
  validateRegularProfileStat(before);
  let handle;
  try {
    handle = await fs.open(file, OPEN_FLAGS);
    const opened = await handle.stat();
    if (!sameIdentity(before, opened)) fail('SETTINGS_STORAGE');
    validateRegularProfileStat(opened);
    const size = Number(opened.size);
    const buffer = Buffer.allocUnsafe(size);
    let offset = 0;
    while (offset < size) {
      const result = await handle.read(buffer, offset, size - offset, offset);
      if (result.bytesRead < 1) fail('SETTINGS_STORAGE');
      offset += result.bytesRead;
    }
    const after = await handle.stat();
    if (!sameIdentity(opened, after) || after.size !== size) fail('SETTINGS_STORAGE');
    return buffer;
  } catch (error) {
    preserveStorageError(error);
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // The fixed storage error is returned if the read itself failed.
      }
    }
  }
}

function decodeSettings(buffer) {
  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer));
  } catch {
    fail('SETTINGS_STORAGE');
  }
  try {
    const snapshot = ownDataSnapshot(parsed, new Set(['version', 'config', 'aliases']), 3);
    if (snapshot.version !== 1) fail('SETTINGS_STORAGE');
    const config = normalizeConfig(snapshot.config);
    const aliases = snapshotAliases(snapshot.aliases);
    return deepFreezeSettings(config, aliases);
  } catch (error) {
    if (error instanceof Error && error.message === 'SETTINGS_STORAGE') throw error;
    fail('SETTINGS_STORAGE');
  }
}

function enqueue(queue, operation) {
  const result = queue.then(operation, operation);
  return { result, next: result.catch(() => undefined) };
}

export async function openProfileStore(dir) {
  const directory = await prepareDirectory(dir);
  let queue = Promise.resolve();

  function run(operation) {
    const queued = enqueue(queue, operation);
    queue = queued.next;
    return queued.result;
  }

  async function load() {
    return run(async () => {
      await verifyDirectory(directory);
      const bytes = await readProfileBytes(directory);
      if (bytes === null) return null;
      return decodeSettings(bytes);
    });
  }

  async function save(input) {
    const snapshot = snapshotSettings(input);
    const serialized = JSON.stringify({
      version: 1,
      config: snapshot.config,
      aliases: snapshot.aliases
    });
    const bytes = Buffer.from(serialized, 'utf8');
    if (bytes.byteLength > MAX_BYTES) fail('INVALID_SETTINGS');
    return run(async () => {
      await verifyDirectory(directory);
      const file = profilePath(directory);
      let existing;
      try {
        existing = await fs.lstat(file);
      } catch (error) {
        if (error?.code !== 'ENOENT') fail('SETTINGS_STORAGE');
      }
      if (existing) {
        validateRegularProfileStat(existing);
        const existingBytes = await readProfileBytes(directory);
        if (existingBytes === null) fail('SETTINGS_STORAGE');
        decodeSettings(existingBytes);
      }

      const temporary = path.join(
        directory.path,
        `.${PROFILE_FILE}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
      );
      let handle;
      let created = false;
      try {
        handle = await fs.open(temporary, 'wx', 0o600);
        created = true;
        await handle.writeFile(bytes);
        await handle.sync();
        await handle.close();
        handle = undefined;
        await fs.rename(temporary, file);
      } catch (error) {
        if (handle) {
          try {
            await handle.close();
          } catch {
            // Cleanup below remains best effort.
          }
        }
        if (created) {
          try {
            await fs.unlink(temporary);
          } catch {
            // Preserve the fixed storage error even when cleanup races.
          }
        }
        preserveStorageError(error);
      }
    });
  }

  async function clear() {
    return run(async () => {
      await verifyDirectory(directory);
      const file = profilePath(directory);
      let stat;
      try {
        stat = await fs.lstat(file);
      } catch (error) {
        if (error?.code === 'ENOENT') return undefined;
        fail('SETTINGS_STORAGE');
      }
      validateRegularProfileStat(stat);
      try {
        await fs.unlink(file);
      } catch (error) {
        if (error?.code === 'ENOENT') return undefined;
        fail('SETTINGS_STORAGE');
      }
      return undefined;
    });
  }

  return Object.freeze({ load, save, clear });
}