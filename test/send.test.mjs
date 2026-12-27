import test from 'node:test';
import assert from 'node:assert/strict';
import { createSend } from '../desktop/vchat/composer/send.mjs';

const empty = { revision: 0, turns: [], live: null };
const turn = { runId: 'r', user: '问', status: 'pending' };
const live = (text, phase = 'running') => ({ runId: 'r', text, phase });
const completed = { revision: 2, turns: [{ ...turn, status: 'completed', assistant: '甲乙' }], live: null };

function fixture(t, methods = {}) {
  const states = [], frames = [], reads = [], sends = [];
  let notify, subscriptions = 0, releases = 0;
  const fold = {
    subscribe(fn) {
      subscriptions++;
      notify = fn;
      return () => { releases++; };
    },
    snapshot(scope, revision) {
      reads.push([scope, revision]);
      return methods.snapshot ? methods.snapshot(scope, revision) : empty;
    },
    send(...args) {
      sends.push(args);
      return methods.send(...args);
    },
    stop: methods.stop, retry: methods.retry,
  };
  const sender = createSend(fold, state => states.push(state), rows => frames.push(rows));
  t.after(() => {
    sender.dispose();
    assert.equal(subscriptions, 1);
    assert.equal(releases, 1);
  });
  return {
    ...sender, reads, sends, states, frames, notify: scope => notify({ scope }),
    get state() { return states.at(-1); },
    get rows() { return frames.at(-1); },
  };
}

test('同修订只替换活动稿，合并通知，终稿不重复，输入不推消息行', async t => {
  const slow = Promise.withResolvers();
  const docs = [
    { revision: 1, turns: [turn], live: live('甲') }, slow.promise,
    { revision: 1, live: live('甲乙') }, completed,
  ];
  const s = fixture(t, { snapshot: () => docs.shift() });
  const opening = s.select('A');
  assert.equal(s.state.phase, 'loading');
  assert.deepEqual(s.rows, []);
  await opening;
  const first = s.rows;
  assert.deepEqual(first, [
    { scope: 'A', runId: 'r', role: 'user', text: '问', state: 'pending' },
    { scope: 'A', runId: 'r', role: 'assistant', text: '甲', state: 'running' },
  ]);
  const count = s.frames.length;
  s.edit('下一问');
  assert.equal(s.frames.length, count);
  assert.equal(s.state.text, '下一问');
  assert.equal(s.state.canSend, false);
  await s.send();
  assert.equal(s.sends.length, 0);
  const reading = s.notify('A');
  s.notify('A');
  s.notify('A');
  s.notify('B');
  assert.equal(s.reads.length, 2);
  slow.resolve({ revision: 1, live: live('甲') });
  await reading;
  assert.equal(s.frames.length, count + 1);
  assert.equal(s.rows[0], first[0]);
  assert.equal(first[1].text, '甲');
  assert.equal(s.rows[1].text, '甲乙');
  await s.notify('A');
  assert.deepEqual(s.reads, [['A', -1], ['A', 1], ['A', 1], ['A', 1]]);
  assert.deepEqual(s.rows, [
    { ...first[0], state: 'completed' }, { ...first[1], text: '甲乙', state: 'completed' },
  ]);
  assert.equal(s.state.phase, 'idle');
  assert.equal(s.state.canSend, true);
});

test('满页追加与提交仅创建变化行，历史修订不沿用旧正文，换页不复用旧 scope', async t => {
  const prefix = Array.from({ length: 511 }, (_, i) => ({ ...completed.turns[0], runId: `r${i}` }));
  const docs = [prefix, [...prefix, turn], [...prefix, ...completed.turns],
    [{ ...prefix[0], assistant: '更正' }, ...prefix.slice(1)], prefix];
  let revision = 0;
  const s = fixture(t, { snapshot: () => ({ turns: docs.shift(), revision: ++revision, live: null }) });
  await s.select('A');
  const initial = s.rows;
  await s.notify('A');
  const pending = s.rows;
  const replacements = prior => s.rows.filter((r, i) => r !== prior[i]).length;
  assert.equal(replacements(initial), 1);
  await s.notify('A');
  assert.equal(replacements(pending), 2);
  assert.equal(pending.at(-1).state, 'pending');
  assert.equal(s.rows.at(-1).state, 'completed');
  await s.notify('A');
  assert.equal(s.rows[1].text, '更正');
  assert.equal(initial[1].text, '甲乙');
  await s.select('B');
  assert.ok(s.rows.every(r => r.scope === 'B'));
});

test('切页立即清空；A → B → A 串行重读 A，丢弃迟到结果，销毁后不再推送', async t => {
  const oldA = Promise.withResolvers(), oldB = Promise.withResolvers(), last = Promise.withResolvers();
  const docs = [completed, oldA.promise, oldB.promise, empty, last.promise];
  const s = fixture(t, { snapshot: () => docs.shift() });
  await s.select('A');
  s.edit('A 稿');
  const a = s.notify('A');
  const b = s.select('B');
  assert.deepEqual(s.rows, []);
  assert.equal(s.state.text, '');
  s.edit('B 稿');
  const again = s.select('A');
  assert.equal(s.state.text, 'A 稿');
  assert.equal(s.state.canSend, false);
  assert.equal(s.reads.length, 3);
  const count = s.states.length, frames = s.frames.length;
  oldB.reject(new Error('迟到'));
  oldA.resolve(completed);
  await Promise.all([a, b, again]);
  assert.deepEqual(s.reads, [['A', -1], ['A', 2], ['B', -1], ['A', -1]]);
  assert.equal(s.states.length, count + 1);
  assert.equal(s.state.phase, 'idle');
  assert.ok(s.frames.slice(frames).every(rows => !rows.length));
  const pending = s.notify('A');
  const before = s.frames.length;
  s.dispose();
  s.notify('A');
  last.resolve(completed);
  await pending;
  assert.equal(s.frames.length, before);
  assert.equal(s.states.length, count + 1);
  assert.equal(s.reads.length, 5);
});

test('双击只发送一次，迟到确认不能清掉改回原文的新意图，也不刷新别页', async t => {
  const ack = Promise.withResolvers();
  const s = fixture(t, { send: () => ack.promise });
  await s.select('A');
  s.edit('原文');
  const sending = s.send();
  assert.equal(s.state.phase, 'sending');
  await s.send();
  assert.equal(s.sends.length, 1);
  s.edit('新稿');
  s.edit('原文');
  await s.select('B');
  s.edit('另页');
  const count = s.states.length;
  ack.resolve({ runId: 'r', status: 'pending' });
  await sending;
  assert.equal(s.states.length, count);
  assert.equal(s.reads.length, 2);
  assert.equal(s.state.text, '另页');
  await s.select('A');
  assert.equal(s.state.text, '原文');
  await s.send();
  assert.notEqual(s.sends[0][1], s.sends[1][1]);
  assert.equal(s.state.text, '');
});

test('收到确认即清已发版本，不等慢快照，快照到达不改新稿', async t => {
  const slow = Promise.withResolvers();
  const s = fixture(t, {
    snapshot: (_, revision) => revision < 0 ? empty : slow.promise,
    send: () => ({ runId: 'r', status: 'pending' }),
  });
  await s.select('A');
  s.edit('问');
  const sending = s.send();
  assert.equal(s.state.text, '问');
  await Promise.resolve();
  assert.equal(s.reads.length, 2);
  assert.equal(s.state.text, '');
  s.edit('下一问');
  slow.resolve({ revision: 1, turns: [turn], live: live('甲') });
  await sending;
  assert.equal(s.state.text, '下一问');
  assert.equal(s.state.phase, 'running');
});

test('丢失确认后保留原文和请求 ID；历史已完成时人工重送只确认一次', async t => {
  const accepted = new Set();
  const s = fixture(t, {
    snapshot: () => accepted.size ? completed : empty,
    async send(scope, id) {
      if (accepted.has(id)) return { runId: 'r', status: 'completed' };
      accepted.add(id);
      throw new Error('ACK lost');
    },
  });
  await s.select('A');
  s.edit('问');
  await s.send();
  assert.equal(s.state.phase, 'error');
  assert.match(s.state.status, /确认/);
  assert.equal(s.state.text, '问');
  assert.equal(s.state.canSend, true);
  await s.send();
  const id = s.sends[0][1];
  assert.ok(id);
  assert.deepEqual(s.sends, [['A', id, 0, '问'], ['A', id, 2, '问']]);
  assert.equal(accepted.size, 1);
  assert.equal(s.state.text, '');
  assert.equal(s.rows.length, 2);
});

test('BUSY、STALE、写入失败保留原样草稿，不自动派发', async t => {
  const errors = ['BUSY', 'STALE', 'STORAGE'];
  const s = fixture(t, { send: () => ({ error: errors.shift() }) });
  await s.select('A');
  s.edit('  ');
  assert.equal(s.state.canSend, false);
  s.edit('  问\n');
  for (const status of [/还在回复/, /历史已更新/, /不可写/]) {
    await s.send();
    assert.equal(s.state.text, '  问\n');
    assert.equal(s.state.phase, 'error');
    assert.match(s.state.status, status);
  }
  assert.equal(s.sends.length, 3);
});

for (const [op, phase] of [['stop', 'running'], ['retry', 'unsaved']]) {
  test(`${op} 拒绝立即提示，不等快照，不改按钮、消息行或草稿，完成后解除`, async t => {
    const slow = Promise.withResolvers();
    const docs = [{ revision: 1, turns: [turn], live: live('甲', phase) }, slow.promise, completed];
    const s = fixture(t, { snapshot: () => docs.shift(), [op]: async () => { throw new Error('断开'); } });
    await s.select('A');
    s.edit('下一问');
    const before = s.state, count = s.frames.length;
    const pending = s[op]();
    await Promise.resolve();
    assert.deepEqual(s.state, { ...before, status: '操作未确认。' });
    assert.equal(s.frames.length, count);
    slow.resolve({ revision: 1, live: live('甲乙', phase) });
    await pending;
    s.edit('改稿');
    assert.equal(s.state.status, '操作未确认。');
    await s.notify('A');
    assert.deepEqual(s.state, { scope: 'A', text: '改稿', phase: 'idle', status: '就绪', canSend: true });
  });
}

test('停止未确认不覆盖发送确认错误，读取失败优先，恢复后只提示当前阶段', async t => {
  const docs = [empty, { revision: 1, turns: [turn], live: live('甲') }, { error: '读取失败' },
    { revision: 1, live: live('甲') }, { revision: 1, live: live('甲乙', 'saving') }, completed];
  const s = fixture(t, {
    snapshot: () => docs.shift(),
    send() { throw new Error('ACK lost'); },
    stop() { throw new Error('断开'); },
  });
  await s.select('A');
  s.edit('问');
  await s.send();
  await s.stop();
  assert.equal(s.state.status, '无法读取，请重新打开。');
  await s.notify('A');
  assert.equal(s.state.status, '操作未确认。');
  await s.notify('A');
  assert.equal(s.state.status, '正在保存…');
  await s.notify('A');
  assert.equal(s.state.status, '未收到确认，可用原文重试。');
  assert.equal(s.state.text, '问');
});

test('重试迟到拒绝不串到同 run 的下一轮未保存、其他 run 或回切页', async t => {
  const unsaved = { revision: 1, turns: [turn], live: live('甲', 'unsaved') };
  const saving = { revision: 1, live: live('甲', 'saving') };
  const next = { revision: 3, turns: [...completed.turns, { ...turn, runId: 'next' }],
    live: { ...unsaved.live, runId: 'next' } };
  for (const changes of [[saving, unsaved], [next], [empty, unsaved]]) {
    const late = Promise.withResolvers();
    let doc = unsaved;
    const s = fixture(t, { snapshot: () => doc, retry: () => late.promise });
    await s.select('A');
    const pending = s.retry();
    for (doc of changes) await s.select(doc === empty ? 'B' : 'A');
    const count = s.states.length;
    late.reject(new Error('迟到'));
    await pending;
    doc = empty;
    await s.notify('A');
    assert.ok(s.states.slice(count).every(state => state.status !== '操作未确认。'));
    assert.equal(s.state.phase, 'idle');
  }
});

test('保存失败阻止发送，重试仅保存原 run，终态恢复草稿可发', async t => {
  const retries = [];
  const docs = [
    { revision: 1, turns: [turn], live: live('甲乙', 'saving') },
    { revision: 1, live: live('甲乙', 'unsaved') }, completed,
  ];
  const s = fixture(t, { snapshot: () => docs.shift(), retry: (...args) => retries.push(args) });
  await s.select('A');
  assert.equal(s.state.phase, 'saving');
  await s.retry();
  await s.notify('A');
  s.edit('下一问');
  assert.equal(s.state.phase, 'unsaved');
  assert.equal(s.rows[1].state, 'unsaved');
  assert.equal(s.rows[1].text, '甲乙');
  assert.equal(s.state.canSend, false);
  await s.send();
  await s.stop();
  await s.retry();
  assert.deepEqual(retries, [['A', 'r']]);
  assert.equal(s.sends.length, 0);
  assert.equal(s.state.text, '下一问');
  assert.equal(s.state.canSend, true);
  assert.equal(s.rows.length, 2);
  assert.equal(s.rows[1].state, 'completed');
});

test('空活动稿不造气泡，停止只传当前 run，取消/失败/中断只留用户行', async t => {
  const stops = [];
  const turns = ['failed', 'interrupted'].map(status => ({ ...turn, runId: status, status }));
  const docs = [
    { revision: 5, turns: [...turns, turn], live: live('') },
    { revision: 5, live: live('片段') }, { revision: 5, live: null },
    { revision: 6, turns: [...turns, { ...turn, status: 'cancelled' }], live: null },
  ];
  const s = fixture(t, { snapshot: () => docs.shift(), stop: (...args) => stops.push(args) });
  await s.select('A');
  assert.equal(s.state.phase, 'running');
  assert.equal(s.rows.length, 3);
  await s.notify('A');
  assert.equal(s.rows.length, 4);
  await s.stop();
  assert.equal(s.rows.length, 3);
  await s.notify('A');
  await s.stop();
  assert.deepEqual(stops, [['A', 'r']]);
  assert.ok(s.rows.every(r => r.role === 'user'));
  assert.deepEqual(s.rows.map(r => r.state), ['failed', 'interrupted', 'cancelled']);
});

test('空助手不能向旧话题发送，旧快照迟到不回填，切回恢复草稿', async t => {
  const slow = Promise.withResolvers();
  const s = fixture(t, { snapshot: () => slow.promise });
  const pending = s.select('A');
  s.edit('未发草稿');
  s.select(null);
  slow.resolve(completed);
  await pending;
  s.notify('A');
  s.edit('错误目标');
  await s.send();
  assert.equal(s.state.phase, 'empty');
  assert.deepEqual(s.rows, []);
  assert.deepEqual(s.sends, []);
  assert.deepEqual(s.reads, [['A', -1]]);
  await s.select('A');
  assert.equal(s.state.text, '未发草稿');
  assert.equal(s.rows.length, 2);
});
