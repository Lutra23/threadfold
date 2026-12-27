import test from 'node:test';
import assert from 'node:assert/strict';
import { localMemory } from '../desktop/local-memory.mjs';

test('localMemory: initial status, case-insensitive sync recall, max 3 lines, CRLF', () => {
  const text = [
    'alpha intro',
    'hello One',
    'unrelated row',
    'prefix HELLO suffix',
    'another line',
    'Hello Three',
    'hello FOUR',
  ].join('\r\n');
  const signal = new AbortController().signal;
  const recall = localMemory('notes.txt', text);

  assert.deepEqual(recall.status(), { name: 'notes.txt', lines: null });

  const out = recall('HELLO', signal);
  assert.equal(typeof out, 'string');
  assert.equal(out, 'hello One\nprefix HELLO suffix\nHello Three');

  const status = recall.status();
  assert.deepEqual(status, { name: 'notes.txt', lines: [2, 4, 6] });
  status.lines.push(99);
  assert.deepEqual(recall.status(), { name: 'notes.txt', lines: [2, 4, 6] });
});

test('localMemory: Chinese query matching and empty string on miss', () => {
  const text = [
    '普通文本',
    '会议笔记：本地缓存策略已经确认',
    '最后一行',
  ].join('\n');
  const signal = new AbortController().signal;
  const recall = localMemory('zh.md', text);

  assert.equal(recall('缓存策略', signal), '会议笔记：本地缓存策略已经确认');
  assert.deepEqual(recall.status(), { name: 'zh.md', lines: [2] });

  assert.equal(recall('不存在关键词', signal), '');
  assert.deepEqual(recall.status(), { name: 'zh.md', lines: [] });

  assert.equal(recall('   ', signal), '');
  assert.deepEqual(recall.status(), { name: 'zh.md', lines: [] });
});

test('localMemory: aborted signal throws synchronously and preserves previous status', () => {
  const recall = localMemory('abort.txt', 'alpha\nhello world\nbeta');
  const ok = new AbortController().signal;
  assert.equal(recall('hello', ok), 'hello world');
  assert.deepEqual(recall.status(), { name: 'abort.txt', lines: [2] });

  const aborted = new AbortController();
  aborted.abort();
  assert.throws(
    () => recall('alpha', aborted.signal),
    err => err?.name === 'AbortError',
  );
  assert.deepEqual(recall.status(), { name: 'abort.txt', lines: [2] });
});
