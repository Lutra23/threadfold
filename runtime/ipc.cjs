'use strict';

const fields = new Map([
  ['snapshot', ['revision']], ['send', ['requestId', 'revision', 'user']],
  ['stop', ['runId']], ['retry', ['runId']],
]);

function bridge(ipc, contents, url, topics, preview) {
  const dirty = new Set();
  let disposed = false;
  const registry = typeof topics.command === 'function';
  function trusted(event) {
    if (disposed || contents.isDestroyed() || event.sender !== contents) return false;
    const frame = event.senderFrame;
    return !!frame && frame === contents.mainFrame && frame.url === url && contents.getURL() === url;
  }
  if (preview) ipc.handle('fold:preview', async (event, input) => {
    if (!trusted(event)) return { error: 'FORBIDDEN' };
    const result = await preview.command(input);
    return trusted(event) ? result : { error: 'FORBIDDEN' };
  });
  if (registry) ipc.handle('fold:directory', (event, input) => {
    if (!trusted(event)) return { error: 'FORBIDDEN' };
    return topics.command(input);
  });
  function notify(scope, event) {
    if (disposed || dirty.has(scope) || contents.isDestroyed() || contents.getURL() !== url) return;
    dirty.add(scope);
    contents.send('fold:changed', { scope, ...event });
  }
  ipc.handle('fold:command', async (event, input) => {
    if (!trusted(event)) return { error: 'FORBIDDEN' };
    const keys = fields.get(input?.op);
    if (!keys || input.v !== 1 || typeof input.scope !== 'string' || Object.keys(input).length !== keys.length + 3 ||
        !['op', 'scope', 'v', ...keys].every(k => Object.hasOwn(input, k))) return { error: 'INVALID' };
    const { scope, revision, runId } = input;
    let session;
    try { session = await topics.get(scope); }
    catch { return { error: 'STORAGE' }; }
    if (!trusted(event)) return { error: 'FORBIDDEN' };
    if (!session) return { error: 'INVALID' };
    switch (input.op) {
      case 'snapshot': {
        if (!Number.isSafeInteger(revision) || revision < -1) return { error: 'INVALID' };
        dirty.delete(scope);
        return session.snapshot(revision);
      }
      case 'send': return session.send(input);
      case 'stop': case 'retry':
        return typeof runId === 'string' && runId.length === 36 && await session[input.op](runId);
    }
  });
  function dispose() {
    if (disposed) return;
    disposed = true;
    dirty.clear();
    ipc.removeHandler('fold:command');
    if (registry) ipc.removeHandler('fold:directory');
    if (preview) {
      preview.close();
      ipc.removeHandler('fold:preview');
    }
  }
  return { notify, dispose };
}
module.exports = { bridge };
