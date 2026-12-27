'use strict';
const form = document.querySelector('form');
const submit = form.querySelector('button');
const notice = form.querySelector('[role=status]');
const fields = ['baseUrl', 'modelId', 'contextWindow', 'maxTokens', 'temperature'];
window.modelSettings.load().then(({ config, error }) => {
  if (error) throw Error();
  for (const name of fields) if (config?.[name] != null) form.elements[name].value = config[name];
  submit.disabled = false;
}).catch(() => { notice.textContent = '配置读取失败'; });
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (submit.disabled) return;
  submit.disabled = true;
  const config = {};
  for (const name of fields) {
    const input = form.elements[name];
    config[name] = input.type === 'number' ? input.valueAsNumber : input.value.trim();
  }
  const key = form.elements.key;
  notice.textContent = '等待确认';
  try {
    const pending = window.modelSettings.approve(config, key.value);
    key.value = '';
    const result = await pending;
    notice.textContent = result.error === 'CANCELLED' ? '已取消' : result.enabled ? '已授权' : '授权失败，请检查配置及话题状态';
  } catch { notice.textContent = '设置服务不可用'; }
  finally { key.value = ''; submit.disabled = false; }
});
