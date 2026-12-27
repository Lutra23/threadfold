import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRegistry } from '../runtime/registry.mjs';
import { openHistory } from '../runtime/history.mjs';
import { topicSessions } from '../runtime/topic-sessions.mjs';

test('select shares one open, validates ownership even on cache hits and drains before exit', async t => {
  const root = await mkdtemp(join(tmpdir(), 'fold-pool-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const r = await openRegistry(root);
  const a = await r.createAgent('A'), b = await r.createAgent('B');
  const x = await r.createTopic(a.id, 'chat'), y = await r.createTopic(b.id, 'chat');
  const topics = new Map();
  let opens = 0;
  const pool = topicSessions(root, r, topics, () => {}, path => { opens++; return openHistory(path); });
  const { select } = pool.directory;
  assert.deepEqual(await Promise.all([select(a.id, x.id), select(a.id, x.id)]), [x, x]);
  assert.equal((await select(b.id, x.id)).error, 'FORBIDDEN');
  assert.equal(opens, 1);
  const before = topics.get(x.scope).snapshot();
  const late = select(b.id, y.id);
  const drained = pool.close();
  assert.equal((await late).error, 'CLOSED');
  assert.deepEqual(await drained, [true, true]);
  assert.notEqual(topics.get(x.scope), topics.get(y.scope));
  const next = new Map();
  const reopened = topicSessions(root, await openRegistry(root), next, () => {});
  await reopened.directory.select(a.id, x.id);
  assert.deepEqual(next.get(x.scope).snapshot(), before);
  await reopened.close();
});

test('cancel close preserves unsaved turn and restores topic access', async t => {
  const root = await mkdtemp(join(tmpdir(), 'fold-return-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const r = await openRegistry(root);
  const a = await r.createAgent('A');
  const x = await r.createTopic(a.id, 'first'), y = await r.createTopic(a.id, 'other');
  const topics = new Map();
  let fail = true;
  const pool = topicSessions(root, r, topics, () => {}, async path => {
    const h = await openHistory(path);
    return new Proxy(h, { get(target, key) {
      if (fail && key === 'finish') return async () => { throw Error('disk full'); };
      return target[key];
    } });
  });
  const { select } = pool.directory;
  await select(a.id, x.id);
  const s = topics.get(x.scope);
  const input = () => ({ requestId: crypto.randomUUID(), user: 'hello', revision: s.snapshot().revision });
  const { runId } = await s.send(input());
  assert.deepEqual(await pool.close(), [false]);
  assert.equal((await select(a.id, y.id)).error, 'CLOSED');
  pool.resume();
  assert.deepEqual(await select(a.id, y.id), y);
  assert.equal((await s.send(input())).error, 'UNSAVED');
  fail = false;
  assert.equal(await s.retry(runId), true);
  assert.equal(s.snapshot().turns.length, 1);
  assert.ok((await s.send(input())).runId);
  assert.deepEqual(await pool.close(), [true, true]);
});

test('executeForTopic routes by scope and resolves fresh executor per turn on open topics', async t => {
  const root = await mkdtemp(join(tmpdir(), 'fold-exec-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const r = await openRegistry(root);
  const a = await r.createAgent('A'), b = await r.createAgent('B');
  const x = await r.createTopic(a.id, 'first'), y = await r.createTopic(b.id, 'second');
  const topics = new Map();
  const settled = new Set();
  const waiters = new Map();
  const calls = [];
  const handlers = new Map();
  let opens = 0;
  const pool = topicSessions(
    root,
    r,
    topics,
    (scope, event) => {
      if (event.type === 'settled') {
        const key = `${scope}:${event.runId}`;
        settled.add(key);
        waiters.get(key)?.();
        waiters.delete(key);
      }
    },
    path => { opens++; return openHistory(path); },
    (scope, run) => {
      const user = run.history.turns.at(-1).user;
      calls.push({ scope, runId: run.runId, user, meterScope: run.meterScope });
      const handler = handlers.get(scope);
      if (!handler) throw new Error('NO_EXECUTOR');
      return handler(run, user);
    },
  );
  const runTurn = async (scope, user) => {
    const s = topics.get(scope);
    const { runId } = await s.send({ requestId: crypto.randomUUID(), user, revision: s.snapshot().revision });
    const key = `${scope}:${runId}`;
    if (!settled.has(key)) await new Promise(resolve => waiters.set(key, resolve));
    return { runId, turn: s.snapshot().turns.at(-1) };
  };

  await pool.directory.select(a.id, x.id);
  await pool.directory.select(b.id, y.id);
  assert.equal(opens, 2);

  handlers.set(x.scope, async (run, user) => {
    run.delta(`x1:${user}`);
    return `x1:${user}`;
  });
  handlers.set(y.scope, async (run, user) => {
    run.delta(`y1:${user}`);
    return `y1:${user}`;
  });

  const [rx1, ry1] = await Promise.all([runTurn(x.scope, 'ping'), runTurn(y.scope, 'pong')]);
  assert.equal(rx1.turn.status, 'completed');
  assert.equal(rx1.turn.assistant, 'x1:ping');
  assert.equal(ry1.turn.status, 'completed');
  assert.equal(ry1.turn.assistant, 'y1:pong');
  assert.equal(calls.find(c => c.runId === rx1.runId).scope, x.scope);
  assert.equal(calls.find(c => c.runId === ry1.runId).scope, y.scope);
  assert.notEqual(
    calls.find(c => c.runId === rx1.runId).meterScope,
    calls.find(c => c.runId === ry1.runId).meterScope,
  );

  // Swap, revoke and restore executor on already-open topic x without reopening.
  handlers.set(x.scope, async (_, user) => `x2:${user}`);
  const rx2 = await runTurn(x.scope, 'switch');
  assert.equal(rx2.turn.status, 'completed');
  assert.equal(rx2.turn.assistant, 'x2:switch');

  handlers.delete(x.scope);
  const rx3 = await runTurn(x.scope, 'revoked');
  assert.equal(rx3.turn.status, 'failed');
  assert.equal(Object.hasOwn(rx3.turn, 'assistant'), false);

  handlers.set(x.scope, async (_, user) => `x3:${user}`);
  const rx4 = await runTurn(x.scope, 'restored');
  assert.equal(rx4.turn.status, 'completed');
  assert.equal(rx4.turn.assistant, 'x3:restored');

  assert.equal(opens, 2);
  assert.deepEqual(
    topics.get(y.scope).snapshot().turns.map(turn => [turn.status, turn.assistant]),
    [['completed', 'y1:pong']],
  );
  assert.deepEqual(
    calls.filter(c => c.scope === x.scope).map(c => c.user),
    ['ping', 'switch', 'revoked', 'restored'],
  );
  assert.deepEqual(await pool.close(), [true, true]);
});
