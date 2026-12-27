import { fromMainFrame } from './ipc.cjs';
import { isId } from './history.mjs';

const fields = new Map([
  ['listAgents', []], ['listTopics', ['agentId']], ['select', ['agentId', 'id']],
  ['createAgent', ['name']], ['renameAgent', ['id', 'name']],
  ['createTopic', ['agentId', 'name']], ['renameTopic', ['agentId', 'id', 'name']],
]);

export function registryBridge(ipc, contents, url, registry) {
  ipc.handle('fold:registry', async (event, input) => {
    if (!fromMainFrame(event, contents, url)) return { error: 'FORBIDDEN' };
    const keys = fields.get(input?.op);
    if (!keys || input.v !== 1 || Object.keys(input).length !== keys.length + 2 ||
        !['v', 'op', ...keys].every(k => Object.hasOwn(input, k)) ||
        !keys.every(k => k === 'name' ? typeof input.name === 'string' && input.name.length <= 128 : isId(input[k]))) {
      return { error: 'INVALID' };
    }
    try {
      return await registry[input.op](...keys.map(k => input[k]));
    } catch {
      return { error: 'STORAGE' };
    }
  });
  return () => ipc.removeHandler('fold:registry');
}
