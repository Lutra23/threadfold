// 提取自 desktop/page.js；按话题保留草稿、切换发送/停止交互参考 lioensky/VCPChat 及其贡献者：
// https://github.com/lioensky/VCPChat/tree/7e73ac542b5abd82bbef4b400d0082bccc41406e/modules/renderer
// mainChatDraftOwner.js、mainChatSendOwner.js（CC BY-NC-SA 4.0：https://creativecommons.org/licenses/by-nc-sa/4.0/）。
// Threadfold 只接 fold，不接旧桥、队列或 DOM。

const labels = {
  loading: '正在读页…', idle: '就绪', sending: '提交中…', running: '回复中 · 可继续写草稿',
  saving: '正在保存…', unsaved: '未保存，请重试或先复制结果。',
};
const errors = {
  BUSY: '当前页还在回复，已保留草稿。', STALE: '历史已更新，请确认后再发。',
  STORAGE: '历史不可写或已更改，请检查文件。', FULL: '历史或磁盘已满。',
  CLOSED: '正在关闭，请保存后重开。', UNSAVED: labels.unsaved,
};

function row(scope, runId, role, text, state, prior) {
  // select() clears history on scope changes. Never assume a revision is append-only.
  if (prior && prior.runId === runId && prior.role === role && prior.state === state && prior.text === text) return prior;
  return Object.freeze({ scope, runId, role, text, state });
}

function project(scope, turns, prior) {
  const rows = [];
  for (const { runId, user, status, assistant } of turns) {
    rows.push(row(scope, runId, 'user', user, status, prior[rows.length]));
    if (status === 'completed') rows.push(row(scope, runId, 'assistant', assistant, status, prior[rows.length]));
  }
  return Object.freeze(rows);
}

export function createSend(fold, onState, onRows) {
  const drafts = new Map();
  let current, revision, history, live, operation, readError;
  let generation = 0;
  let disposed = false;

  function canSend() {
    return revision >= 0 && !readError && !current.sending && !live && !!current.text.trim();
  }

  function publish() {
    const { scope, text, sending, error } = current;
    let phase = sending ? 'sending' : 'idle';
    if (error) phase = 'error';
    if (revision < 0) phase = 'loading';
    if (readError) phase = 'error';
    if (live) phase = live.phase;
    const status = readError || operation?.error || (phase === 'error' ? error : labels[phase]);
    onState({ scope, text, canSend: canSend(), phase, status });
  }

  function apply(doc) {
    const { scope } = current;
    const changed = revision !== doc.revision;
    if (changed) history = project(scope, doc.turns, history);
    revision = doc.revision;
    const previous = live;
    live = doc.live;
    readError = '';
    const stageChanged = previous?.runId !== live?.runId || previous?.phase !== live?.phase;
    if (stageChanged) operation = null;
    if (changed || stageChanged || previous?.text !== live?.text) {
      const tail = live?.text && row(scope, live.runId, 'assistant', live.text, live.phase);
      onRows(tail ? Object.freeze(history.concat(tail)) : history);
    }
    publish();
  }

  // 通知只标脏。读锁跟随话题，历史只属于这一次选页；A → B → A 也不能接收旧 A 的结果。
  async function refresh(draft) {
    if (current !== draft) return;
    draft.dirty = true;
    if (draft.reading) return draft.reading.promise;
    draft.reading = Promise.withResolvers();
    try {
      while (current === draft && draft.dirty) {
        draft.dirty = false;
        const page = generation;
        let doc;
        try {
          doc = await fold.snapshot(draft.scope, revision);
          if (doc.error) throw new Error(doc.error);
        } catch {
          if (page === generation) {
            readError = '无法读取，请重新打开。';
            publish();
          }
          continue;
        }
        if (page === generation) apply(doc);
      }
    } finally {
      draft.reading.resolve();
      draft.reading = null;
    }
  }

  const unsubscribe = fold.subscribe(({ scope }) => {
    if (current?.scope === scope) return refresh(current);
  });

  function select(scope) {
    if (disposed) return;
    if (scope === null) {
      generation++;
      current = history = live = operation = null;
      onRows([]);
      onState({ scope, text: '', canSend: false, phase: 'empty', status: '请先新建话题' });
      return;
    }
    if (current?.scope === scope) return refresh(current);
    if (!drafts.has(scope)) drafts.set(scope, { scope, text: '' });
    current = drafts.get(scope);
    generation++;
    revision = -1;
    history = Object.freeze([]);
    live = operation = null;
    readError = '';
    onRows(history);
    publish();
    return refresh(current);
  }

  function edit(text) {
    if (!current || current.text === text) return;
    current.text = text;
    current.requestId = null;
    current.error = '';
    publish();
  }

  async function send() {
    if (!current || !canSend()) return;
    const draft = current;
    const requestId = draft.requestId ??= crypto.randomUUID();
    draft.sending = true;
    draft.error = '';
    publish();
    let ack;
    try { ack = await fold.send(draft.scope, requestId, revision, draft.text); }
    catch { /* 未确认时保留请求 ID，供原文重试。 */ }
    // 即便改回原文，迟到的确认也不能清空新稿。
    if (draft.requestId === requestId) {
      if (ack?.runId) {
        draft.text = '';
        draft.requestId = null;
      } else {
        draft.error = ack?.error ? errors[ack.error] || '未接收，草稿保留。' : '未收到确认，可用原文重试。';
      }
      if (draft === current) publish();
    }
    await refresh(draft);
    draft.sending = false;
    if (draft === current && !live) publish();
  }

  async function operate(op, phase) {
    if (live?.phase !== phase) return;
    // 操作反馈只属于当前页、当前 run 这一阶段的最后一次操作，不写入草稿。
    const attempt = operation = {};
    try { await fold[op](current.scope, live.runId); }
    catch {
      if (operation !== attempt) return;
      attempt.error = '操作未确认。';
      publish();
    }
    if (operation === attempt) return refresh(current);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    generation++;
    current = history = live = operation = null;
    drafts.clear();
    unsubscribe();
  }

  return { select, edit, send, stop: () => operate('stop', 'running'), retry: () => operate('retry', 'unsaved'), dispose };
}
