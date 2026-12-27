import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createModelProfile } from '../runtime/model-profile.mjs';
import { createResponder } from '../runtime/agent.mjs';
import { openDemo } from '../experiments/forge-lite.mjs';

const packet = (delta, finish_reason = null) => `data: ${JSON.stringify({
  choices: [{ index: 0, delta, finish_reason }],
})}\n\n`;
const call = (id, name, args, index = 0) => ({
  index,
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});
function replyStream(res, data) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(data + 'data: [DONE]\n\n');
}
const toolInput = (signal = AbortSignal.timeout(4000), user = 'inspect total mismatch') => ({
  history: { turns: [{ runId: 'r', status: 'pending', user }] }, runId: 'r', signal, delta() {},
});

test('forge-lite runs forge_search, ability_read, forge_query through Pi loop over loopback and returns OK', { timeout: 10000 }, async t => {
  const requests = [];
  const plan = [
    call('call-1', 'forge_search', { text: 'total' }),
    call('call-2', 'ability_read', { name: 'forge' }),
    call('call-3', 'forge_query', { terms: ['total', 'price'] }),
  ];
  const server = createServer(async (req, res) => {
    let body = '';
    req.setEncoding('utf8');
    for await (const part of req) body += part;
    requests.push({ url: req.url, method: req.method, body: JSON.parse(body) });
    const step = requests.length;
    if (step <= plan.length) {
      replyStream(res, packet({ tool_calls: [plan[step - 1]] }, 'tool_calls'));
    } else {
      replyStream(res, packet({ content: 'OK' }, 'stop'));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });

  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const config = { baseUrl, modelId: 'fixture-chat', contextWindow: 8192, maxTokens: 64, temperature: 0 };
  const profile = createModelProfile(config, 'test-only');
  const { readers, revoke } = openDemo('topic-a');
  t.after(revoke);

  const reports = [];
  const chunks = [];
  const execute = createResponder(profile, undefined, r => reports.push(r), readers);
  const answer = await execute({
    ...toolInput(),
    delta: text => chunks.push(text),
  });

  assert.equal(answer, 'OK');
  assert.equal(chunks.join(''), 'OK');
  assert.equal(requests.length, 4);
  assert.ok(requests.every(r => r.method === 'POST' && r.url === '/v1/chat/completions'));
  assert.ok(requests.every(r => r.body.tools.length === readers.length));

  const toolMessages = requests[3].body.messages.filter(m => m.role === 'tool');
  assert.deepEqual(toolMessages.map(m => m.tool_call_id), ['call-1', 'call-2', 'call-3']);

  const searchPayload = JSON.parse(toolMessages[0].content);
  assert.equal(searchPayload.status, 'OK');
  assert.ok(toolMessages[0].content.includes('total.js'));
  assert.ok(toolMessages[0].content.includes('cart.js'));
  assert.ok(searchPayload.hints.some(h => h.includes('ability_read')));

  const guidePayload = JSON.parse(toolMessages[1].content);
  assert.equal(guidePayload.status, 'OK');
  assert.ok(guidePayload.manual.includes('forge_query'));

  const queryPayload = JSON.parse(toolMessages[2].content);
  assert.equal(queryPayload.status, 'OK');
  assert.ok(toolMessages[2].content.includes('total.js'));
  assert.ok(toolMessages[2].content.includes('cart.js'));

  assert.deepEqual(reports.map(r => r.hop), [1, 2, 3, 4]);
});

test('forge-lite rejects reader.read after revoke', async () => {
  const { readers, revoke } = openDemo('topic-a');
  const sampleArgs = {
    forge_files: {},
    forge_read: { path: 'total.js' },
    forge_search: { text: 'total' },
    forge_query: { terms: ['total', 'price'] },
    ability_read: { name: 'forge' },
  };
  revoke();
  for (const reader of readers) {
    await assert.rejects(
      reader.read(sampleArgs[reader.name], AbortSignal.timeout(1000)),
      { message: 'REVOKED' },
    );
  }
});

test('alias links retain supplied keys and exclude a different total export', async () => {
  const demo = openDemo('links');
  const tool = demo.readers.find(r => r.name === 'forge_links');
  const lookup = async path => JSON.parse(await tool.read({path, name:'total'}, AbortSignal.timeout(1000)));
  const row = await lookup('total.js');
  assert.deepEqual(row.definition.destructured, ['price','count']);
  assert.deepEqual(row.calls, [{file:'cart.js',line:3,caller:'checkout',alias:'compute',supplied:['price','quantity']}]);
  assert.deepEqual((await lookup('other.js')).calls, []);
  assert.equal((await lookup('../total.js')).status, 'NOT_AVAILABLE');
});

test('one query distinguishes same-name exports and tracks one turn', async () => {
  const demo = openDemo('alpha');
  const reader = demo.readers.find(t => t.name === 'forge_query');
  const ask = args => reader.read(args, AbortSignal.timeout(1000));
  const args = { terms: ['price', 'quantity'], symbol: 'total' };
  const {hits, matches} = JSON.parse(await ask(args));
  assert.equal(hits.filter(h => h.path === 'cart.js').length, 1);
  assert.deepEqual(matches.map(m => [m.definition.path, m.calls.map(c => c.alias)]), [['total.js',['compute']],['other.js',[]]]);
  await assert.rejects(ask({...args, code:'return 1'}), /INVALID/);
  assert.equal(demo.state().remaining, 15);
  assert.equal(demo.state().lastTool, 'forge_query');
  assert.equal(openDemo('beta').state().remaining, 16);
  demo.revoke();
  assert.equal(demo.state().remaining, 0);
});
