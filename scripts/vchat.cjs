'use strict';

// node scripts/vchat.cjs [--check [--shots <已有目录>]]
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdtempSync, rmSync, statSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

if (!process.versions.electron) {
  const { values } = require('node:util').parseArgs({ options: {
    check: { type: 'boolean' }, shots: { type: 'string' }
  } });
  const args = values.check ? ['--check'] : [];
  if (values.shots !== undefined) {
    assert(values.check && statSync(values.shots).isDirectory(), '--shots 需配合 --check 并指定已有目录');
    args.push(`--shots=${resolve(values.shots)}`);
  }
  return require('./run-smoke.cjs')(__filename, {
    prefix: 'threadfold-vchat-', timeout: values.check ? 60000 : 0, args,
  });
}

const { app, BrowserWindow, dialog } = require('electron');
const { openWindow } = require('../desktop/main.cjs');
const checking = app.commandLine.hasSwitch('check');
const shots = app.commandLine.getSwitchValue('shots');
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
  const list = { agents: api.listAgents(), topics: api.listAgents().flatMap(a => api.listTopics(a.id)) };
  if (list.agents.length !== (reopened ? 3 : 2) || list.topics.length !== (reopened ? 4 : 3) || list.topics[1].name !== '创作手记' ||
      list.topics[0].name !== list.topics[2].name || list.topics[0].scope === list.topics[2].scope) {
    throw new Error('目录数据不一致');
  }
  return list;
}

app.enableSandbox();
app.commandLine.appendSwitch('disable-background-networking');
app.on('window-all-closed', () => {}); // 检查期间销毁原窗，再从同一临时历史重开。

async function open(root, reopened) {
  const { openRegistry } = await import('../runtime/registry.mjs');
  await previewDirectory(await openRegistry(root), reopened);
  const win = await openWindow(root);
  const closed = once(win, 'closed');
  if (checking) {
    win.setContentSize(1100, 760);
    await checkPage(win.webContents, reopened);
    win.close();
  }
  await closed;
}
async function checkPage(wc, reopened) {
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
    console.log('capture', name, await js(() => [innerWidth, innerHeight, devicePixelRatio]), wc.getZoomFactor());
    await js(async () => {
      await document.fonts.ready;
      // 等主题过渡结束，不等流式回复的无限曲线。
      await document.activeViewTransition?.finished;
      const animations = document.getAnimations().filter(a => a.playState === 'running' &&
        Number.isFinite(a.effect.getComputedTiming().endTime));
      await Promise.race([Promise.allSettled(animations.map(a => a.finished)),
        new Promise(resolve => setTimeout(resolve, 1500))]);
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
  await wait(() => !document.getElementById('createAgent').disabled);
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
    assert(await js(async () => {
      await document.fonts.ready;
      const el = id => document.getElementById(id);
      const visible = id => el(id).getBoundingClientRect().width > 0;
      const ui = [document.title, document.body.textContent, ...Array.from(document.querySelectorAll('[title],[aria-label],[alt]'),
        x => [x.title, x.ariaLabel, x.alt].join(' '))].join(' ');
      if (/VCP|VChat|Threadfold|折页|Nova|语义级打穿/i.test(ui) || document.querySelector('.next-ui-empty-brand,.next-ui-sidebar-brand,img,canvas')) return false;
      if (!['nextUiTopbar','createAgent','messageInput','sendMessageBtn','toggleSidebarModeBtn'].every(visible)) return false;
      el('nextUiAgentSearchTrigger').click();
      const input = el('agentSearchInput');
      input.value = '青岚';
      input.dispatchEvent(new Event('input'));
      if (!visible('agentSearchInput') || !el('agentList').lastElementChild.hidden) return false;
      el('nextUiAgentSearchClose').click();
      el('showTopics').click();
      if (!visible('createTopic') || visible('createAgent')) return false;
      el('nextUiThemeStoreBtn').click();
      const choice = el('themeChoice');
      if (!visible('themeChoice') || choice.length !== 27) return false;
      const palette = el('palette');
      for (const option of choice.options) {
        if (option.value === '深海溟月') continue;
        const loaded = new Promise((resolve, reject) => {
          palette.onload = resolve;
          palette.onerror = () => reject(new Error('主题无法加载：' + option.value));
        });
        choice.value = option.value;
        choice.dispatchEvent(new Event('change'));
        await loaded;
        if (!palette.sheet?.cssRules.length || getComputedStyle(document.body).backgroundImage.includes('mingyue-')) {
          throw new Error('主题未切换：' + option.value);
        }
      }
      palette.onload = palette.onerror = null;
      choice.value = '深海溟月';
      choice.dispatchEvent(new Event('change'));
      if (!getComputedStyle(document.body).backgroundImage.includes('mingyue-shallows-light')) return false;
      el('themeToggle').click();
      el('themeToggle').click();
      document.querySelector('[data-tab="agents"]').click();
      return el('agentList').lastElementChild.hidden === false && document.body.dataset.vcpTheme === 'light';
    }), '主窗可见性、去标识、搜索、页签或主题切换异常');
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
      return document.getElementById('status').dataset.phase === 'idle' && document.getElementById('stop').hidden;
    }), '输入法确认与换行不能触发发送，空闲时不应保留动效');
    await click('#sendMessageBtn');
    await wait(running);
    assert(await js(() => {
      const stop = document.getElementById('stop');
      const observer = new MutationObserver(() => {});
      observer.observe(document.getElementById('chatMessages'), { childList:true, subtree:true, characterData:true });
      const input = document.getElementById('messageInput');
      input.value = '保留青岚的草稿';
      input.dispatchEvent(new Event('input', { bubbles:true }));
      const writes = observer.takeRecords().length;
      observer.disconnect();
      return stop.getBoundingClientRect().width > 0 && writes === 0;
    }), '忙时可停止，编辑草稿不重写历史');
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
  if (!reopened) {
    await js(() => {
      const input = document.getElementById('messageInput');
      input.dispatchEvent(new KeyboardEvent('keydown', { key:'Enter', cancelable:true }));
    });
    await wait(running);
    assert(await js(async () => {
      const root = document.getElementById('chatMessages');
      const bubble = root.querySelector('.assistant');
      if (bubble.dataset.state !== 'completed') await new Promise((resolve, reject) => {
        const observer = new MutationObserver(() => {
          if (bubble.dataset.state === 'running' && bubble.isConnected) return;
          if (bubble.dataset.state === 'saving' && bubble.isConnected) return;
          observer.disconnect();
          clearTimeout(timer);
          resolve();
        });
        const timer = setTimeout(() => {
          observer.disconnect();
          reject(new Error('未结算: ' + bubble.dataset.state));
        }, 10000);
        observer.observe(root, { attributes:true, childList:true, subtree:true });
      });
      return bubble === root.querySelector('.assistant') && bubble.dataset.state === 'completed';
    }), '活动稿应原位提交并完成');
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
  }, 2), '终稿富文本、消息数量或安全检查失败');
  if (!reopened) {
    const checkTheme = light => js(isLight => {
      const toggle = document.getElementById('themeToggle');
      return document.body.classList.contains(isLight ? 'light-theme' : 'dark-theme') &&
        toggle.ariaPressed === String(isLight) && toggle.title === (isLight ? '切换到深色主题' : '切换到浅色主题') &&
        toggle.querySelector('span').textContent === (isLight ? 'dark_mode' : 'light_mode') &&
        document.body.dataset.vcpTheme === (isLight ? 'light' : 'dark');
    }, light);
    assert(await checkTheme(true));
    await click('#themeToggle');
    await wait(() => document.body.classList.contains('dark-theme'));
    assert(await checkTheme(false));
    await shot('chat');
    await click('#themeToggle');
    await wait(() => document.body.classList.contains('light-theme'));
    await shot('light');
  }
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
    assert(await js(() => getComputedStyle(document.getElementById('sidebar')).backgroundColor !== 'rgba(0, 0, 0, 0)'),
      '窄窗侧栏不能透出底下的消息');
    for (const [tab, ids] of [['agents', ['createAgent', 'renameAgent']], ['topics', ['createTopic', 'renameTopic']]]) {
      await click('[data-tab="' + tab + '"]');
      await shot('narrow-' + tab);
      const controls = await js(names => names.map(id => {
        const node = document.getElementById(id);
        const { x, y, width, height, right } = node.getBoundingClientRect();
        const hit = document.elementFromPoint(x + width / 2, y + height / 2);
        return { id, x, y, width, height, hit: hit?.outerHTML.slice(0, 80),
          reachable: width > 0 && x >= 0 && right <= innerWidth && node.contains(hit) };
      }), ids);
      assert(controls.every(item => item.reachable), JSON.stringify(controls));
    }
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
  const root = mkdtempSync(join(tmpdir(), 'vchat-preview-'));
  try {
    if (checking) {
      setTimeout(() => fail(new Error('VChat check timed out')), 55000).unref();
      const file = join(root, 'sample.png');
      writeFileSync(file, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }
    await open(root, false);
    if (checking) {
      await open(root, true);
      console.log('PASS VChat / sandbox / scopes / drafts / stop / rich text / 27 themes / reopen');
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
  app.exit(0);
}).catch(fail);
