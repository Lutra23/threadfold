// VCPChat list/theme wiring adapted for Threadfold; see SOURCES.md.
import { registeredFold } from './registered.mjs';
import { mountEditor } from './sidebar/editor.mjs';
import { mountPreview } from './workspace/preview.mjs';
import { bindNavigation } from './navigation.mjs';
import { createSend } from './composer/send.mjs';
import { mountMessages } from './render/index.mjs';

const get = id => document.getElementById(id);

function listButton(list, kind, name) {
  const li = document.createElement('li');
  li.className = kind + '-item';
  const button = document.createElement('button');
  button.type = 'button';
  const label = document.createElement('span');
  label.textContent = name;
  button.title = name;
  label.className = kind === 'agent' ? 'agent-name' : 'topic-name';
  const avatar = document.createElement('span');
  avatar.className = 'avatar vcp-ui-icon';
  avatar.ariaHidden = 'true';
  avatar.textContent = kind === 'agent' ? 'person' : 'chat';
  button.append(avatar, label);
  li.append(button);
  list.append(li);
  return button;
}

/** The directory owner supplies opaque scopes. No file names, history or IPC in the sidebar. */
export function mountShell({ agents, topics }, directory) {
  const events = new AbortController();
  const { signal } = events;
  const preview = window.foldPreview && mountPreview(window.foldPreview, signal);
  get('previewTools').hidden = !preview;
  const input = get('messageInput');
  const submit = get('sendMessageBtn');
  const stop = get('stop');
  const retry = get('retry');
  const status = get('status');
  const log = get('chatMessages');
  const model = get('modelAccess');
  const memory = get('memoryAccess');
  memory.addEventListener('click', () => updateModel(memory.dataset.on === 'true' ? 'denyMemory' : 'allowMemory'), { signal });
  const tool = get('toolAccess');
  tool.addEventListener('click', () => updateModel(tool.dataset.on === 'true' ? 'denyTool' : 'allowTool'), { signal });
  let scope, epoch = 0, online = false;
  let changing = false, refreshPending = false;
  function selectModel(next) {
    epoch++;
    changing = refreshPending = false;
    scope = next;
    memory.hidden = true;
    memory.title = '';
    tool.hidden = true;
    model.title = '';
    model.hidden = !next || !window.foldModel;
    model.disabled = true;
    model.textContent = '检查模型…';
  }
  async function updateModel(op) {
    if (op === 'status' && changing) {
      refreshPending = true;
      return;
    }
    changing = op !== 'status';
    const token = ++epoch;
    memory.disabled = true;
    tool.disabled = true;
    model.disabled = true;
    let result;
    try { result = await window.foldModel[op](scope); } catch { /* show retry */ }
    if (signal.aborted || token !== epoch) return;
    changing = false;
    if (refreshPending) {
      refreshPending = false;
      if (!result?.error) return updateModel('status');
    }
    const unknown = typeof result?.enabled !== 'boolean';
    online = result?.enabled === true;
    memory.hidden = !online;
    memory.disabled = false;
    const source = result?.memory;
    memory.dataset.on = String(!!source);
    const hits = source?.lines;
    memory.textContent = source ? '撤销记忆' + (hits ? ' · ' + hits.length + ' 行' : '') :
      result?.error === 'MEMORY_FAILED' ? '重选记忆 ≤64 KiB' : '授权关键词记忆';
    memory.title = source ? source.name + ' · ' + (hits === null ? '尚未检索' : hits.length ? '最近匹配行：' + hits.join('、') : '最近未命中') : '本地关键词匹配，每轮自动发送最多 3 行';
    memory.setAttribute('aria-label', memory.textContent + ' · ' + memory.title);
    tool.hidden = !online;
    tool.disabled = false;
    tool.dataset.on = String(!!result?.tools);
    tool.textContent = result?.tools ? '撤销文件工具' : result?.error === 'NOTE_FAILED' ? '授权失败 · 重选 ≤64 KiB' : '授权文件工具';
    const usage = online && result?.usage;
    model.title = usage ? '最近一轮 · 请求 ' + usage.requests + ' 次 · 文件读取 ' + usage.reads +
      ' 次 · Token 输入 ' + (usage.input ?? '未知') + ' / 输出 ' + (usage.output ?? '未知') : '';
    model.dataset.unknown = String(unknown);
    model.textContent = result?.error === 'NEW_TOPIC_REQUIRED' ? '请新建空话题联网' :
      unknown ? '重查模型状态' : online ? '联网 · 撤权' : '离线 · 模型设置';
    model.disabled = false;
  }
  model.addEventListener('click', () => updateModel(model.dataset.unknown === 'true' ? 'status' : online ? 'revoke' : 'open'), { signal });
  const messages = mountMessages(log);
  bindNavigation(signal);
  const agentList = get('agentList');
  const topicList = get('topicList');
  const sidebar = get('sidebar');
  const toggle = get('toggleSidebarModeBtn');
  const compact = matchMedia('(max-width:768px)');
  const resizeInput = () => {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight + 2, 180) + 'px';
  };
  input.addEventListener('input', resizeInput, { signal });

  function show({ text, canSend, phase, status: label }) {
    if (input.value !== text) { input.value = text; resizeInput(); }
    if (submit.disabled === canSend) submit.disabled = !canSend;
    if (status.textContent !== label) status.textContent = label;
    if (status.dataset.phase !== phase) {
      status.dataset.phase = phase;
      if (scope && window.foldModel && phase !== 'loading') updateModel('status');
      stop.hidden = phase !== 'running';
      retry.hidden = phase !== 'unsaved';
      submit.hidden = !stop.hidden || !retry.hidden;
    }
  }
  const fold = directory ? registeredFold(window.fold, directory, topics) : window.fold;
  const sender = createSend(fold, show, messages.update);
  input.addEventListener('input', () => sender.edit(input.value), { signal });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      if (!event.repeat) sender.send();
    }
  }, { signal });
  submit.addEventListener('click', sender.send, { signal });
  stop.addEventListener('click', sender.stop, { signal });
  retry.addEventListener('click', sender.retry, { signal });
  function expand(open) {
    sidebar.hidden = !open;
    sidebar.classList.toggle('open', open);
    document.body.classList.toggle('sidebar-overlay', !open || compact.matches);
    toggle.setAttribute('aria-expanded', String(open));
  }
  expand(!compact.matches);
  compact.addEventListener('change', () => expand(!compact.matches), { signal });
  toggle.addEventListener('click', () => {
    expand(sidebar.hidden);
    if (!sidebar.hidden) sidebar.querySelector('.sidebar-tab-button.active')?.focus();
  }, { signal });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !get('directoryEditor').open && compact.matches && !sidebar.hidden) {
      expand(false);
      toggle.focus();
    }
  }, { signal });
  get('nextUiMainPanel').addEventListener('pointerdown', event => {
    if (compact.matches && !sidebar.hidden && !toggle.contains(event.target)) expand(false);
  }, { signal });

  let activeAgent, activeTopic, agent, topic;
  const byAgent = Map.groupBy(topics.map(t => ({ ...t })), t => t.agentId);
  const selected = new Map();
  function chooseTopic(button, item) {
    activeTopic?.parentElement.classList.remove('active');
    button.parentElement.classList.add('active');
    activeTopic?.removeAttribute('aria-current');
    activeTopic = button;
    topic = item;
    button.setAttribute('aria-current', 'true');
    get('topicName').textContent = item.name;
    get('renameTopic').disabled = !directory;
    input.disabled = false;
    selected.set(item.agentId, item.scope);
    preview?.(item.scope);
    selectModel(item.scope);
    sender.select(item.scope);
  }
  function addTopic(item) {
    const button = listButton(topicList, 'topic', item.name);
    button.onclick = () => {
      chooseTopic(button, item);
      if (compact.matches) { expand(false); input.focus(); }
    };
    return button;
  }
  function chooseAgent(button, item) {
    if (button === activeAgent) return;
    activeAgent?.parentElement.classList.remove('active');
    button.parentElement.classList.add('active');
    activeAgent?.removeAttribute('aria-current');
    activeAgent = button;
    agent = item;
    button.setAttribute('aria-current', 'true');
    get('currentChatAgentName').textContent = item.name;
    get('renameAgent').disabled = get('createTopic').disabled = get('quickNewTopicBtn').disabled = !directory;
    topicList.replaceChildren();
    activeTopic = topic = null;
    const group = byAgent.get(item.id);
    if (!group.length) {
      get('renameTopic').disabled = input.disabled = true;
      get('topicName').textContent = '尚无话题';
      preview?.(null);
      selectModel(null);
      sender.select(null);
      return;
    }
    const previous = selected.get(item.id) ?? group[0].scope;
    for (const entry of group) {
      const node = addTopic(entry);
      if (entry.scope === previous) chooseTopic(node, entry);
    }
  }
  function addAgent(item) {
    if (!byAgent.has(item.id)) byAgent.set(item.id, []);
    const button = listButton(agentList, 'agent', item.name);
    button.onclick = () => chooseAgent(button, item);
    return button;
  }
  function apply(record) {
    const item = { ...record };
    const isTopic = !!item.agentId;
    const current = isTopic ? topic : agent;
    if (item.id === current?.id) {
      const node = isTopic ? activeTopic : activeAgent;
      current.name = item.name;
      node.title = node.lastElementChild.textContent = item.name;
      get(isTopic ? 'topicName' : 'currentChatAgentName').textContent = item.name;
    } else if (isTopic) {
      topics.push(item);
      byAgent.get(item.agentId).push(item);
      chooseTopic(addTopic(item), item);
    } else {
      chooseAgent(addAgent(item), item);
    }
    (isTopic ? activeTopic : activeAgent).scrollIntoView({ block: 'nearest' });
  }
  input.disabled = true;
  for (const record of agents) {
    const item = { ...record };
    const button = addAgent(item);
    if (!activeAgent) chooseAgent(button, item);
  }
  if (!activeAgent) status.textContent = '请先新建助手';
  if (directory) {
    get('createAgent').disabled = false;
    mountEditor(directory, () => ({ agent, topic }), apply, signal);
  }

  function dispose() {
    events.abort();
    sender.dispose();

    messages.dispose();
    agentList.replaceChildren();
    topicList.replaceChildren();
  }
  window.addEventListener('pagehide', dispose, { once:true, signal });
  return dispose;
}

async function bootDirectory(registry) {
  get('messageInput').disabled = true;
  get('sendMessageBtn').disabled = true;
  try {
    const agents = await registry.listAgents();
    if (!Array.isArray(agents)) throw new Error('Directory unavailable');
    const groups = await Promise.all(agents.map(a => registry.listTopics(a.id)));
    if (!groups.every(Array.isArray)) throw new Error('Topics unavailable');
    mountShell({ agents, topics: groups.flat() }, registry);
  } catch {
    get('status').textContent = '无法加载本地目录，请重新打开窗口';
  }
}

if (globalThis.foldRegistry?.enabled) void bootDirectory(globalThis.foldRegistry);
