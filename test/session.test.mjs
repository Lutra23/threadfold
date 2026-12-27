import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openHistory } from '../runtime/history.mjs';
import { createSession } from '../runtime/session.mjs';
import { project } from '../runtime/context.mjs';

const input = (revision = 0) => ({ requestId: randomUUID(), user: '你好', revision });
async function fixture(t, execute, io = fs, deadline = 5000) {
  const root = await fs.mkdtemp(join(tmpdir(), 'fold-'));
  const dir = join(root, 'topic');
  const history = await openHistory(dir, io);
  const events = [];
  const session = createSession(history, e => events.push(e), execute, deadline);
  t.after(async () => { await session.close(); await fs.rm(root, { recursive: true, force: true }); });
  const idle = () => t.waitFor(() => assert.equal(session.snapshot().live, null), { timeout: 4000, interval: 5 });
  return { ...session, idle, dir, file: join(dir, 'history.json'), history, events };
}

test('real Faux streams, final saved once, next projection contains one prompt', async t => {
  const s = await fixture(t);
  const first = input();
  await s.send(first);
  await s.idle();
  const events = s.events;
  assert.ok(events.some(e => e.type === 'text'));
  assert.deepEqual(events.map(e => e.seq), events.map((_, i) => i + 1));
  assert.equal(events.at(-1).type, 'settled');
  const doc = s.snapshot();
  assert.equal(doc.turns[0].assistant, '离线回声 · 你好');
  const second = input(2);
  second.user = 'next';
  const ack = await s.send(second);
  const context = project(s.snapshot(), ack.runId);
  assert.deepEqual(context.messages.map(m => m.role), ['system', 'user', 'assistant']);
  assert.equal(context.prompt.content, 'next');
  await s.idle();
  assert.equal(s.snapshot().turns[1].assistant, '离线回声 · next');
});

test('admission reads no history snapshot; only the executor gets an isolated copy', async t => {
  const gate = Promise.withResolvers();
  const s = await fixture(t, ({ history }) => {
    history.turns[0].user = 'not persisted';
    return gate.promise;
  });
  const read = t.mock.method(s.history, 'read');
  const req = input();
  const ack = await s.send(req);
  assert.equal((await s.send(input(1))).error, 'BUSY');
  assert.equal(read.mock.callCount(), 1);
  gate.resolve('saved');
  await s.idle();
  read.mock.resetCalls();
  const replay = await s.send(req);
  assert.deepEqual(replay, { runId: ack.runId, status: 'completed', revision: 2 });
  replay.status = 'failed';
  assert.equal((await s.send(req)).status, 'completed');
  assert.equal((await s.send({ ...req, user: 'changed' })).error, 'CONFLICT');
  assert.equal((await s.send(input())).error, 'STALE');
  assert.equal(read.mock.callCount(), 0);
});

test('reservation, duplicate ACK across restart, conflict, stale and BUSY', async t => {
  const gate = Promise.withResolvers();
  let calls = 0;
  const s = await fixture(t, () => { calls++; return gate.promise; });
  const req = input();
  const first = s.send(req);
  const duplicate = s.send(req);
  assert.equal((await s.send(input())).error, 'BUSY');
  assert.equal((await s.send({ ...req, user: 'different' })).error, 'CONFLICT');
  assert.deepEqual(await first, await duplicate);
  assert.equal(calls, 1);
  gate.resolve('one');
  await s.idle();
  await s.close();
  const next = createSession(await openHistory(s.dir), undefined, () => calls++);
  assert.equal((await next.send(req)).status, 'completed');
  assert.equal((await next.send(input())).error, 'STALE');
  assert.equal(calls, 1);
  assert.equal(next.snapshot().turns.length, 1);
});

test('stop fences late frames, cancelled group never becomes context, old stop is harmless', async t => {
  const gate = Promise.withResolvers();
  let late;
  const s = await fixture(t, ({ delta }) => { late = delta; delta('preview'); return gate.promise; });
  const a = await s.send(input());
  assert.equal(s.snapshot().live.text, 'preview');
  assert.ok(s.stop(a.runId));
  await s.idle();
  late('stale');
  assert.equal(s.snapshot().turns[0].status, 'cancelled');
  assert.equal(s.snapshot().turns[0].assistant, undefined);
  const b = await s.send(input(2));
  assert.equal(s.stop(a.runId), false);
  assert.equal(project(s.snapshot(), b.runId).messages.length, 1);
  gate.resolve('ok');
  await s.idle();
  assert.deepEqual(s.snapshot().turns.map(t => t.status), ['cancelled', 'completed']);
});

test('close during begin prevents dispatch; deadline isolates an unresponsive provider', async t => {
  let calls = 0;
  const s = await fixture(t, () => { calls++; });
  const ack = s.send(input());
  await s.close();
  await ack;
  assert.equal(calls, 0);
  assert.equal(s.snapshot().turns[0].status, 'cancelled');
  const hung = await fixture(t, () => new Promise(() => {}), fs, 10);
  await hung.send(input());
  await hung.idle();
  assert.equal(hung.snapshot().turns[0].status, 'failed');
});

test('failed begin does not dispatch; failed finish freezes, retry persists without rerun', async t => {
  let calls = 0, fail = true;
  const s = await fixture(t, () => { calls++; fail = true; return 'saved'; }, {
    ...fs, async rename(...args) {
      if (fail) throw Object.assign(new Error(), { code: 'ENOSPC' });
      await fs.rename(...args);
    },
  });
  const req = input();
  assert.equal((await s.send(req)).error, 'FULL');
  assert.equal(calls, 0);
  fail = false;
  const ack = await s.send(req);
  await t.waitFor(() => assert.equal(s.snapshot().live?.phase, 'unsaved'));
  assert.equal(s.snapshot().live.text, 'saved');
  assert.equal((await s.send(input())).error, 'UNSAVED');
  fail = false;
  assert.ok(await s.retry(ack.runId));
  assert.equal(calls, 1);
  assert.equal(s.snapshot().revision, 2);
});

test('orphan is interrupted; edited or removed history cannot be silently overwritten', async t => {
  const s = await fixture(t);
  await s.history.begin(input(), randomUUID());
  const reopened = await openHistory(s.dir);
  assert.equal(reopened.read().turns[0].status, 'interrupted');
  await fs.writeFile(s.file, '{}');
  await assert.rejects(reopened.begin(input(2), randomUUID()), /HISTORY_CHANGED/);
  assert.equal(await fs.readFile(s.file, 'utf8'), '{}');
  await assert.rejects(openHistory(s.dir), /INVALID_HISTORY/);
  await fs.unlink(s.file);
  await assert.rejects(reopened.begin(input(2), randomUUID()), /ENOENT/);
  await assert.rejects(openHistory(s.dir), /ENOENT/);
});

test('rename with lost acknowledgement and stop during commit still produce one result', async t => {
  const gate = Promise.withResolvers();
  let renames = 0;
  const s = await fixture(t, () => 'answer', { ...fs, async rename(...args) {
    if (++renames === 2) await gate.promise;
    await fs.rename(...args);
    throw new Error('lost ack');
  } });
  const ack = await s.send(input());
  try {
    await t.waitFor(() => assert.equal(renames, 2));
    assert.equal(s.stop(ack.runId), false);
  } finally { gate.resolve(); }
  await s.idle();
  assert.equal(s.snapshot().turns[0].assistant, 'answer');
  assert.equal(renames, 2);
});

for (const stage of ['before-text', 'after-text']) {
  test(`A05: late ${stage} continuation cannot affect a new run`, async t => {
    const gate = Promise.withResolvers();
    const next = Promise.withResolvers();
    const reached = Promise.withResolvers();
    let calls = 0;
    const s = await fixture(t, async ({ delta }) => {
      if (++calls === 2) { delta('new'); return next.promise; }
      if (stage === 'after-text') delta('partial');
      reached.resolve();
      await gate.promise; // Simulate a dependency that ignores AbortSignal.
      delta('late');
      return 'obsolete';
    });
    const old = await s.send(input());
    await reached.promise;
    assert.equal(s.stop(old.runId), true);
    await s.idle();
    const fresh = await s.send(input(s.snapshot().revision));
    assert.equal(s.stop(old.runId), false);
    const before = s.snapshot();
    assert.equal(before.live.runId, fresh.runId);
    gate.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(s.snapshot(), before);
    next.resolve('new');
    await s.idle();
    assert.equal(calls, 2);
    assert.deepEqual(s.events.filter(e => e.type === 'settled').map(e => e.runId), [old.runId, fresh.runId]);
    const saved = (await openHistory(s.dir)).read();
    assert.deepEqual(saved.turns.map(x => x.status), ['cancelled', 'completed']);
    assert.equal(saved.turns[1].assistant, 'new');
  });
}
