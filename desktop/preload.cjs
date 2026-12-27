'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const invoke = (scope, op, data) => ipcRenderer.invoke('fold:command', { v: 1, scope, op, ...data });
contextBridge.exposeInMainWorld('fold', {
  snapshot: (scope, revision = -1) => invoke(scope, 'snapshot', { revision }),
  send: (scope, requestId, revision, user) => invoke(scope, 'send', { requestId, revision, user }),
  stop: (scope, runId) => invoke(scope, 'stop', { runId }),
  retry: (scope, runId) => invoke(scope, 'retry', { runId }),
  subscribe(fn) {
    const listener = (_, event) => fn(event);
    ipcRenderer.on('fold:changed', listener);
    return () => ipcRenderer.removeListener('fold:changed', listener);
  },
});

// Only the registry host installs the matching main-frame-checked handler.
if (process.argv.includes('--threadfold-registry')) {
  const call = (op, fields) => ipcRenderer.invoke('fold:directory', { v: 1, op, ...fields });
  contextBridge.exposeInMainWorld('directory', {
    list: () => call('list'),
    createAgent: name => call('createAgent', { name }),
    renameAgent: (agentId, name) => call('renameAgent', { agentId, name }),
    createTopic: (agentId, name) => call('createTopic', { agentId, name }),
    renameTopic: (agentId, topicId, name) => call('renameTopic', { agentId, topicId, name }),
  });
}

if (process.argv.includes('--threadfold-preview')) {
  const call = (op, fields) => ipcRenderer.invoke('fold:preview', { v: 1, op, ...fields });
  contextBridge.exposeInMainWorld('localPreview', {
    image: () => call('image'),
    workspace: () => call('workspace'),
    open: id => call('open', { id }),
    clear: () => call('clear'),
  });
}
