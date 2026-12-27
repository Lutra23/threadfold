'use strict';
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { bridge } = require('../runtime/ipc.cjs');

// Chromium may start dictionary downloads before the first window opens.
app.on('session-created', session => {
  session.setSpellCheckerDictionaryDownloadURL(pathToFileURL(join(__dirname, 'dictionaries') + '/').href);
  session.setSpellCheckerEnabled(false);
});

async function openWindow(root) {
  const { previewBridge } = await import('../runtime/preview-ipc.mjs');
  await require('node:fs/promises').mkdir(root, { recursive: true, mode: 0o700 });
  const { openRegistry } = await import('../runtime/registry.mjs');
  const { registryBridge } = await import('../runtime/registry-ipc.mjs');
  const registry = await openRegistry(root);
  const topics = new Map();
  const url = pathToFileURL(join(__dirname, 'vchat/main.html')).href;

  const win = new BrowserWindow({
    title: '对话', frame: false, width: 1100, height: 760, minWidth: 480, minHeight: 480,
    show: false, backgroundColor: '#faf8f1',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true,
      nodeIntegration: false, webviewTag: false, spellcheck: false, partition: 'threadfold-offline',
      additionalArguments: ['--threadfold-directory'],
    },
  });
  win.setMenu(null);
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', event => event.preventDefault());
  wc.session.setPermissionCheckHandler(() => false);
  wc.session.setPermissionRequestHandler((_, __, callback) => callback(false));
  const base = new URL('.', url).href;
  const images = new Set(['svg/acrylic-noise.svg', 'wallpaper/mingyue-abyss-dark.png',
    'wallpaper/mingyue-shallows-light.png'].map(name => new URL('assets/' + name, base).href));
  wc.session.webRequest.onBeforeRequest(({ url: target, resourceType }, reply) => {
    const allowed = resourceType === 'mainFrame' ? target === url :
      resourceType === 'image' ? images.has(target) :
      target.startsWith(base) && ['script', 'stylesheet', 'font'].includes(resourceType);
    reply({ cancel: !allowed });
  });
  function control(event, op) {
    if (win.isDestroyed() || event.sender !== wc || !event.senderFrame ||
        event.senderFrame !== wc.mainFrame || event.senderFrame.url !== url) return;
    if (op === 'minimize') win.minimize();
    if (op === 'maximize') win.isMaximized() ? win.unmaximize() : win.maximize();
    if (op === 'close') win.close();
  }
  ipcMain.on('fold:window', control);
  win.once('closed', () => ipcMain.removeListener('fold:window', control));
  const link = bridge(ipcMain, wc, url, topics);
  const { topicSessions } = await import('../runtime/topic-sessions.mjs');
  const { modelGrants } = await import('./model-grants.mjs');
  const grants = modelGrants();
  const pool = topicSessions(root, registry, topics, link.notify, undefined, grants.executeForTopic);
  const { modelAccess } = await import('./model-access.mjs');
  const { openProfileStore } = await import('../runtime/profile-store.mjs');
  const settingsDir = join(root, 'model-settings');
  await require('node:fs/promises').mkdir(settingsDir, { recursive: true, mode: 0o700 });
  const store = await openProfileStore(settingsDir);
  const access = modelAccess({ win, dialog, store, topics, grants });
  require('./model-window.cjs').installModelWindow({ win, url, topics, grants, store, access });
  let draining = false;
  win.on('closed', link.dispose);
  win.on('closed', previewBridge(ipcMain, win, url, dialog));
  win.on('closed', registryBridge(ipcMain, wc, url, pool.directory));
  win.on('close', async event => {
    event.preventDefault();
    if (draining) return;
    draining = true;
    const saved = await pool.close();
    if (!saved.every(Boolean)) {
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning', message: '尚有未保存的结果。', detail: '可以返回对应话题重试保存，保存成功后可继续聊天。直接退出将丢弃未保存结果。',
        buttons: ['返回重试', '放弃并退出'], defaultId: 0, cancelId: 0,
      });
      if (!response) { pool.resume(); draining = false; return; }
    }
    win.destroy();
  });
  await win.loadURL(url);
  win.show();
  return win;
}

module.exports = { openWindow, start };
function start() {
  if (!app.requestSingleInstanceLock()) app.quit();
  else {
    app.on('window-all-closed', () => app.quit());
    app.whenReady().then(() => openWindow(app.getPath('userData'))).catch(() => {
      dialog.showErrorBox('启动失败', '无法打开窗口或本地历史。请检查目录权限与 history.json，不会自动重置。');
      app.exit(1);
    });
  }
}
