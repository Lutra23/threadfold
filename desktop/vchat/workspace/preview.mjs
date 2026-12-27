// Adapted from VCPChat side-pane-state.js (CC BY-NC-SA 4.0), see SOURCES.md.
import { images } from '../attachments/images.mjs';
const get = id => document.getElementById(id);

export function mountPreview(api, signal) {
  const pane = get('vcpSidePane');
  const list = get('workspaceFiles');
  const strip = pane.querySelector('.side-pane-tabs');
  const body = get('workspaceText');
  const note = get('previewStatus');
  const picker = get('workspacePickerBtn');
  const image = get('pickImage');
  const tray = images(get('attachmentPreviewArea'));
  let scope, epoch = 0, busy = false, tabs = [], active;
  function buttons() {
    picker.disabled = busy || !scope;
    image.disabled = picker.disabled || tray.full();
    get('clearPreview').disabled = !scope;
  }
  function reset() {
    epoch++;
    tabs = [];
    active = undefined;
    strip.replaceChildren();
    body.textContent = '';
    list.replaceChildren();
    get('workspaceName').textContent = '';
    pane.hidden = true;
    tray.clear();
    note.textContent = '';
    buttons();
    const at = epoch;
    api.clear().catch(() => { if (!signal.aborted && at === epoch) note.textContent = '撤权未确认，请关闭窗口。'; });
  }
  async function run(task) {
    if (busy || !scope || signal.aborted) return;
    busy = true;
    buttons();
    const at = epoch;
    const valid = () => !signal.aborted && at === epoch;
    note.textContent = '';
    try { await task(valid); }
    catch { if (valid()) note.textContent = '预览失败，请检查文件格式、大小或重新选择。'; }
    finally { busy = false; if (!signal.aborted) buttons(); }
  }
  function activateTab(tab) {
    active = tab;
    body.textContent = tab?.text ?? '';
    get('closeFile').disabled = !tab;
    strip.replaceChildren(...tabs.map(item => {
      const button = document.createElement('button');
      button.textContent = button.title = item.name;
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(item === active));
      button.onclick = () => { activateTab(item); strip.querySelector('[aria-selected=true]').focus(); };
      return button;
    }));
  }
  function closeTab() {
    const i = tabs.indexOf(active);
    if (i < 0) return;
    tabs.splice(i, 1);
    activateTab(tabs[i - 1] ?? tabs[i]);
  }
  function openTab(file) {
    const existing = tabs.find(tab => tab.id === file.id);
    if (existing) return activateTab(existing);
    if (tabs.length >= 8) { note.textContent = '最多打开 8 个文件，请先关闭一个。'; return; }
    return run(async valid => {
      const result = await api.open(file.id);
      if (!valid()) return;
      if (result.error) throw Error();
      const tab = { ...file, text: result.text };
      tabs.push(tab);
      activateTab(tab);
    });
  }
  picker.addEventListener('click', () => run(async valid => {
    const data = await api.workspace();
    if (!valid() || data.cancelled) return;
    if (data.error) throw Error();
    tabs = [];
    activateTab();
    get('workspaceName').textContent = data.name + (data.limited ? ' · 部分列表' : '');
    list.replaceChildren(...data.files.map(file => {
      const button = document.createElement('button');
      button.textContent = button.title = file.name;
      button.onclick = () => openTab(file);
      return button;
    }));
    if (!data.files.length) list.textContent = '此目录顶层没有可预览的文本文件。';
    pane.hidden = false;
  }), { signal });
  image.addEventListener('click', () => run(async valid => {
    const data = await api.image();
    if (!valid() || data.cancelled) return;
    if (data.error) throw Error();
    await tray.add(data, valid);
  }), { signal });
  get('attachmentPreviewArea').addEventListener('click', buttons, { signal });
  get('closeFile').addEventListener('click', closeTab, { signal });
  for (const id of ['clearPreview', 'closeSidePaneBtn']) get(id).addEventListener('click', reset, { signal });
  signal.addEventListener('abort', reset, { once: true });
  buttons();
  return next => {
    if (scope === next) return;
    scope = next;
    reset();
  };
}
