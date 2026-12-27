const errors = {
  INVALID: '名称需为 1–80 个字符，不能含控制字符。', FULL: '目录已满。',
  STORAGE: '目录保存失败，请检查磁盘。', BUSY: '目录正在保存，请稍后再试。',
  FORBIDDEN: '该项不属于当前助手。', CLOSED: '窗口正在关闭。',
};

export function mountEditor(api, selection, apply, signal) {
  const get = id => document.getElementById(id);
  const dialog = get('directoryEditor');
  const name = get('entryName');
  const error = get('directoryError');
  const save = get('saveEntry');
  const cancel = get('cancelEntry');
  let submit, writing = false;
  const actions = {
    createAgent: (_, value) => api.createAgent(value),
    createTopic: ({ agent }, value) => api.createTopic(agent.id, value),
    renameAgent: ({ agent }, value) => api.renameAgent(agent.id, value),
    renameTopic: ({ agent, topic }, value) => api.renameTopic(agent.id, topic.id, value),
  };
  for (const [op, command] of Object.entries(actions)) {
    const button = get(op);
    button.addEventListener('click', () => {
      if (dialog.open || writing) return;
      const target = selection();
      submit = value => command(target, value);
      get('entryTitle').textContent = button.ariaLabel;
      name.value = op === 'renameAgent' ? target.agent.name : op === 'renameTopic' ? target.topic.name : '';
      error.textContent = '';
      dialog.showModal();
      name.select();
    }, { signal });
  }
  signal.addEventListener('abort', () => dialog.close(), { once: true });
  dialog.addEventListener('cancel', e => { if (writing) e.preventDefault(); }, { signal });
  cancel.addEventListener('click', () => dialog.close(), { signal });
  name.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      if (!e.repeat) save.click();
    }
  }, { signal });
  save.addEventListener('click', async () => {
    if (!dialog.open || writing) return;
    const value = name.value.trim();
    if (!value) { error.textContent = '请填写名称。'; name.focus(); return; }
    writing = save.disabled = cancel.disabled = name.disabled = true;
    error.textContent = '';
    let result;
    try { result = await submit(value); }
    catch { error.textContent = '没有收到保存确认，请重新打开目录核对。'; }
    finally { writing = save.disabled = cancel.disabled = name.disabled = false; }
    if (signal.aborted || !result) return;
    if (result.error) {
      error.textContent = errors[result.error] || '没有保存，请核对目录。';
      name.focus();
      return;
    }
    dialog.close();
    apply(result);
  }, { signal });
}
