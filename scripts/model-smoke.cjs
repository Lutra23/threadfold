'use strict';
if (!process.versions.electron) return require('./run-smoke.cjs')(__filename);
const { app, dialog } = require('electron');
const { once } = require('node:events');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const assert = require('node:assert/strict');
const { openWindow } = require('../desktop/main.cjs');
app.on('window-all-closed', () => {});
const noteText = 'SYNTHETIC_NOTE_CONTENT_OK';
const requests = [];
let serverError = null;
const frame = (delta, finish_reason = null) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
const server = require('node:http').createServer(async (req, res) => {
  try {
    let body = '';
    for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body);
    requests.push([req.headers.authorization, payload]);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (requests.length === 1) {
      res.end(
        frame({ tool_calls: [{ index: 0, id: 'call_read_note_1', type: 'function', function: { name: 'read_note', arguments: '{}' } }] }) +
        frame({}, 'tool_calls') + 'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":3}}\n\n' +
        'data: [DONE]\n\n'
      );
      return;
    }
    assert.equal(requests.length, 2, 'unexpected extra request');
    const toolMsg = payload.messages.find(m => m.role === 'tool');
    assert.ok(toolMsg, 'missing tool message');
    assert.equal(toolMsg.tool_call_id, 'call_read_note_1');
    const content = typeof toolMsg.content === 'string' ? toolMsg.content : JSON.stringify(toolMsg.content);
    assert.ok(content.includes(noteText), 'tool message missing note content');
    res.end(frame({ content: 'REMOTE_OK' }, 'stop') + 'data: {"choices":[],"usage":{"prompt_tokens":21,"completion_tokens":5}}\n\n' + 'data: [DONE]\n\n');
  } catch (err) {
    serverError = err;
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
async function wait(check, label) {
  for (let i = 0; i < 150; i++) { if (await check()) return; await delay(50); }
  throw Error(label);
}
async function run(root) {
  const noteDir = await mkdtemp(path.join(os.tmpdir(), 'fold-note-'));
  const notePath = path.join(noteDir, 'note.txt');
  await writeFile(notePath, noteText, 'utf8');
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    let win = await openWindow(root);
    const js = code => win.webContents.executeJavaScript(code);
    const close = async () => { const done = once(win, 'closed'); win.close(); await done; };
    const state = text => wait(() => js(`!modelAccess.hidden && !modelAccess.disabled && modelAccess.textContent.startsWith('${text}')`), text);
    const toolState = text => wait(() => js(`!toolAccess.hidden && !toolAccess.disabled && toolAccess.textContent.includes('${text}')`), `tool:${text}`);
    assert.equal(await js('typeof window.modelSettings'), 'undefined');
    for (const id of ['createAgent', 'createTopic']) {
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
    dialog.showMessageBox = async () => ({ response: confirmations++ });
    const submit = () => form(`{const f=document.forms[0]; f.elements.baseUrl.value='http://127.0.0.1:${server.address().port}/v1'; f.elements.modelId.value='fixture-chat'; f.elements.key.value='test-only'; f.requestSubmit()}`);
    await submit();
    await wait(() => form(`document.body.innerText.includes('已取消') && !document.forms[0].elements.key.value`), 'cancel');
    assert.equal(requests.length, 0);
    await submit();
    await state('联网');
    let openCalls = 0;
    dialog.showOpenDialog = async () => { openCalls++; return { canceled: false, filePaths: [notePath] }; };
    let toolConfirmations = 0;
    dialog.showMessageBox = async () => { toolConfirmations++; return { response: 1 }; };
    await toolState('授权');
    await js('toolAccess.click()');
    await toolState('撤销');
    assert.equal(openCalls, 1);
    assert.equal(toolConfirmations, 1);
    await writeFile(notePath, 'PRIVATE_MISS\nhello MATCH_OK', 'utf8');
    await js('memoryAccess.click()');
    await wait(() => js("memoryAccess.dataset.on === 'true'"), 'memory grant');
    await writeFile(notePath, 'CHANGED_AFTER_APPROVAL', 'utf8');
    await js(`messageInput.value='hello'; messageInput.dispatchEvent(new Event('input',{bubbles:true})); sendMessageBtn.click()`);
    await wait(() => {
      if (serverError) throw serverError;
      return js(`chatMessages.innerText.includes('REMOTE_OK') && !modelAccess.disabled`);
    }, 'reply');
    await wait(() => js("memoryAccess.title.includes('最近匹配行：2')"), 'memory lines');
    assert.equal(await js('modelAccess.title'), '最近一轮 · 请求 2 次 · 文件读取 1 次 · Token 输入 33 / 输出 8');
    await js('memoryAccess.click()');
    await wait(() => js("memoryAccess.dataset.on === 'false' && !memoryAccess.title.includes('note.txt')"), 'memory revoke');
    await toolState('撤销');
    await js('toolAccess.click()');
    await toolState('授权');
    await js('modelAccess.click()');
    await state('离线');
    assert.equal(await js("!modelAccess.title && toolAccess.hidden && memoryAccess.hidden"), true);
    await close();
    win = await openWindow(root);
    await state('离线');
    await close();
    assert.equal(serverError, null);
    assert.equal(requests.length, 2);
    assert.equal(requests[0][0], 'Bearer test-only');
    const sent = requests[0][1].messages.at(-1).content;
    assert.match(sent, /^hello[\s\S]*MATCH_OK/);
    assert.doesNotMatch(JSON.stringify(requests), /PRIVATE_MISS|CHANGED_AFTER_APPROVAL/);
    assert.ok(requests[0][1].tools?.some(t => t.function?.name === 'read_note'));
    assert.equal(requests[1][0], 'Bearer test-only');
    console.log('PASS settings cancel, approve, tool grant, read_note, revoke, reopen');
  } finally {
    await rm(noteDir, { recursive: true, force: true });
  }
}
setTimeout(() => app.exit(1), 40000).unref();
app.whenReady().then(async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fold-model-'));
  try { await run(root); } finally {
    server.close(); server.closeAllConnections();
    await rm(root, { recursive: true, force: true });
  }
}).then(() => app.exit(0), err => { console.error(err); app.exit(1); });
