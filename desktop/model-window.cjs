'use strict';
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');

exports.installModelWindow = function ({ win, url, topics, grants, store, access }) {
  const { BrowserWindow, ipcMain } = require('electron');
  const page = pathToFileURL(join(__dirname, 'model.html')).href;
  const script = new URL('model-form.js', page).href;
  let active, picking;
  function trusted(event, owner, target) {
    return owner && !owner.isDestroyed() && event.sender === owner.webContents &&
      event.senderFrame && event.senderFrame === event.sender.mainFrame && event.senderFrame.url === target;
  }
  function reset() {
    picking?.controller.abort();
    access.clear();
    active?.child.destroy();
  }
  ipcMain.handle('fold:model', async (event, op, scope) => {
    if (!trusted(event, win, url) || typeof scope !== 'string' || !topics.has(scope)) return { error: 'FORBIDDEN' };
    const kind = op === 'allowMemory' || op === 'denyMemory' ? 'memory' : 'tools';
    let error;
    if (op === 'revoke') access.revoke(scope);
    else if (op === 'allowTool' || op === 'allowMemory') {
      if (picking || active) return { error: 'BUSY' };
      const controller = new AbortController();
      picking = { scope, controller, kind };
      try {
        const { approveNote } = await import('./note-tool.mjs');
        if (trusted(event, win, url)) await approveNote(win, require('electron').dialog, scope, grants, controller.signal, kind);
      } catch { error = kind === 'memory' ? 'MEMORY_FAILED' : 'NOTE_FAILED'; }
      finally { picking = undefined; }
    } else if (op === 'denyTool' || op === 'denyMemory') {
      if (picking?.scope === scope && picking.kind === kind) picking.controller.abort();
      if (grants.enabled(scope)) grants.setSource(scope, grants.identity(scope), kind, null);
    } else if (op === 'open') {
      if (active || picking) return { error: 'BUSY' };
      if (grants.enabled(scope) || topics.get(scope).snapshot().turns.length) return { error: 'NEW_TOPIC_REQUIRED' };
      try {
        const child = new BrowserWindow({ parent: win, modal: true, show: false, width: 520, height: 620,
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false,
            partition: 'threadfold-settings', preload: join(__dirname, 'model-preload.cjs') } });
        const ticket = active = { child, scope };
        const wc = child.webContents;
        child.setMenu(null);
        child.once('closed', () => {
          if (active !== ticket) return;
          active = undefined;
          if (!ticket.done) access.revoke(scope);
        });
        wc.setWindowOpenHandler(() => ({ action: 'deny' }));
        wc.on('will-navigate', e => e.preventDefault());
        wc.once('render-process-gone', () => child.destroy());
        wc.session.setPermissionCheckHandler(() => false);
        wc.session.setPermissionRequestHandler((_, __, cb) => cb(false));
        wc.session.webRequest.onBeforeRequest(({ url, resourceType }, cb) => cb({ cancel:
          !(resourceType === 'mainFrame' && url === page || resourceType === 'script' && url === script) }));
        const closed = new Promise(resolve => child.once('closed', resolve));
        await child.loadURL(page);
        if (!child.isDestroyed()) child.show();
        await closed;
      } catch {
        if (active?.scope === scope) active.child.destroy();
        return { error: 'UNAVAILABLE' };
      }
    } else if (op !== 'status') return { error: 'INVALID' };
    return { enabled: grants.enabled(scope), tools: grants.hasSource(scope, 'tools'), memory: grants.memoryStatus(scope), usage: grants.usage(scope), error };
  });
  ipcMain.handle('fold:model-settings', async (event, op, config, key) => {
    const ticket = active;
    if (!trusted(event, ticket?.child, page)) return { error: 'FORBIDDEN' };
    if (op === 'load') {
      try { return { config: (await store.load())?.config, scope: ticket.scope }; }
      catch { return { error: 'UNAVAILABLE' }; }
    }
    if (op !== 'approve' || typeof key !== 'string' || key.length > 8192) return { error: 'INVALID' };
    const result = await access.approve(ticket.scope, config, key);
    if (result.enabled && active === ticket) {
      ticket.done = true;
      ticket.child.destroy();
    }
    return result;
  });
  win.webContents.on('did-start-loading', reset);
  win.webContents.on('render-process-gone', reset);
  win.once('closed', () => {
    reset();
    ipcMain.removeHandler('fold:model');
    ipcMain.removeHandler('fold:model-settings');
  });
};
