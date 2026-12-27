import { createModelProfile } from '../runtime/model-profile.mjs';

// Called only by the dedicated settings window; never forward chat IPC here.
export function modelAccess({ win, dialog, store, topics, grants }) {
  let pending;
  function revoke(scope) {
    if (pending?.scope === scope) pending.cancelled = true;
    grants.revoke(scope);
  }
  function clear() {
    if (pending) pending.cancelled = true;
    grants.clear();
  }
  async function approve(scope, config, key) {
    if (pending) return { error: 'BUSY' };
    const session = topics.get(scope);
    if (!session) return { error: 'FORBIDDEN' };
    const ticket = pending = { scope };
    let profile;
    try {
      const eligible = () => !ticket.cancelled && !win.isDestroyed() && topics.get(scope) === session &&
        !grants.enabled(scope) && session.snapshot().turns.length === 0;
      if (!eligible()) return { error: 'NEW_TOPIC_REQUIRED' };
      profile = createModelProfile(config, key);
      key = undefined;
      const { baseUrl, modelId } = profile.config;
      const saved = await store.load();
      if (!eligible()) return { error: 'CANCELLED' };
      const { response } = await dialog.showMessageBox(win, {
        type: 'question', buttons: ['取消', '授权此话题'], defaultId: 0, cancelId: 0,
        message: '允许将此话题的新消息和后续对话历史发送给模型？',
        detail: `话题：${scope}\n服务：${baseUrl}\n模型：${modelId}\n仅保存模型设置，不保存密钥。撤销不能收回已发送的内容。`,
      });
      if (response !== 1 || !eligible()) return { error: 'CANCELLED' };
      await store.save({ config: profile.config, aliases: saved?.aliases ?? [] });
      if (!eligible()) return { error: 'CANCELLED' };
      grants.enable(scope, profile);
      profile = undefined;
      return { enabled: true };
    } catch {
      return { error: profile ? 'UNAVAILABLE' : 'INVALID_PROFILE' };
    } finally {
      profile?.revoke();
      pending = undefined;
    }
  }
  return { approve, revoke, clear };
}
