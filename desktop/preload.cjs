'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('foldModel', {
  allowMemory: scope => ipcRenderer.invoke('fold:model', 'allowMemory', scope),
  denyMemory: scope => ipcRenderer.invoke('fold:model', 'denyMemory', scope),
  allowTool: scope => ipcRenderer.invoke('fold:model', 'allowTool', scope),
  denyTool: scope => ipcRenderer.invoke('fold:model', 'denyTool', scope),
  status: scope => ipcRenderer.invoke('fold:model', 'status', scope),
  open: scope => ipcRenderer.invoke('fold:model', 'open', scope),
  revoke: scope => ipcRenderer.invoke('fold:model', 'revoke', scope),
});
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

contextBridge.exposeInMainWorld('windowControls', {
  minimize: () => ipcRenderer.send('fold:window', 'minimize'),
  maximize: () => ipcRenderer.send('fold:window', 'maximize'),
  close: () => ipcRenderer.send('fold:window', 'close'),
});

const directory = (op, data) => ipcRenderer.invoke('fold:registry', { v: 1, op, ...data });
contextBridge.exposeInMainWorld('foldRegistry', {
  enabled: process.argv.includes('--threadfold-directory'),
  listAgents: () => directory('listAgents'),
  listTopics: agentId => directory('listTopics', { agentId }),
  select: (agentId, id) => directory('select', { agentId, id }),
  createAgent: name => directory('createAgent', { name }),
  renameAgent: (id, name) => directory('renameAgent', { id, name }),
  createTopic: (agentId, name) => directory('createTopic', { agentId, name }),
  renameTopic: (agentId, id, name) => directory('renameTopic', { agentId, id, name }),
});

const preview = (op, data) => ipcRenderer.invoke('fold:preview', { v: 1, op, ...data });
contextBridge.exposeInMainWorld('foldPreview', {
  clear: () => preview('clear'),
  pickImage: () => preview('pickImage'),
  pickWorkspace: () => preview('pickWorkspace'),
  list: handle => preview('list', { handle }),
  read: handle => preview('read', { handle }),
  revoke: handle => preview('revoke', { handle }),
});
