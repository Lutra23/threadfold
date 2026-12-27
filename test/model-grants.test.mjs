import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { modelGrants } from '../desktop/model-grants.mjs';
import { createModelProfile } from '../runtime/model-profile.mjs';
import { createSession } from '../runtime/session.mjs';
import { openHistory } from '../runtime/history.mjs';

const frame = (content, finish_reason = null) => 'data: ' + JSON.stringify({
  choices: [{ index: 0, delta: { content }, finish_reason }],
}) + '\n\n';

async function serverFixture(t, reply) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = '';
    req.setEncoding('utf8');
    for await (const part of req) body += part;
    const entry = { url: req.url, method: req.method, headers: req.headers, body: JSON.parse(body) };
    requests.push(entry);
    reply(res, requests.length, entry.body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const makeProfile = () => createModelProfile(
    { baseUrl, modelId: 'fixture-chat', contextWindow: 4096, maxTokens: 64, temperature: 0 },
    'test-only'
  );
  return { requests, makeProfile };
}

async function openTopicSession(t, grants, scope, events = []) {
  const dir = await mkdtemp(join(tmpdir(), 'threadfold-grant-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'topic');
  const session = createSession(
    await openHistory(path),
    event => events.push(event),
    run => grants.executeForTopic(scope, run),
    4000
  );
  t.after(() => session.close());
  return { session, path };
}

async function sendAndSettle(t, session, user) {
  const revision = session.snapshot().revision;
  const ack = await session.send({ requestId: randomUUID(), user, revision });
  assert.equal(ack.status, 'pending');
  await t.waitFor(() => assert.equal(session.snapshot().live, null), { interval: 5, timeout: 4500 });
  return ack;
}

test('default offline, two authorized turns, other topic isolated', { timeout: 10000 }, async t => {
  const { requests, makeProfile } = await serverFixture(t, (res, index) => {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    res.end(frame(`在线答${index}`, 'stop') + 'data: [DONE]\n\n');
  });
  const grants = modelGrants();
  const topicA = 'scope-a';
  const topicB = 'scope-b';
  const a = await openTopicSession(t, grants, topicA);
  const b = await openTopicSession(t, grants, topicB);

  assert.equal(grants.enabled(topicA), false);
  assert.equal(grants.enabled(topicB), false);

  // 未授权话题保持默认离线且零 POST
  await sendAndSettle(t, b.session, '离线提问');
  assert.equal(requests.length, 0);
  const bTurnsBefore = b.session.snapshot().turns;
  assert.equal(bTurnsBefore.length, 1);
  assert.equal(bTurnsBefore[0].status, 'completed');
  assert.match(bTurnsBefore[0].assistant, /离线/);

  // 仅授权 topicA，连续两轮走本地回环
  const profileA = makeProfile();
  grants.enable(topicA, profileA);
  assert.equal(grants.enabled(topicA), true);
  assert.equal(grants.enabled(topicB), false);

  await sendAndSettle(t, a.session, '第一问');
  await sendAndSettle(t, a.session, '第二问');

  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, '/v1/chat/completions');
  assert.equal(requests[0].method, 'POST');
  assert.deepEqual(requests[0].body.messages, [
    { role: 'system', content: 'You are a helpful assistant.' },
    { role: 'user', content: '第一问' },
  ]);
  assert.deepEqual(requests[1].body.messages, [
    ...requests[0].body.messages,
    { role: 'assistant', content: '在线答1' },
    { role: 'user', content: '第二问' },
  ]);
  assert.deepEqual(a.session.snapshot().turns.map(turn => [turn.status, turn.assistant]), [
    ['completed', '在线答1'],
    ['completed', '在线答2'],
  ]);

  // topicB 仍然隔离在离线路径，不产生额外 POST
  await sendAndSettle(t, b.session, '再次离线');
  assert.equal(requests.length, 2);
  assert.equal(b.session.snapshot().turns.length, 2);
  assert.equal(b.session.snapshot().turns[1].status, 'completed');
  assert.match(b.session.snapshot().turns[1].assistant, /离线/);

  const diskA = await readFile(join(a.path, 'history.json'), 'utf8');
  assert.doesNotMatch(diskA, /test-only|Bearer/);
});

test('existing offline history is rejected with zero POST and revokes grant', { timeout: 10000 }, async t => {
  const { requests, makeProfile } = await serverFixture(t, res => {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    res.end(frame('should-not-happen', 'stop') + 'data: [DONE]\n\n');
  });
  const grants = modelGrants();
  const scope = 'scope-offline-history';
  const { session } = await openTopicSession(t, grants, scope);

  await sendAndSettle(t, session, '授权前离线消息');
  assert.equal(session.snapshot().turns.length, 1);
  assert.equal(session.snapshot().turns[0].status, 'completed');
  assert.equal(requests.length, 0);

  const profile = makeProfile();
  grants.enable(scope, profile);
  assert.equal(grants.enabled(scope), true);

  await sendAndSettle(t, session, '授权后尝试发送');
  assert.equal(requests.length, 0);
  assert.equal(grants.enabled(scope), false);
  assert.deepEqual(session.snapshot().turns.map(turn => [turn.status, turn.assistant]), [
    ['completed', session.snapshot().turns[0].assistant],
    ['failed', undefined],
  ]);
  assert.throws(() => profile.authorize('http://127.0.0.1/v1/chat/completions'), { message: 'FORBIDDEN' });

  // 撤销后再发回落离线且依旧零 POST
  await sendAndSettle(t, session, '撤权后继续聊');
  assert.equal(requests.length, 0);
  assert.equal(session.snapshot().turns[2].status, 'completed');
  assert.match(session.snapshot().turns[2].assistant, /离线/);
});

test('revoke aborts in-flight authorized request', { timeout: 10000 }, async t => {
  const started = Promise.withResolvers();
  let serverClosed = false;
  const { requests, makeProfile } = await serverFixture(t, res => {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    res.write(frame('半截'));
    res.on('close', () => { serverClosed = true; });
    started.resolve();
  });
  const grants = modelGrants();
  const scope = 'scope-inflight';
  const events = [];
  const { session } = await openTopicSession(t, grants, scope, events);

  const profile = makeProfile();
  grants.enable(scope, profile);

  const ack = await session.send({ requestId: randomUUID(), user: '长流请求', revision: 0 });
  assert.equal(ack.status, 'pending');
  await started.promise;
  await t.waitFor(() => assert.equal(session.snapshot().live?.text, '半截'), { interval: 5, timeout: 4500 });

  grants.revoke(scope);
  assert.equal(grants.enabled(scope), false);
  await t.waitFor(() => assert.equal(session.snapshot().live, null), { interval: 5, timeout: 4500 });
  await t.waitFor(() => assert.equal(serverClosed, true), { interval: 5, timeout: 4500 });

  assert.equal(requests.length, 1);
  assert.deepEqual(session.snapshot().turns.map(turn => [turn.status, turn.assistant]), [
    ['failed', undefined],
  ]);
  assert.equal(events.filter(e => e.type === 'settled').length, 1);
  assert.throws(() => profile.authorize('http://127.0.0.1/v1/chat/completions'), { message: 'FORBIDDEN' });

  // 撤权后后续请求走离线且不再 POST
  await sendAndSettle(t, session, '撤权后消息');
  assert.equal(requests.length, 1);
  assert.equal(session.snapshot().turns[1].status, 'completed');
  assert.match(session.snapshot().turns[1].assistant, /离线/);
});

test('tool and recall grants are independent and recalled data stays ephemeral', async t => {
  const { requests, makeProfile } = await serverFixture(t, res => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(frame('ok', 'stop') + 'data: [DONE]\n\n');
  });
  const grants = modelGrants();
  const { session } = await openTopicSession(t, grants, 'a');
  grants.enable('a', makeProfile());
  const id = grants.identity('a');
  const calls = [];
  grants.setSource('a', id, 'memory', async query => { calls.push(query); return 'SECRET_NOTE'; });
  grants.setSource('a', id, 'tools', [{ name: 'read_note', description: 'Read note',
    parameters: { type: 'object', properties: {} }, read: async () => 'ok' }]);
  await sendAndSettle(t, session, 'first');
  grants.setSource('a', id, 'memory', null);
  await sendAndSettle(t, session, 'second');
  grants.setSource('a', id, 'tools', null);
  await sendAndSettle(t, session, 'third');
  assert.deepEqual(calls, ['first']);
  assert.equal(requests.length, 3);
  assert.match(requests[0].body.messages.at(-1).content, /SECRET_NOTE/);
  assert.doesNotMatch(JSON.stringify([session.snapshot(), ...requests.slice(1)]), /SECRET_NOTE/);
  assert.deepEqual(requests.map(r => r.body.tools?.length ?? 0), [1, 1, 0]);
  grants.revoke('a');
  grants.enable('a', makeProfile());
  assert.throws(() => grants.setSource('a', id, 'tools', []), /FORBIDDEN/);
  grants.clear();
});
