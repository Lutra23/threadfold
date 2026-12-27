import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openRegistry } from '../runtime/registry.mjs';
import { bridge } from '../runtime/ipc.cjs';

async function fixture(t) {
  const root = await fs.mkdtemp(join(tmpdir(), 'threadfold-reg-'));
  const registry = await openRegistry(root);
  t.after(async () => {
    await registry.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const call = (op, args) => registry.command({ v: 1, op, ...args });
  return { root, registry, call, index: join(root, 'registry', 'index.json') };
}

test('REG: same names do not share history; rename preserves scope and reopening restores one completed turn', async t => {
  const { root, registry, call } = await fixture(t);
  const a = await call('createAgent', { name: '青岚' });
  const b = await call('createAgent', { name: '星野' });
  const first = await call('createTopic', { agentId: a.id, name: '随想录' });
  const other = await call('createTopic', { agentId: b.id, name: '随想录' });
  assert.notEqual(first.scope, other.scope);
  assert.equal(registry.get(first.id), undefined);
  assert.equal(registry.get('../other'), undefined);
  const pending = registry.get(first.scope);
  assert.equal(registry.get(first.scope), pending);
  const session = await pending;
  const ack = await session.send({ requestId: randomUUID(), revision: 0, user: '一' });
  assert.equal(ack.status, 'pending');
  const rename = { topicId: first.id, name: '重命名' };
  assert.deepEqual(await call('renameTopic', { ...rename, agentId: b.id }), { error: 'FORBIDDEN' });
  const renamed = await call('renameTopic', { ...rename, agentId: a.id });
  assert.deepEqual(renamed, { ...first, name: rename.name });
  assert.equal(await registry.get(first.scope), session);
  await call('renameAgent', { agentId: a.id, name: '新名称' });
  await t.waitFor(() => assert.equal(session.snapshot().turns[0].status, 'completed'));
  assert.equal(await registry.close(), true);
  const reopened = await openRegistry(root);
  try {
    const list = await reopened.command({ v: 1, op: 'list' });
    assert.deepEqual(list, { agents: [{ ...a, name: '新名称' }, b], topics: [renamed, other] });
    assert.deepEqual((await reopened.get(first.scope)).snapshot(), session.snapshot());
    assert.deepEqual((await reopened.get(other.scope)).snapshot().turns, []);
  } finally { await reopened.close(); }
});

test('REG: exact command shape, bounded names, no caller-supplied identity or writes through list aliases', async t => {
  const { registry, call } = await fixture(t);
  for (const input of [null, { op: 'list' }, { v: 2, op: 'list' }, { v: 1, op: 'delete' },
    { v: 1, op: 'list', path: 'x' }, { v: 1, op: 'createAgent', name: 'x', id: randomUUID() }]) {
    assert.deepEqual(await registry.command(input), { error: 'INVALID' });
  }
  for (const name of ['', null, ' ', 'A\nB', 'A'.repeat(81), '\ud800']) {
    assert.deepEqual(await call('createAgent', { name }), { error: 'INVALID' });
  }
  assert.deepEqual(await call('createTopic', { name: 'x', agentId: randomUUID() }), { error: 'FORBIDDEN' });
  const first = call('createAgent', { name: '甲' });
  assert.deepEqual(await call('createAgent', { name: '乙' }), { error: 'BUSY' });
  const a = await first;
  const copy = await call('list');
  copy.agents[0].name = 'changed';
  assert.deepEqual((await call('list')).agents, [a]);
  const opening = call('createTopic', { name: '../not-a-path', agentId: a.id });
  const closing = registry.close();
  assert.ok((await opening).scope);
  assert.equal(await closing, true);
  assert.deepEqual(await call('list'), { error: 'CLOSED' });
});

test('REG: drift or missing index never overwrites or silently resets a directory', async t => {
  const { root, call, index } = await fixture(t);
  await fs.writeFile(index, 'external');
  assert.deepEqual(await call('createAgent', { name: '甲' }), { error: 'STORAGE' });
  assert.deepEqual(await call('list'), { agents: [], topics: [] });
  assert.equal(await fs.readFile(index, 'utf8'), 'external');
  await assert.rejects(openRegistry(root));
  await fs.unlink(index);
  await assert.rejects(openRegistry(root), { code: 'ENOENT' });
});

test('REG: invalid references, duplicate scope, non-ID paths and missing history fail closed', async t => {
  const { registry, call, root, index } = await fixture(t);
  const agent = await call('createAgent', { name: '甲' });
  const topic = await call('createTopic', { agentId: agent.id, name: '话题' });
  await fs.rm(join(root, 'registry', topic.id), { recursive: true });
  await assert.rejects(registry.get(topic.scope), { code: 'ENOENT' });
  await registry.close();
  for (const bad of [{ agentId: randomUUID() }, { scope: agent.id }, { id: '../wrong' }, { path: 'bad' }]) {
    await fs.writeFile(index, JSON.stringify({ version: 1, agents: [agent], topics: [{ ...topic, ...bad }] }));
    await assert.rejects(openRegistry(root), /INVALID_REGISTRY/);
  }
});

function connect(topics) {
  const handlers = new Map();
  const ipc = { handle: (k, fn) => handlers.set(k, fn), removeHandler: k => handlers.delete(k) };
  const url = 'file:///vchat/main.html';
  const sender = { mainFrame: { url }, getURL: () => url, isDestroyed: () => false };
  const event = { sender, senderFrame: sender.mainFrame };
  const link = bridge(ipc, sender, url, topics);
  return { link, handlers, event };
}

test('REG IPC: trusted page only, separate directory commands and lazy session access', async t => {
  const { registry } = await fixture(t);
  const { handlers, event, link } = connect(registry);
  const directory = handlers.get('fold:directory');
  const chat = handlers.get('fold:command');
  const request = { v: 1, op: 'createAgent', name: '甲' };
  assert.deepEqual(await directory({ ...event, senderFrame: { ...event.senderFrame } }, request), { error: 'FORBIDDEN' });
  assert.deepEqual(await chat(event, request), { error: 'INVALID' });
  const agent = await directory(event, request);
  const topic = await directory(event, { v: 1, op: 'createTopic', agentId: agent.id, name: '测试' });
  const snapshot = { v: 1, op: 'snapshot', scope: topic.scope, revision: -1 };
  assert.deepEqual(await directory(event, snapshot), { error: 'INVALID' });
  assert.deepEqual((await chat(event, snapshot)).turns, []);
  assert.deepEqual(await chat(event, { ...snapshot, scope: topic.id }), { error: 'INVALID' });
  link.dispose();
  assert.equal(handlers.size, 0);
  assert.deepEqual(await directory(event, request), { error: 'FORBIDDEN' });
  assert.equal(connect(new Map()).handlers.has('fold:directory'), false);
});

test('REG IPC: closing a window during lazy open prevents late dispatch; storage errors are opaque', async () => {
  const opening = Promise.withResolvers();
  const { handlers, event, link } = connect({ get: () => opening.promise });
  const send = handlers.get('fold:command')(event, {
    v: 1, op: 'send', scope: 'x', revision: 0, requestId: randomUUID(), user: 'message'
  });
  link.dispose();
  opening.resolve({ send: () => assert.fail('late send') });
  assert.deepEqual(await send, { error: 'FORBIDDEN' });
  const other = connect({ get: async () => { throw new Error('private path'); } });
  assert.deepEqual(await other.handlers.get('fold:command')(other.event, {
    v: 1, op: 'snapshot', scope: 'x', revision: -1
  }), { error: 'STORAGE' });
});
