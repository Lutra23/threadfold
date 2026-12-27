import { runAgentLoop } from '@earendil-works/pi-agent-core';
import { project } from './context.mjs';
import { offlineProvider } from './provider.mjs';

export async function respond({ history, runId, signal, delta }, provider = offlineProvider) {
  signal.throwIfAborted();
  const { messages, prompt } = project(history, runId);
  const { model, stream } = provider(prompt);
  const result = await runAgentLoop([prompt], { messages, tools: [] }, {
    model, convertToLlm: items => items,
  }, event => {
    const part = event.assistantMessageEvent;
    if (event.type === 'message_update' && part?.type === 'text_delta') delta(part.delta);
  }, signal, stream);
  signal.throwIfAborted();
  const final = result.at(-1);
  if (final?.role !== 'assistant' || final.stopReason !== 'stop' || final.content.some(p => p.type !== 'text')) {
    throw new Error('INCOMPLETE');
  }
  return final.content.map(p => p.text).join('');
}
