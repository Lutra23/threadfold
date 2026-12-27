'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');

// Used only by --check. Replace the OS dialog, not the preview or IPC implementation.
async function fixture(root) {
  const { respond } = await import('../runtime/agent.mjs');
  const { offlineProvider } = await import('../runtime/provider.mjs');
  const dir = fs.mkdtempSync(join(root, 'private-preview-'));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const names = ['private-A.png', 'private-B.png', 'private-A.md', 'private-B.md'];
  const content = [png, png, Buffer.from('private-A <script>'), Buffer.from('private-B')];
  names.forEach((name, i) => fs.writeFileSync(join(dir, name), content[i], { flag: 'wx' }));
  const requests = [];
  let index = 0;
  // The second agent's first topic is created in previewDirectory, under this temporary root only.
  function historyPath() {
    const dir = join(root, 'registry');
    const index = JSON.parse(fs.readFileSync(join(dir, 'index.json'), 'utf8'));
    const item = index.topics.find(t => t.agentId === index.agents[1].id);
    assert.match(item.id, /^[0-9a-f-]{36}$/);
    return join(dir, item.id, 'history.json');
  }
  let blocked;
  function execute(input) {
    if (input.history.turns.at(-1).user === '回读原文') {
      const path = historyPath();
      assert.equal(JSON.parse(fs.readFileSync(path, 'utf8')).turns.at(-1).runId, input.runId);
      fs.renameSync(path, path + '.hold');
      blocked = path;
    }
    return respond(input, prompt => {
      const { model, stream } = offlineProvider(prompt);
      return { model, stream(m, context, options) {
        requests.push(structuredClone(context));
        return stream(m, context, options);
      } };
    });
  }
  function verify(expected) {
    const last = requests.at(-1);
    assert(last && !JSON.stringify(requests).includes('private-'), 'preview leaked to model');
    const users = last.messages.filter(m => m.role === 'user');
    assert.equal(users.length, 1);
    const body = users[0].content;
    if (typeof body === 'string') assert.equal(body, expected);
    else {
      assert.equal(body.length, 1);
      assert.equal(body[0].type, 'text');
      assert.equal(body[0].text, expected);
    }
    assert.deepEqual(fs.readdirSync(dir).sort(), [...names].sort());
    names.forEach((name, i) => assert.deepEqual(fs.readFileSync(join(dir, name)), content[i]));
  }
  function restore() {
    assert(blocked && !fs.existsSync(blocked));
    fs.renameSync(blocked + '.hold', blocked);
    blocked = undefined;
  }
  function verifyHistory(expected, reopened) {
    const { turns } = JSON.parse(fs.readFileSync(historyPath(), 'utf8'));
    assert.deepEqual(turns.map(t => t.user), [expected, '回读原文']);
    assert(turns.every(t => t.status === 'completed'));
    if (reopened) return assert.equal(requests.length, 0);
    const { messages, tools } = requests.at(-1);
    assert(!tools?.length && !JSON.stringify(requests).includes('private-'));
    const read = m => typeof m.content === 'string' ? m.content : m.content.map(p => p.text).join('');
    assert.deepEqual(messages.filter(m => m.role === 'user').map(read), [expected, '回读原文']);
    assert.deepEqual(messages.filter(m => m.role === 'assistant').map(read), [turns[0].assistant]);
    assert.equal(requests.filter(r => r.messages.some(m => m.role === 'user' && read(m) === '回读原文')).length, 1);
  }
  return { execute, verify, restore, verifyHistory, pick: kind => kind === 'workspace' ? dir : join(dir, names[index++ % 2]) };
}

async function exercise({ click, wait, js }) {
  await click('#pickImage');
  await wait(() => document.querySelectorAll('#attachmentPreviewArea canvas').length === 1);
  await click('#pickImage');
  await wait(() => document.querySelectorAll('#attachmentPreviewArea canvas').length === 2);
  await click('#attachmentPreviewArea figure:first-child button', 1);
  assert.equal(await js(() => document.querySelector('figcaption').textContent), 'private-B.png');
  await click('#attachmentPreviewArea figure:first-child button', 2);
  assert.equal(await js(() => document.querySelectorAll('figcaption').length), 1);
  await click('#workspacePickerBtn');
  await wait(() => document.querySelectorAll('#workspaceFiles button').length === 2);
  await click('#workspaceFiles button');
  await wait(() => document.querySelectorAll('.side-pane-tabs button').length === 1);
  const first = await js(() => document.getElementById('workspaceText').textContent);
  await click('#workspaceFiles button', 1);
  await wait(() => document.querySelectorAll('.side-pane-tabs button').length === 2);
  assert(await js(() => !document.querySelector('#workspaceText script')));
  await click('#closeFile');
  assert.equal(await js(() => document.getElementById('workspaceText').textContent), first);
  await click('#workspacePickerBtn');
  await wait(() => !document.querySelector('#workspacePickerBtn').disabled && !document.querySelector('.side-pane-tabs button'));
  await click('#workspaceFiles button');
  await wait(() => document.querySelector('#workspaceText').textContent.startsWith('private-'));
}
module.exports = { fixture, exercise };
