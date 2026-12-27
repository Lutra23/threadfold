import test from 'node:test';
import assert from 'node:assert/strict';
import { modelAccess } from '../desktop/model-access.mjs';

const SYNTHETIC_KEY = 'synthetic-loopback-key-001';
const SYNTHETIC_CONFIG = Object.freeze({
  baseUrl: 'http://127.0.0.1:43123/v1',
  modelId: 'fixture-loopback-chat',
  contextWindow: 4096,
  maxTokens: 128,
  temperature: 0,
});
const ENDPOINT = `${SYNTHETIC_CONFIG.baseUrl}/chat/completions`;

function fixture(options = {}) {
  const {
    saved = { aliases: ['默认别名'] },
    destroyed = false,
  } = options;

  const calls = {
    load: 0,
    dialog: [],
    save: [],
    enable: [],
    revoke: [],
    clear: 0,
  };
  const topicTurns = new Map();
  const enabledScopes = new Set();
  const topics = new Map();

  const registerTopic = (scope, initialTurns = []) => {
    const turns = [...initialTurns];
    topicTurns.set(scope, turns);
    topics.set(scope, {
      snapshot: () => ({ turns: [...turns] }),
    });
    return turns;
  };

  let dialogHandler = async () => ({ response: 0 });
  let saveHandler = async () => {};
  let loadHandler = async () => saved;

  const win = { isDestroyed: () => destroyed };
  const dialog = {
    async showMessageBox(targetWin, dialogOptions) {
      calls.dialog.push({ targetWin, options: dialogOptions });
      return dialogHandler(targetWin, dialogOptions);
    },
  };
  const store = {
    async load() {
      calls.load += 1;
      return loadHandler();
    },
    async save(payload) {
      calls.save.push(payload);
      return saveHandler(payload);
    },
  };
  const grants = {
    enabled: scope => enabledScopes.has(scope),
    enable(scope, profile) {
      enabledScopes.add(scope);
      calls.enable.push({ scope, profile });
    },
    revoke(scope) {
      enabledScopes.delete(scope);
      calls.revoke.push(scope);
    },
    clear() {
      enabledScopes.clear();
      calls.clear += 1;
    },
  };

  const access = modelAccess({ win, dialog, store, topics, grants });
  return {
    access,
    win,
    calls,
    topicTurns,
    enabledScopes,
    registerTopic,
    setDialogHandler: fn => { dialogHandler = fn; },
    setSaveHandler: fn => { saveHandler = fn; },
    setLoadHandler: fn => { loadHandler = fn; },
  };
}

test('cancel in dialog skips save and enable and releases pending lock', async () => {
  const f = fixture();
  f.registerTopic('scope-cancel');
  f.setDialogHandler(async () => ({ response: 0 }));

  const first = await f.access.approve('scope-cancel', SYNTHETIC_CONFIG, SYNTHETIC_KEY);
  assert.deepEqual(first, { error: 'CANCELLED' });
  assert.equal(f.calls.load, 1);
  assert.equal(f.calls.dialog.length, 1);
  assert.equal(f.calls.save.length, 0);
  assert.equal(f.calls.enable.length, 0);
  assert.equal(f.enabledScopes.has('scope-cancel'), false);

  // 确认取消后锁已释放，可再次发起并正常完成
  f.setDialogHandler(async () => ({ response: 1 }));
  const second = await f.access.approve('scope-cancel', SYNTHETIC_CONFIG, SYNTHETIC_KEY);
  assert.deepEqual(second, { enabled: true });
  assert.equal(f.calls.enable.length, 1);
});

test('concurrent approve returns BUSY without re-entering load or dialog', async () => {
  const f = fixture();
  f.registerTopic('scope-a');
  f.registerTopic('scope-b');
  const dialogEntered = Promise.withResolvers();
  const dialogRelease = Promise.withResolvers();

  f.setDialogHandler(async () => {
    dialogEntered.resolve();
    await dialogRelease.promise;
    return { response: 0 };
  });

  const firstPromise = f.access.approve('scope-a', SYNTHETIC_CONFIG, SYNTHETIC_KEY);
  await dialogEntered.promise;

  const busyOther = await f.access.approve('scope-b', SYNTHETIC_CONFIG, SYNTHETIC_KEY);
  const busySame = await f.access.approve('scope-a', SYNTHETIC_CONFIG, SYNTHETIC_KEY);
  assert.deepEqual(busyOther, { error: 'BUSY' });
  assert.deepEqual(busySame, { error: 'BUSY' });
  assert.equal(f.calls.load, 1);
  assert.equal(f.calls.dialog.length, 1);

  dialogRelease.resolve();
  assert.deepEqual(await firstPromise, { error: 'CANCELLED' });

  f.setDialogHandler(async () => ({ response: 1 }));
  const after = await f.access.approve('scope-b', SYNTHETIC_CONFIG, SYNTHETIC_KEY);
  assert.deepEqual(after, { enabled: true });
  assert.equal(f.calls.enable.length, 1);
  assert.equal(f.calls.enable[0].scope, 'scope-b');
});

test('new history added during confirmation cancels approval without saving or enabling', async () => {
  const f = fixture();
  const turns = f.registerTopic('scope-race');

  f.setDialogHandler(async () => {
    // 模拟弹窗等待期间同话题插入了一轮离线历史
    turns.push({ runId: 'offline-turn-1', user: '离线问题', assistant: '离线回复' });
    return { response: 1 };
  });

  const result = await f.access.approve('scope-race', SYNTHETIC_CONFIG, SYNTHETIC_KEY);
  assert.deepEqual(result, { error: 'CANCELLED' });
  assert.equal(f.calls.dialog.length, 1);
  assert.equal(f.calls.save.length, 0);
  assert.equal(f.calls.enable.length, 0);
  assert.equal(f.enabledScopes.has('scope-race'), false);
});

test('clear during store.save cancels enable and forwards clear to grants', async () => {
  const f = fixture();
  f.registerTopic('scope-save-clear');
  const saveEntered = Promise.withResolvers();
  const saveRelease = Promise.withResolvers();

  f.setDialogHandler(async () => ({ response: 1 }));
  f.setSaveHandler(async () => {
    saveEntered.resolve();
    await saveRelease.promise;
  });

  const approvePromise = f.access.approve('scope-save-clear', SYNTHETIC_CONFIG, SYNTHETIC_KEY);
  await saveEntered.promise;

  f.access.clear();
  assert.equal(f.calls.clear, 1);

  saveRelease.resolve();
  const result = await approvePromise;
  assert.deepEqual(result, { error: 'CANCELLED' });
  assert.equal(f.calls.save.length, 1);
  assert.equal(f.calls.enable.length, 0);
  assert.equal(f.enabledScopes.has('scope-save-clear'), false);
});

test('normal approval preserves aliases, persists no key, and enables in-memory loopback credential', async () => {
  const existingAliases = ['主力', 'local-loopback'];
  const f = fixture({
    saved: {
      config: { baseUrl: 'http://127.0.0.1:9999/v1', modelId: 'old-model' },
      aliases: existingAliases,
    },
  });
  f.registerTopic('scope-ok');
  f.setDialogHandler(async () => ({ response: 1 }));

  const result = await f.access.approve('scope-ok', { ...SYNTHETIC_CONFIG }, SYNTHETIC_KEY);
  assert.deepEqual(result, { enabled: true });

  // 确认对话框内容包含预期信息且不含合成密钥
  assert.equal(f.calls.dialog.length, 1);
  assert.equal(f.calls.dialog[0].targetWin, f.win);
  assert.deepEqual(f.calls.dialog[0].options.buttons, ['取消', '授权此话题']);
  assert.equal(f.calls.dialog[0].options.defaultId, 0);
  assert.equal(f.calls.dialog[0].options.cancelId, 0);
  assert.match(f.calls.dialog[0].options.detail, /scope-ok/);
  assert.match(f.calls.dialog[0].options.detail, /127\.0\.0\.1:43123\/v1/);
  assert.match(f.calls.dialog[0].options.detail, /fixture-loopback-chat/);
  assert.doesNotMatch(JSON.stringify(f.calls.dialog[0].options), new RegExp(`${SYNTHETIC_KEY}|Bearer`));

  // 落盘配置保留 aliases，且不含任何密钥字段或明文
  assert.equal(f.calls.save.length, 1);
  const savedPayload = f.calls.save[0];
  assert.deepEqual(savedPayload, {
    config: {
      baseUrl: SYNTHETIC_CONFIG.baseUrl,
      modelId: SYNTHETIC_CONFIG.modelId,
      contextWindow: SYNTHETIC_CONFIG.contextWindow,
      maxTokens: SYNTHETIC_CONFIG.maxTokens,
      temperature: SYNTHETIC_CONFIG.temperature,
    },
    aliases: existingAliases,
  });
  const serialized = JSON.stringify(savedPayload);
  assert.doesNotMatch(serialized, new RegExp(`${SYNTHETIC_KEY}|Bearer|apiKey|authHeader`, 'i'));
  assert.equal(Object.hasOwn(savedPayload, 'key'), false);

  // 内存授权 profile 正常持有回环凭据且限定于目标端点
  assert.equal(f.calls.enable.length, 1);
  assert.equal(f.calls.enable[0].scope, 'scope-ok');
  const { profile } = f.calls.enable[0];
  assert.deepEqual(profile.config, savedPayload.config);
  assert.equal(profile.authorize(ENDPOINT), `Bearer ${SYNTHETIC_KEY}`);
  assert.throws(() => profile.authorize('http://127.0.0.1:43124/v1/chat/completions'), { message: 'FORBIDDEN' });
});
