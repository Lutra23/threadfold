'use strict';
if (!process.versions.electron) return require('./run-smoke.cjs')(__filename);
const { app, dialog } = require('electron');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { setTimeout: delay } = require('node:timers/promises');
const assert = require('node:assert/strict');
const { openWindow } = require('../desktop/main.cjs');
app.on('window-all-closed', () => {});
const requests = [];
const server = require('node:http').createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const {messages, tools} = JSON.parse(body);
  const last = messages.at(-1);
  requests.push([req.headers.authorization, last.content, last.role, last.tool_call_id, (tools || []).map(t => t.function.name)]);
  res.writeHead(200, {'Content-Type':'text/event-stream'});
  if (last.content === 'hello') {
    const delta = {role:'assistant', tool_calls:[{index:0,id:'call_note',type:'function',function:{name:'read_note',arguments:'{}'}}]};
    return res.end(`data: ${JSON.stringify({choices:[{index:0,delta,finish_reason:'tool_calls'}]})}\n\ndata: [DONE]\n\n`);
  }
  res.end('data: {"choices":[{"index":0,"delta":{"content":"REMOTE_OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
});
async function wait(check, label) {
  for (let i = 0; i < 150; i++) { if (await check()) return; await delay(50); }
  throw Error(label);
}
async function run(root) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let win = await openWindow(root);
  const js = code => win.webContents.executeJavaScript(code);
  const close = async () => { const done = once(win, 'closed'); win.close(); await done; };
  const state = text => wait(() => js(`!modelAccess.hidden && !modelAccess.disabled && modelAccess.textContent.startsWith('${text}')`), text);
  assert.equal(await js('typeof window.modelSettings'), 'undefined');
  for (const id of ['createAgent','createTopic']) {
    await wait(() => js(`!${id}.disabled`), id);
    await js(`${id}.click()`);
    await wait(() => js(`!!document.querySelector('dialog[open]')`), 'dialog');
    await js(`{const el=document.querySelector('dialog[open] input'); el.value='fixture'; el.dispatchEvent(new Event('input',{bubbles:true})); saveEntry.click()}`);
    await wait(() => js(`!document.querySelector('dialog[open]')`), 'saved');
  }
  await state('离线');
  await js('modelAccess.click()');
  await wait(() => win.getChildWindows()[0]?.isVisible(), 'settings');
  const child = win.getChildWindows()[0];
  const form = code => child.webContents.executeJavaScript(code);
  await wait(() => form(`!document.querySelector('button').disabled`), 'load');
  let confirmations = 0;
  dialog.showMessageBox = async () => ({response: confirmations++});
  const submit = () => form(`{const f=document.forms[0]; f.elements.baseUrl.value='http://127.0.0.1:${server.address().port}/v1'; f.elements.modelId.value='fixture-chat'; f.elements.key.value='test-only'; f.requestSubmit()}`);
  await submit();
  await wait(() => form(`document.body.innerText.includes('已取消') && !document.forms[0].elements.key.value`), 'cancel');
  assert.equal(requests.length, 0);
  await submit();
  await state('联网');
  const path = require('node:path').join(root, 'fixture.md');
  const write = text => require('node:fs/promises').writeFile(path,text);
  await write('SNAPSHOT_ONLY');
  dialog.showOpenDialog = async () => ({canceled:false,filePaths:[path]});
  dialog.showMessageBox = async () => ({response:1});
  await js('toolAccess.click()');
  await wait(() => js(`toolAccess.dataset.on === 'true'`), 'tool approval');
  await write('CHANGED');
  await js(`messageInput.value='hello'; messageInput.dispatchEvent(new Event('input',{bubbles:true})); sendMessageBtn.click()`);
  await wait(() => js(`chatMessages.innerText.includes('REMOTE_OK') && !modelAccess.disabled`), 'reply');
  await js('modelAccess.click()');
  await state('离线');
  await close();
  win = await openWindow(root);
  await state('离线');
  await close();
  assert.deepEqual(requests, [['Bearer test-only','hello','user',undefined,['read_note']],['Bearer test-only','SNAPSHOT_ONLY','tool','call_note',['read_note']]]);
  console.log('PASS settings cancel, approve, POST, revoke, reopen');
}
setTimeout(() => app.exit(1), 40000).unref();
app.whenReady().then(async () => {
  const root = await mkdtemp(require('node:path').join(require('node:os').tmpdir(), 'fold-model-'));
  try { await run(root); } finally {
    server.close(); server.closeAllConnections();
    await rm(root, {recursive:true, force:true});
  }
}).then(() => app.exit(0), err => { console.error(err); app.exit(1); });
