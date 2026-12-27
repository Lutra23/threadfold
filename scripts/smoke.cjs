'use strict';
if (!process.versions.electron) return require('./run-smoke.cjs')(__filename);
const { app } = require('electron');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { openWindow } = require('../desktop/main.cjs');

app.on('window-all-closed', () => {});
const deadline = setTimeout(() => { console.error('directory smoke timeout'); app.exit(1); }, 45000);

async function exercise(root) {
  let win = await openWindow(root);
  const js = source => win.webContents.executeJavaScript(source);
  assert.equal(win.webContents.session.isSpellCheckerEnabled(), false);
  const url = win.webContents.getURL();
  assert.equal(url, require('node:url').pathToFileURL(join(__dirname, '../desktop/vchat/main.html')).href);
  assert.equal(await js("typeof window.electronAPI"), 'undefined');
  assert.equal(await js("fold.snapshot('local/one').then(r => r.ok === true || Array.isArray(r.turns))"), false);
  console.log('JOIN', url, 'legacy bridge absent; demo scope unavailable');
  const wait = async condition => {
    for (let i = 0; i < 160; i++) {
      if (await js(condition)) return;
      await delay(50);
    }
    const status = await js(`document.getElementById('status')?.textContent || ''`);
    const alertText = await js(`document.querySelector('dialog [role="alert"]')?.textContent || ''`);
    throw new Error(`timeout: ${condition} / status=${status}${alertText ? ` / alert=${alertText}` : ''}`);
  };
  const close = async () => {
    const done = once(win, 'closed');
    win.close();
    await done;
  };
  const click = id => js(`document.getElementById(${JSON.stringify(id)}).click()`);
  const submitDialog = async (triggerId, value) => {
    await click(triggerId);
    await wait(`Boolean(document.querySelector('dialog[open]'))`);
    await js(`(() => {
      const dialog = document.querySelector('dialog[open]');
      const form = dialog.querySelector('form');
      const input = dialog.querySelector('input');
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      dialog.querySelector('#saveEntry').click();
      dialog.querySelector('#saveEntry').click();
    })()`);
    await wait(`!document.querySelector('dialog[open]')`);
  };

  const agentName = '助手甲';
  const topicName = '话题一';
  const ready = `document.getElementById('status').textContent === '就绪'`;
  const hasTopicAndInput = `document.querySelector('#topicList button') !== null && !document.getElementById('messageInput').disabled && ${ready}`;

  await wait(`document.getElementById('status').textContent === '请先新建助手'`);
  assert.equal(await js('typeof require'), 'undefined');
  assert.equal(await js('typeof process'), 'undefined');
  assert.equal(await js(`document.getElementById('createAgent').disabled`), false);
  assert.equal(await js(`document.querySelectorAll('#agentList button').length`), 0);
  assert.equal(await js(`document.querySelectorAll('#topicList button').length`), 0);
  assert.equal(await js(`document.getElementById('messageInput').disabled`), true);
  assert.deepEqual(await js(`window.foldRegistry.listAgents()`), []);

  await submitDialog('createAgent', agentName);
  await wait(`document.querySelector('#agentList button')?.lastElementChild.textContent.trim() === ${JSON.stringify(agentName)}`);
  assert.equal(await js(`document.querySelectorAll('#topicList button').length`), 0);
  assert.equal(await js(`document.getElementById('messageInput').disabled`), true);

  await submitDialog('createTopic', topicName);
  await wait(hasTopicAndInput);
  assert.equal(await js(`document.querySelectorAll('#agentList button').length`), 1);
  assert.equal(await js(`document.querySelectorAll('#topicList button').length`), 1);
  assert.equal(await js(`document.querySelector('#agentList button').lastElementChild.textContent.trim()`), agentName);
  assert.equal(await js(`document.querySelector('#topicList button').lastElementChild.textContent.trim()`), topicName);
  assert.equal(await js(`document.getElementById('messageInput').disabled`), false);

  const [agent] = await js('window.foldRegistry.listAgents()');
  const [topic] = await js(`window.foldRegistry.listTopics(${JSON.stringify(agent.id)})`);
  assert.ok(agent.id && topic.id);
  const checkRenamed = async () => {
    await wait(hasTopicAndInput);
    for (const [kind, name, rows, id] of [
      ['agent', '助手乙', await js('window.foldRegistry.listAgents()'), agent.id],
      ['topic', '话题二', await js(`window.foldRegistry.listTopics(${JSON.stringify(agent.id)})`), topic.id],
    ]) {
      assert.deepEqual(rows.map(row => [row.id, row.name]), [[id, name]]);
      assert.deepEqual(await js(`Array.from(document.querySelectorAll('#${kind}List button'), b => b.lastElementChild.textContent.trim())`), [name]);
    }
  };
  await submitDialog('renameAgent', '助手乙');
  await wait(hasTopicAndInput);
  await submitDialog('renameTopic', '话题二');
  await checkRenamed();
  await close();
  win = await openWindow(root);
  await checkRenamed();
  const chat = `document.querySelector('#chatMessages').textContent`;
  const send = async text => {
    await js(`(() => { const input = document.querySelector('#messageInput');
      input.value = ${JSON.stringify(text)}; input.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await click('sendMessageBtn');
    await wait(`${chat}.includes('${text}') && ${ready}`);
  };
  await send('ONLY_FIRST');
  await submitDialog('createAgent', '助手丙');
  await wait(`document.querySelectorAll('#agentList button').length === 2`);
  await submitDialog('createTopic', '话题二');
  await wait(`${hasTopicAndInput} && !${chat}.includes('ONLY_FIRST')`);
  const other = (await js('foldRegistry.listAgents()')).find(row => row.id !== agent.id);
  const [second] = await js(`foldRegistry.listTopics('${other.id}')`);
  assert.equal(second.name, '话题二');
  assert.notEqual(second.scope, topic.scope);
  assert.equal((await js(`foldRegistry.select('${other.id}','${topic.id}')`)).error, 'FORBIDDEN');
  assert.ok(!(await js(chat)).includes('ONLY_FIRST'));
  await send('ONLY_SECOND');
  const verify = async () => {
    await wait(hasTopicAndInput);
    for (const [name, own, foreign] of [['助手乙','ONLY_FIRST','ONLY_SECOND'], ['助手丙','ONLY_SECOND','ONLY_FIRST']]) {
      await js(`Array.from(document.querySelectorAll('#agentList button')).find(b => b.lastElementChild.textContent.trim() === '${name}').click()`);
      await wait(`${chat}.includes('${own}') && ${ready}`);
      assert.equal(await js(`document.querySelector('#topicList button').lastElementChild.textContent.trim()`), '话题二');
      assert.ok(!(await js(chat)).includes(foreign));
    }
  };
  await verify();
  await close();
  win = await openWindow(root);
  await verify();
  console.log('PASS U02 directory creation, rename, stable IDs, ownership and same-name history isolation across reopen');
  const { readFile, rename } = require('node:fs/promises');
  const dir = join(root, `topic-${other.id}-${second.id}`);
  const disk = async () => JSON.parse(await readFile(join(dir, 'history.json'), 'utf8'));
  const type = text => js(`(() => { messageInput.focus(); messageInput.value=${JSON.stringify(text)};
    messageInput.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  const enter = (options = {}) => js(`messageInput.dispatchEvent(new KeyboardEvent('keydown',
    {key:'Enter', bubbles:true, cancelable:true, ...${JSON.stringify(options)}}))`);
  const running = `!document.getElementById('stop').hidden`;
  await type('选字');
  assert.equal(await enter({isComposing:true}), true);
  assert.equal(await enter({keyCode:229}), true);
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Enter',modifiers:['shift']});
  win.webContents.sendInputEvent({type:'char',keyCode:'\r',modifiers:['shift']});
  win.webContents.sendInputEvent({type:'keyUp',keyCode:'Enter',modifiers:['shift']});
  await wait(`messageInput.value === '选字\\n'`);
  assert.equal((await disk()).turns.length, 1);
  await type('选字\n' + '长'.repeat(150));
  assert.equal(await enter(), false);
  await wait(running);
  await type('忙时草稿');
  await enter();
  const switchTo = name => js(`Array.from(document.querySelectorAll('#agentList button')).find(b => b.lastElementChild.textContent.trim() === '${name}').click()`);
  await switchTo('助手乙');
  await wait(`${chat}.includes('ONLY_FIRST') && ${ready}`);
  assert.equal(await js('messageInput.value'), '');
  await switchTo('助手丙');
  await wait(`${running} && messageInput.value === '忙时草稿'`);
  await click('stop');
  await wait(ready);
  assert.deepEqual((await disk()).turns.map(t => t.status), ['completed','cancelled']);
  const marker = 'RETRY_ONCE_' + 'x'.repeat(65);
  await type(marker);
  await enter();
  await wait(running);
  const pending = await disk();
  assert.equal(pending.turns.at(-1).status, 'pending');
  await rename(dir, dir + '.held');
  try { await wait(`!document.getElementById('retry').hidden`); }
  finally { await rename(dir + '.held', dir); }
  assert.deepEqual(await disk(), pending);
  await click('retry');
  await wait(ready);
  const saved = await disk();
  assert.equal(saved.revision, pending.revision + 1);
  assert.equal(saved.turns.length, 3);
  const last = saved.turns.at(-1);
  assert.equal(last.runId, pending.turns.at(-1).runId);
  assert.equal(last.assistant, '离线回声 · ' + marker);
  const single = async () => assert.equal((await js(chat)).split(last.assistant).length, 2);
  await single();
  await close();
  win = await openWindow(root);
  await verify();
  await single();
  assert.deepEqual(await disk(), saved);
  const id = require('node:crypto').randomUUID();
  const ipcSend = text => `fold.send(...${JSON.stringify([second.scope, id, saved.revision, text])})`;
  const replay = ipcSend('A03 replay');
  const [ack, duplicate] = await js(`Promise.all([${replay}, ${replay}])`);
  assert.ok(ack.runId);
  assert.deepEqual(duplicate, ack);
  await wait(`fold.snapshot('${second.scope}').then(s => s.turns.at(-1)?.status === 'completed' && s.turns.at(-1)?.requestId === '${id}')`);
  const completed = await disk();
  assert.equal(completed.turns.length, saved.turns.length + 1);
  assert.equal(completed.turns.at(-1).runId, ack.runId);
  await close();
  win = await openWindow(root);
  await wait(ready);
  await js(`foldRegistry.select('${other.id}','${second.id}')`);
  const retried = await js(replay);
  assert.equal(retried.runId, ack.runId);
  assert.equal(retried.status, 'completed');
  assert.equal((await js(ipcSend('changed'))).error, 'CONFLICT');
  assert.deepEqual(await disk(), completed);
  console.log('PASS A03 duplicate IPC, replay after reopen, conflict');
  await verify();
  const scopes = [topic.scope, second.scope];
  const snapshots = () => js(`Promise.all(${JSON.stringify(scopes)}.map(s => fold.snapshot(s)))`);
  const before = await snapshots();
  const texts = ['A04_LEFT_', 'A04_RIGHT_'].map(s => s + 'x'.repeat(90));
  const start = i => `fold.send(...${JSON.stringify([scopes[i], require('node:crypto').randomUUID(), before[i].revision, texts[i]])})`;
  const runs = await js(`Promise.all([${start(0)}, ${start(1)}])`);
  assert.ok(runs.every(r => r.runId && r.status === 'pending'));
  assert.ok((await snapshots()).every(s => s.live));
  await type('A04 draft');
  assert.equal((await js(start(1))).error, 'BUSY');
  assert.equal(await js('messageInput.value'), 'A04 draft');
  const loaded = require('node:events').once(win.webContents, 'did-finish-load');
  win.webContents.reload();
  await loaded;
  await wait(hasTopicAndInput);
  await wait(`Promise.all(${JSON.stringify(scopes)}.map(s => fold.snapshot(s))).then(list => list.every(s => !s.live))`);
  for (const [i, s] of (await snapshots()).entries()) {
    assert.equal(s.turns.length, before[i].turns.length + 1);
    const turn = s.turns.at(-1);
    assert.equal(turn.runId, runs[i].runId);
    assert.equal(turn.status, 'completed');
    assert.equal(turn.assistant, '离线回声 · ' + texts[i]);
  }
  await verify();
  assert.equal((await js(chat)).split('A04_RIGHT_').length - 1, 2);
  assert.ok(!(await js(chat)).includes('A04_LEFT_'));
  console.log('PASS A04 BUSY, draft, reload and parallel scopes');
  await close();
  // Restore the actual pending checkpoint captured before the failed save above.
  await require('node:fs/promises').writeFile(join(dir, 'history.json'), JSON.stringify(pending));
  let recovered;
  for (let i = 0; i < 2; i++) {
    win = await openWindow(root);
    await verify();
    const snapshot = await js(`fold.snapshot('${second.scope}')`);
    assert.equal(snapshot.live, null);
    assert.equal(snapshot.turns.length, pending.turns.length);
    assert.equal(snapshot.turns.at(-1).runId, last.runId);
    assert.equal(snapshot.turns.at(-1).status, 'interrupted');
    assert.ok(!(await js(chat)).includes(last.assistant));
    await close();
    const state = await disk();
    assert.equal(state.revision, pending.revision + 1);
    assert.equal(state.turns.at(-1).status, 'interrupted');
    if (recovered) assert.deepEqual(state, recovered);
    recovered = state;
  }
  console.log('PASS A06 pending checkpoint interrupted once, no resend on two reopens');
  console.log('PASS U03 synthetic IME, newline, draft, stop, failed save, retry and reopen');
}

app.whenReady().then(async () => {
  const root = await mkdtemp(join(tmpdir(), 'threadfold-directory-'));
  try { await exercise(root); }
  finally { await rm(root, { recursive: true, force: true }); }
}).then(() => { clearTimeout(deadline); app.exit(0); }, error => {
  clearTimeout(deadline);
  console.error(error);
  app.exit(1);
});
