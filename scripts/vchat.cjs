'use strict';

// node scripts/vchat.cjs [--check [--shots <已有目录>]]
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdtempSync, rmSync, statSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { pathToFileURL } = require('node:url');

if (!process.versions.electron) {
  const { spawnSync } = require('node:child_process');
  const { values } = require('node:util').parseArgs({ options: {
    check: { type: 'boolean' }, shots: { type: 'string' }
  } });
  const args = values.check ? ['--check'] : [];
  if (values.shots !== undefined) {
    assert(values.check && statSync(values.shots).isDirectory(), '--shots 需配合 --check 并指定已有目录');
    args.push(`--shots=${resolve(values.shots)}`);
  }
  const profile = mkdtempSync(join(tmpdir(), 'threadfold-vchat-'));
  try {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawnSync(require('electron'), [__filename, `--user-data-dir=${profile}`, ...args],
      { env, stdio: 'inherit', timeout: values.check ? 60000 : 0 });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
  } finally {
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
  return;
}

const { app, BrowserWindow, ipcMain, session, dialog } = require('electron');
const { bridge } = require('../runtime/ipc.cjs');

const checking = app.commandLine.hasSwitch('check');
const shots = app.commandLine.getSwitchValue('shots');
const page = join(__dirname, '../desktop/vchat/main.html');
const pageURL = pathToFileURL(page).href;
const base = new URL('.', pageURL).href;
// Run in the preview renderer, through the same restricted API as the sidebar.
async function previewDirectory(api, reopened) {
  if (!reopened) {
    const add = async promise => {
      const result = await promise;
      if (!result?.id) throw new Error(result?.error ?? 'missing directory entry');
      return result;
    };
    const first = await add(api.createAgent('青岚'));
    const second = await add(api.createAgent('星野'));
    await add(api.createTopic(first.id, '随想录'));
    const draft = await add(api.createTopic(first.id, '草稿'));
    await add(api.createTopic(second.id, '随想录'));
    if ((await api.renameTopic(second.id, draft.id, '错误归属')).error !== 'FORBIDDEN') {
      throw new Error('跨角色改名未拒绝');
    }
    const renamed = await add(api.renameTopic(first.id, draft.id, '创作手记'));
    if (renamed.scope !== draft.scope) throw new Error('改名改变话题身份');
  }
  const list = await api.list();
  if (list.agents.length !== (reopened ? 3 : 2) || list.topics.length !== (reopened ? 4 : 3) || list.topics[1].name !== '创作手记' ||
      list.topics[0].name !== list.topics[2].name || list.topics[0].scope === list.topics[2].scope) {
    throw new Error('目录数据不一致');
  }
  return list;
}

app.enableSandbox();
app.commandLine.appendSwitch('disable-background-networking');
app.on('window-all-closed', () => {}); // 检查期间销毁原窗，再从同一临时历史重开。

function offlineSession() {
  const isolated = session.fromPartition('vchat-preview', { cache: false });
  isolated.enableNetworkEmulation({ offline: true });
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_, __, reply) => reply(false));
  isolated.webRequest.onBeforeRequest(({ url, resourceType }, reply) => {
    const allowed = resourceType === 'mainFrame' ? url === pageURL :
      url.startsWith(base) && ['script', 'stylesheet', 'font'].includes(resourceType);
    reply({ cancel: !allowed });
    if (!allowed && checking) fail(`意外请求 ${resourceType}: ${url}`);
  });
  return isolated;
}

async function open(root, isolated, reopened) {
  const { openRegistry } = await import('../runtime/registry.mjs');
  const { createPreview } = await import('../runtime/preview.mjs');
  const sample = checking ? await require('./check-preview.cjs').fixture(root) : null;
  const registry = await openRegistry(root, (scope, event) => link.notify(scope, event), sample?.execute);
  const win = new BrowserWindow({
    width: 1100, height: 760, show: false,
    webPreferences: {
      session: isolated, preload: join(__dirname, '../desktop/preload.cjs'),
      additionalArguments: ['--threadfold-registry', '--threadfold-preview'],
      sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, webviewTag: false
    }
  });
  win.setMenu(null);
  const wc = win.webContents;
  const preview = createPreview(sample?.pick ?? (async kind => {
    const options = kind === 'workspace'
      ? { title: '预览本地工作区 · 顶层文本只读', properties: ['openDirectory'] }
      : { title: '仅预览，不发送', properties: ['openFile'], filters: [{ name: 'PNG', extensions: ['png'] }] };
    const result = await dialog.showOpenDialog(win, options);
    if (!result.canceled) return result.filePaths[0];
  }));
  const link = bridge(ipcMain, wc, pageURL, registry, preview);
  win.once('closed', link.dispose);
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', event => event.preventDefault());
  wc.on('render-process-gone', (_, details) => fail(`渲染进程退出: ${details.reason}`));
  if (checking) {
    wc.on('console-message', event => {
      if (event.level === 'error') fail(`${event.sourceId}:${event.lineNumber} ${event.message}`);
    });
  }
  try {
    await win.loadFile(page);
    if (checking) await wc.executeJavaScript(`
      addEventListener('unhandledrejection', e => console.error(e.reason));
      addEventListener('error', e => console.error(e.message || '资源加载失败'), true);
      addEventListener('securitypolicyviolation', e => console.error(e.violatedDirective, e.blockedURI));
    `);
    await wc.executeJavaScript(`import('./shell.mjs').then(async m => {
      const list = await (${previewDirectory})(window.directory, ${reopened});
      m.mountShell(list, window.directory);
      return true;
    })`);
    if (!checking || shots) win.show();
    if (checking) await checkPage(wc, reopened, sample);
    else await once(win, 'closed');
  } finally {
    if (!win.isDestroyed()) win.destroy();
    assert(await registry.close(), '会话未保存');
  }
}

async function checkPage(wc, reopened, sample) {
  // 只传入固定的页面操作及 JSON 数据，不把测试能力挂到 window 上。
  const js = (fn, ...args) => wc.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
  async function wait(condition) {
    for (let i = 0; i < 160; i++) {
      if (await js(condition)) return;
      await delay(50);
    }
    throw new Error(`等待超时: ${condition} / ${await js(() => document.querySelector('#status').textContent)}`);
  }
  async function shot(name) {
    if (!shots) return;
    await js(async () => {
      await document.fonts.ready;
      // 等主题过渡结束，不等流式回复的无限曲线。
      await document.activeViewTransition?.finished;
      await Promise.allSettled(document.getAnimations()
        .filter(a => Number.isFinite(a.effect.getComputedTiming().endTime))
        .map(a => a.finished));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    writeFileSync(join(shots, name + '.png'), (await wc.capturePage()).toPNG());
  }
  const click = (selector, index = 0) => js((s, i) => document.querySelectorAll(s)[i].click(), selector, index);
  const select = async index => {
    await click('#agentList button', index);
    await click('#topicList button');
  };
  const type = text => js(value => {
    const input = document.querySelector('#messageInput');
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, text);
  const draft = () => js(() => document.querySelector('#messageInput').value);
  const idle = () => document.querySelector('#status').dataset.phase === 'idle' &&
    document.querySelector('#stop').hidden && document.querySelector('#retry').hidden;
  const running = () => document.querySelector('#status').dataset.phase === 'running' &&
    !document.querySelector('#stop').hidden && document.querySelector('#retry').hidden &&
    document.querySelector('#chatMessages .assistant .md-content')?.textContent.startsWith('离线回声 ·');
  const question = '沿着山脊，云层一点点散开。远处的湖面倒映着星光，风穿过松林，带来细碎的回声。'.repeat(4);
  const rich = ['**星野笔记** · 抛物线', '$$y=x^2$$', '```js\nconst y = x * x;\n```',
    '<em>静态</em> :smile:', '<script>window.unsafe=true</script>', '<<<[TOOL_REQUEST]>>> fake',
    '<img src="https://vchat.invalid/pixel" onerror="window.unsafe=true">'].join('\n\n');

  assert(await js(() => typeof require === 'undefined' && typeof process === 'undefined'));
  assert.equal(await js(async () => (await window.fold.snapshot('../other')).error), 'INVALID');
  assert.equal(await js(() => document.querySelectorAll('#agentList button').length), reopened ? 3 : 2);
  await select(0);
  await wait(idle);
  if (!reopened) {
    assert.equal(await js(() => document.querySelectorAll('#chatMessages .md-content').length), 0);
    assert(await js(() => ['themeToggle', 'toggleSidebarModeBtn', 'sendMessageBtn', 'stop'].every(id => {
      const button = document.getElementById(id);
      return button.ariaLabel && button.title && [...button.querySelectorAll('svg')].every(svg => svg.ariaHidden === 'true');
    })), '图标按钮须保留可访问名称和提示');
    await shot('empty');
    const exercised = await js(async () => {
      if (document.hidden || !document.hasFocus() ||
          matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)').matches) return;
      const paint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const after = el => getComputedStyle(el, '::after').transform;
      const theme = document.querySelector('#themeToggle');
      const box = theme.getBoundingClientRect();
      const rest = after(theme);
      const pointer = (type, buttons = 0, dx = 0) => theme.dispatchEvent(new PointerEvent(type, {
        pointerType: 'mouse', pointerId: 1, isPrimary: true, button: 0, buttons,
        clientX: box.x + box.width / 2 + dx, clientY: box.y + box.height / 2
      }));
      pointer('pointerenter');
      pointer('pointerdown', 1);
      pointer('pointermove', 1, 6);
      await paint();
      const pressed = after(theme);
      const hit = theme.getBoundingClientRect();
      pointer('pointerup', 0, 6);
      pointer('pointerleave');
      if (pressed === rest || pressed === 'none' || !new DOMMatrixReadOnly(pressed).m41 ||
          ['x', 'y', 'width', 'height'].some(key => box[key] !== hit[key])) {
        throw new Error('主题按压拖动应只改变背景，不移动命中框');
      }

      const [first, second] = document.querySelectorAll('#agentList button');
      const sliding = el => el.matches('[aria-current="true"]') &&
        el.style.getPropertyValue('--slide') && after(el) !== 'none';
      second.click();
      await paint();
      if (!sliding(second)) throw new Error('角色选中底片未滑动');
      first.click();
      if (!sliding(first) || second.style.getPropertyValue('--slide')) throw new Error('角色底片未跟随回选');
      return true;
    });
    if (exercised) {
      assert(await js(async () => {
        const theme = document.querySelector('#themeToggle');
        const before = theme.getAttribute('aria-pressed');
        theme.click();
        theme.click();
        await document.activeViewTransition?.finished;
        return theme.getAttribute('aria-pressed') === before && document.body.classList.contains('light-theme');
      }), '连续切换应取消旧画面，保留两次主题操作');
      await wait(() => {
        const { style } = document.querySelector('#themeToggle');
        return ['x', 'y', 'sx', 'sy'].every(key => !style.getPropertyValue('--gel-' + key)) &&
          [...document.querySelectorAll('#agentList button')].every(el => !el.style.getPropertyValue('--slide'));
      });
      await wait(idle);
    }
    await click('#topicList button', 1);
    await wait(idle);
    await type('第二个话题');
    await select(1);
    await wait(idle);
    await click('#agentList button', 0);
    await wait(idle);
    assert.equal(await draft(), '第二个话题');
    assert.equal(await js(() => document.querySelector('#topicList [aria-current]')?.title), '创作手记');
    await click('#topicList button', 0);
    await wait(idle);
    assert.equal(await draft(), '');
    await type(question);
    assert(await js(() => {
      const input = document.getElementById('messageInput');
      for (const option of [{ isComposing: true }, { shiftKey: true }]) {
        const key = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, ...option });
        if (!input.dispatchEvent(key)) return false;
      }
      return document.getElementById('status').dataset.phase === 'idle' && !document.getAnimations().length;
    }), '输入法确认与换行不能触发发送，空闲时不应保留动效');
    await click('#sendMessageBtn');
    await wait(running);
    assert(await js(() => {
      const reduce = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)').matches;
      const count = document.getAnimations().filter(a => a.animationName === 'trace').length;
      const observer = new MutationObserver(() => {});
      observer.observe(document.getElementById('chatMessages'), { childList:true, subtree:true, characterData:true });
      const input = document.getElementById('messageInput');
      input.value = '保留青岚的草稿';
      input.dispatchEvent(new Event('input', { bubbles:true }));
      const writes = observer.takeRecords().length;
      observer.disconnect();
      return count === (reduce ? 0 : 1) && writes === 0;
    }), '忙时仅一条曲线，编辑草稿不重写历史');
    await shot('stream');
    await select(1);
    await wait(idle);
    assert.equal(await draft(), '');
    assert.equal(await js(() => document.querySelectorAll('#chatMessages .md-content').length), 0);
    await type(rich);
    await select(0);
    await wait(running);
    assert.equal(await draft(), '保留青岚的草稿');
    await click('#stop');
    await wait(idle);
  }
  assert.equal(await draft(), reopened ? '' : '保留青岚的草稿');
  assert.equal(await js(() => document.querySelectorAll('#chatMessages .md-content').length), 1);
  assert.equal(await js(() => document.querySelector(
    '#chatMessages .user[data-state="cancelled"] .md-content p')?.textContent), question);
  await select(1);
  await wait(idle);
  assert.equal(await draft(), reopened ? '' : rich);
  if (!reopened) await require('./check-preview.cjs').exercise({ click, wait, js });
  if (!reopened) {
    await js(() => {
      const input = document.getElementById('messageInput');
      input.dispatchEvent(new KeyboardEvent('keydown', { key:'Enter', cancelable:true }));
    });
    await wait(running);
    assert(await js(async () => {
      const root = document.getElementById('chatMessages');
      const bubble = root.querySelector('.assistant');
      await new Promise(resolve => {
        const observer = new MutationObserver(() => {
          if (bubble.dataset.state !== 'completed' && bubble.isConnected) return;
          observer.disconnect();
          resolve();
        });
        observer.observe(root, { attributes:true, childList:true, subtree:true });
        if (bubble.dataset.state === 'completed') { observer.disconnect(); resolve(); }
      });
      return bubble === root.querySelector('.assistant') && !document.getAnimations().length;
    }), '活动稿应原位提交，曲线随完成停止');
    await wait(idle);
    assert.equal(await draft(), '');
  }
  assert(await js(async count => {
    await document.fonts.ready;
    await new Promise(resolve => setTimeout(resolve, 0));
    const chat = document.querySelector('#chatMessages');
    const answer = chat.querySelector('.assistant[data-state="completed"] .md-content');
    return chat.querySelectorAll('.md-content').length === count &&
      chat.querySelector('.user em')?.textContent === '静态' && chat.querySelector('.user').textContent.includes('😄') &&
      chat.querySelector('.user .md-content strong')?.textContent === '星野笔记' &&
      answer?.textContent.startsWith('离线回声 ·') && answer.querySelector('strong')?.textContent === '星野笔记' &&
      answer.querySelector('pre code .hljs-keyword')?.textContent === 'const' && answer.querySelector('.katex') &&
      !chat.querySelector('img[src], [onerror], script') && !window.unsafe;
  }, reopened ? 4 : 2), '终稿富文本、消息数量或安全检查失败');
  if (!reopened) {
    const checkTheme = light => js(isLight => {
      const toggle = document.getElementById('themeToggle');
      return document.body.classList.contains(isLight ? 'light-theme' : 'dark-theme') &&
        toggle.ariaPressed === String(isLight) && toggle.title === (isLight ? '切换到深色主题' : '切换到浅色主题') &&
        toggle.querySelector('.lucide-moon').checkVisibility() === isLight &&
        toggle.querySelector('.lucide-sun').checkVisibility() !== isLight;
    }, light);
    assert(await checkTheme(true));
    await click('#themeToggle');
    await wait(() => document.body.classList.contains('dark-theme'));
    assert(await checkTheme(false));
    await shot('chat');
    await click('#themeToggle');
    await wait(() => document.body.classList.contains('light-theme'));
    await shot('light');
    sample.verify(rich);
    await type('回读原文');
    await click('#sendMessageBtn');
    await wait(() => document.querySelector('#status').dataset.phase === 'unsaved' && !document.querySelector('#retry').hidden);
    assert.equal(await js(() => document.querySelectorAll('#chatMessages .assistant').length), 2);
    sample.restore();
    await click('#retry');
    await wait(idle);
    await click('#clearPreview');
    assert(await js(() => document.getElementById('vcpSidePane').hidden &&
      !document.getElementById('workspaceText').textContent && !document.querySelector('#attachmentPreviewArea canvas')));
    console.log('PASS PREVIEW / reorder / tabs / clear / read-only / captured text-only Pi input');
  }
  assert.equal(await js(() => document.querySelectorAll('#chatMessages .md-content').length), 4);
  assert.equal(await js(() => document.querySelectorAll('#chatMessages .assistant[data-state="completed"]').length), 2);
  sample.verifyHistory(rich, reopened);
  if (reopened) console.log('PASS U03/U04 / unsaved retry without regeneration / raw next turn / persisted replies');
  async function change(id, name) {
    await click('#' + id);
    await js(value => {
      document.getElementById('entryName').value = value;
      document.getElementById('saveEntry').click();
      document.getElementById('saveEntry').click();
    }, name);
    await wait(() => !document.getElementById('directoryEditor').open);
  }
  if (!reopened) {
    await type('改名不丢稿');
    await change('createAgent', '临时');
    assert(await js(() => document.querySelector('#messageInput').disabled &&
      document.querySelector('#sendMessageBtn').disabled && !document.querySelector('#chatMessages').childElementCount));
    await change('renameAgent', '潮汐');
    await change('createTopic', '随想录');
    await wait(idle);
    await type('新话题草稿');
    await change('renameTopic', '<未发送>');
    assert.equal(await draft(), '新话题草稿');
    await select(1);
    await wait(idle);
    assert.equal(await draft(), '改名不丢稿');
  }
  await select(2);
  await wait(idle);
  assert.equal(await draft(), reopened ? '' : '新话题草稿');
  assert(await js(() => document.querySelector('#currentChatAgentName').textContent === '潮汐' &&
    document.querySelector('#topicName').textContent === '<未发送>' && !document.querySelector('#chatMessages').childElementCount));
  if (reopened) {
    console.log('PASS REG / create / rename / empty agent / same-name isolation / reopen');
    await click('#pickImage');
    await wait(() => !!document.querySelector('#attachmentPreviewArea canvas'));
    await select(1);
    await wait(idle);
    assert(await js(() => !document.querySelector('#attachmentPreviewArea canvas')));
    const win = BrowserWindow.fromWebContents(wc);
    win.setContentSize(620, 720);
    await wait(() => innerWidth <= 760 && document.getElementById('sidebar').hidden);
    await shot('narrow');
    await click('#toggleSidebarModeBtn');
    await wait(() => !document.getElementById('sidebar').hidden);
    assert(await js(() => ['createAgent', 'createTopic', 'renameTopic'].every(id => {
      const rect = document.getElementById(id).getBoundingClientRect();
      return rect.width > 0 && rect.right <= innerWidth;
    })));
    await shot('narrow-sidebar');
    console.log('PASS narrow sidebar / preview cleared on scope change');
  }
}

function fail(error) {
  console.error(error);
  app.exit(1);
}
process.on('unhandledRejection', fail);
app.whenReady().then(async () => {
  const root = mkdtempSync(join(app.getPath('userData'), 'history-'));
  const isolated = offlineSession();
  await open(root, isolated, false);
  if (checking) {
    await open(root, isolated, true);
    console.log('PASS VChat / sandbox / scopes / drafts / stop / rich text / theme / reopen');
  }
  app.exit(0);
}).catch(fail);
