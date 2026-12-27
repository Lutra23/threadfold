import test from 'node:test';
import assert from 'node:assert/strict';
import { webSearch } from '../desktop/web-search.mjs';

const SECRET_KEY = 'bsa-synthetic-secret-token-9f8e7d';
const UNAVAILABLE = 'Search unavailable. Do not retry automatically.';
const DECLINED = 'Search declined. Do not retry.';

function jsonResponse(payload, status = 200) {
  const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
  return new Response(bytes, { status, headers: { 'content-type': 'application/json' } });
}

test('webSearch: missing or blank key returns null', () => {
  const approve = async () => true;
  const request = () => assert.fail('unexpected request');
  for (const key of [undefined, null, '', '   \t\n  ']) {
    assert.equal(webSearch({ key, approve, request }), null);
  }
});

test('webSearch: invalid queries return fixed message without approval or request', async () => {
  const signal = new AbortController().signal;
  const reader = webSearch({
    key: SECRET_KEY,
    approve: () => assert.fail('unexpected approve'),
    request: () => assert.fail('unexpected request'),
  });
  for (const query of [null, 42, '', '   ', 'a'.repeat(257), 'hi\nworld', 'a\u0000b', 'a\u200bb', 'a\u2028b']) {
    assert.equal(await reader.read({ query }, signal), 'Invalid search query.');
  }
});

test('webSearch: declined or non-boolean approval stops before request', async () => {
  const signal = new AbortController().signal;
  const seen = [];
  for (const answer of [false, null, undefined, 'yes', 1]) {
    const reader = webSearch({
      key: SECRET_KEY,
      approve: async query => {
        seen.push(query);
        return answer;
      },
      request: () => assert.fail('unexpected request'),
    });
    assert.equal(await reader.read({ query: 'node test' }, signal), DECLINED);
  }
  assert.deepEqual(seen, Array(5).fill('node test'));
});

test('webSearch: Brave request contract and filtered JSON results', async () => {
  const controller = new AbortController();
  const captured = [];
  const reader = webSearch({
    key: SECRET_KEY,
    approve: async query => {
      assert.equal(query, 'brave search api');
      return true;
    },
    request: async (url, init) => {
      captured.push({ url, init });
      return jsonResponse({
        web: {
          results: [
            { title: 'A'.repeat(200), url: 'https://example.com/a', description: 'S'.repeat(600) },
            { title: 'Skip JS', url: 'javascript:alert(1)', description: 'bad' },
            { title: 'Skip File', url: 'file:///etc/passwd', description: 'bad' },
            { title: 'Skip Creds', url: 'https://user:pass@example.com/', description: 'bad' },
            { title: 'Skip Long', url: `https://example.com/${'x'.repeat(1010)}`, description: 'bad' },
            { title: 123, url: 'https://example.com/no-title', description: 'bad' },
            { title: 'No Desc', url: 'http://example.org', description: null },
            { title: 'Three', url: 'https://example.net/3', description: 'ok3' },
            { title: 'Four', url: 'https://example.net/4', description: 'ok4' },
            { title: 'Five', url: 'https://example.net/5', description: 'ok5' },
            { title: 'Six Dropped', url: 'https://example.net/6', description: 'ok6' },
          ],
        },
      });
    },
  });

  const text = await reader.read({ query: 'brave search api' }, controller.signal);
  assert.equal(captured.length, 1);
  const parsedUrl = new URL(captured[0].url);
  assert.equal(parsedUrl.origin + parsedUrl.pathname, 'https://api.search.brave.com/res/v1/web/search');
  assert.equal(parsedUrl.searchParams.get('q'), 'brave search api');
  assert.equal(parsedUrl.searchParams.get('count'), '5');
  assert.equal(parsedUrl.searchParams.get('text_decorations'), 'false');
  assert.equal(captured[0].init.redirect, 'error');
  assert.equal(captured[0].init.signal, controller.signal);
  assert.equal(captured[0].init.headers.Accept, 'application/json');
  assert.equal(captured[0].init.headers['X-Subscription-Token'], SECRET_KEY);

  const parsed = JSON.parse(text);
  assert.deepEqual(parsed, {
    results: [
      { title: 'A'.repeat(160), url: 'https://example.com/a', snippet: 'S'.repeat(500) },
      { title: 'No Desc', url: 'http://example.org/', snippet: '' },
      { title: 'Three', url: 'https://example.net/3', snippet: 'ok3' },
      { title: 'Four', url: 'https://example.net/4', snippet: 'ok4' },
      { title: 'Five', url: 'https://example.net/5', snippet: 'ok5' },
    ],
  });
  assert.equal(text.includes(SECRET_KEY), false);
});

test('webSearch: failures, oversized body, HTTP error, and key leak return fixed text', async () => {
  const signal = new AbortController().signal;
  const approve = async () => true;

  let cancelled = false;
  const cases = [
    async () => { throw new Error(`network fail with ${SECRET_KEY}`); },
    async () => ({ ok: false, body: { cancel: async () => { cancelled = true; } } }),
    async () => new Response(Buffer.alloc(512 * 1024 + 1, 0x61), { status: 200 }),
    async () => new Response('not-json', { status: 200 }),
    async () => jsonResponse({ web: { results: [{ title: 'Leak', url: 'https://example.com/', description: SECRET_KEY }] } }),
  ];

  for (const request of cases) {
    const reader = webSearch({ key: SECRET_KEY, approve, request });
    const out = await reader.read({ query: 'safe failure' }, signal);
    assert.equal(out, UNAVAILABLE);
    assert.equal(out.includes(SECRET_KEY), false);
  }
  assert.equal(cancelled, true);

  const approveErrorReader = webSearch({
    key: SECRET_KEY,
    approve: async () => { throw new Error(`boom ${SECRET_KEY}`); },
    request: () => assert.fail('unexpected request'),
  });
  assert.equal(await approveErrorReader.read({ query: 'approve boom' }, signal), UNAVAILABLE);
});

test('webSearch: aborted signal throws before approve, during approve, during request, and after body', async () => {
  const preAborted = new AbortController();
  preAborted.abort();
  const preReader = webSearch({
    key: SECRET_KEY,
    approve: () => assert.fail('unexpected approve'),
    request: () => assert.fail('unexpected request'),
  });
  await assert.rejects(preReader.read({ query: 'q' }, preAborted.signal), err => err?.name === 'AbortError');

  const duringApprove = new AbortController();
  const approveAbortReader = webSearch({
    key: SECRET_KEY,
    approve: async () => {
      duringApprove.abort();
      return true;
    },
    request: () => assert.fail('unexpected request'),
  });
  await assert.rejects(approveAbortReader.read({ query: 'q' }, duringApprove.signal), err => err?.name === 'AbortError');

  const duringRequest = new AbortController();
  const reqAbortReader = webSearch({
    key: SECRET_KEY,
    approve: async () => true,
    request: async () => {
      duringRequest.abort();
      throw new Error(`aborted ${SECRET_KEY}`);
    },
  });
  await assert.rejects(reqAbortReader.read({ query: 'q' }, duringRequest.signal), err => err?.name === 'AbortError');

  const afterBody = new AbortController();
  const bodyAbortReader = webSearch({
    key: SECRET_KEY,
    approve: async () => true,
    request: async () => ({
      ok: true,
      body: (async function* () {
        yield Buffer.from(JSON.stringify({ web: { results: [] } }), 'utf8');
        afterBody.abort();
      })(),
    }),
  });
  await assert.rejects(bodyAbortReader.read({ query: 'q' }, afterBody.signal), err => err?.name === 'AbortError');
});
