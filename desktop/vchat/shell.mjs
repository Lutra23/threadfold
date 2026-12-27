// VCPChat list/theme wiring adapted for Threadfold; see SOURCES.md.
import { mountEditor } from './sidebar/editor.mjs';
import { mountPreview } from './workspace/preview.mjs';
import { mountGlass } from './glass.mjs';
import { mountMotion } from './motion.mjs';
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
  button.append(label);
  li.append(button);
  list.append(li);
  return button;
}

/** The directory owner supplies opaque scopes. No file names, history or IPC in the sidebar. */
export function mountShell({ agents, topics }, directory) {
  const events = new AbortController();
  const { signal } = events;
  const preview = window.localPreview && mountPreview(window.localPreview, signal);
  get('previewTools').hidden = !preview;
  const input = get('messageInput');
  const submit = get('sendMessageBtn');
  const stop = get('stop');
  const retry = get('retry');
  const status = get('status');
  const log = get('chatMessages');
  const messages = mountMessages(log);
  const motion = mountMotion(signal);
  const releaseGlass = mountGlass(document.querySelector('.chat-input-card'));
  const agentList = get('agentList');
  const topicList = get('topicList');
  const sidebar = get('sidebar');
  const toggle = get('toggleSidebarModeBtn');
  const compact = matchMedia('(max-width:760px)');
  const theme = get('themeToggle');

  function show({ text, canSend, phase, status: label }) {
    if (input.value !== text) input.value = text;
    if (submit.disabled === canSend) submit.disabled = !canSend;
    if (status.textContent !== label) status.textContent = label;
    if (status.dataset.phase !== phase) {
      status.dataset.phase = phase;
      stop.hidden = phase !== 'running';
      retry.hidden = phase !== 'unsaved';
      submit.hidden = !stop.hidden || !retry.hidden;
    }
  }
  // SEND publishes loading before the first snapshot. Never animate a page restore or a token.
  const sender = createSend(window.fold, show, rows => {
    const append = rows.length > log.childElementCount && status.dataset.phase !== 'loading';
    messages.update(rows);
    if (append) motion.append(log.lastElementChild);
  });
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
  theme.addEventListener('click', () => motion.theme(() => {
    const light = document.body.classList.toggle('light-theme');
    document.body.classList.toggle('dark-theme', !light);
    theme.setAttribute('aria-pressed', String(light));
    theme.title = light ? '切换到深色主题' : '切换到浅色主题';
  }), { signal });

  function expand(open) {
    if (!open) motion.hideSidebar();
    sidebar.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  }
  expand(!compact.matches);
  compact.addEventListener('change', () => expand(!compact.matches), { signal });
  toggle.addEventListener('click', () => {
    expand(sidebar.hidden);
    if (!sidebar.hidden) agentList.querySelector('[aria-current]')?.focus();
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
    motion.topic(activeTopic, button);
    activeTopic?.removeAttribute('aria-current');
    activeTopic = button;
    topic = item;
    button.setAttribute('aria-current', 'true');
    get('topicName').textContent = item.name;
    get('renameTopic').disabled = !directory;
    input.disabled = false;
    selected.set(item.agentId, item.scope);
    preview?.(item.scope);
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
    motion.agent(activeAgent, button);
    activeAgent?.removeAttribute('aria-current');
    activeAgent = button;
    agent = item;
    button.setAttribute('aria-current', 'true');
    get('currentChatAgentName').textContent = item.name;
    get('renameAgent').disabled = get('createTopic').disabled = !directory;
    topicList.replaceChildren();
    activeTopic = topic = null;
    const group = byAgent.get(item.id);
    if (!group.length) {
      get('renameTopic').disabled = input.disabled = true;
      get('topicName').textContent = '尚无话题';
      preview?.(null);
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
      node.title = node.firstElementChild.textContent = item.name;
      get(isTopic ? 'topicName' : 'currentChatAgentName').textContent = item.name;
    } else if (isTopic) {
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
    releaseGlass();
    messages.dispose();
    agentList.replaceChildren();
    topicList.replaceChildren();
  }
  window.addEventListener('pagehide', dispose, { once:true, signal });
  return dispose;
}
