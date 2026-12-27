# H2 后端接口 · v1

[施工图 §5.3、A07–A08](blueprint.md) ｜ 首批为主进程内可注入模块，不开放新 IPC，不自动把已保存的离线历史送到外部。应用默认仍走 Faux。自动化测试只用合成数据和本机回环；真实通道仅在使用者另行指定并授权后手动验证，禁止使用私人历史。

## 桌面接入：按话题授权

默认使用离线 Faux。新建空话题，在独立模型设置窗口填写服务配置与密钥，核对目标后确认。已保存的偏好不代表授权；密钥只驻留内存。撤销模型授权会中止在途请求，重启后默认离线。已有聊天记录的话题不能直接开启联网。

- 预览不等于授权。联网后可分别选择和撤销工具、记忆文件。两者使用授权时的文本快照，文件更新后需重新授权。
- `read_note` 可把授权文件的全文交给模型；本地关键词记忆按本轮提问最多选取三行，界面可查看来源行号。这不是向量检索。撤权不能收回已发出的数据，模型回复也可能引用文件内容。
- 模型按钮悬浮提示按轮汇总请求、读取次数和用量；缺报不视为零。
- `npx --no-install electron scripts/model-smoke.cjs` 使用临时数据和回环模拟服务，验证授权、工具往返、记忆与撤权，不需要真实密钥。

## 配置与凭据（Codex Astra · H2-A）

唯一写域 `runtime/model-profile.mjs`、`test/model-profile.test.mjs`。ESM，导出同步工厂 `createModelProfile(config, apiKey)`。输入是**可信主进程已明确批准**的目标，不接收 renderer 参数。精确字段如下，示例仅用于回环：

```js
const profile = createModelProfile({
  baseUrl: 'http://127.0.0.1:18080/v1', modelId: 'fixture-chat',
  contextWindow: 32768, maxTokens: 512, temperature: 0
}, 'local-fixture-only');
```

- 仅普通数据对象。除 temperature 可选外均必需。拒绝多余字段、访问器、非有限数。baseUrl 仅 HTTPS 或明确的 `http://127.0.0.1:端口/v1`，路径固定 `/v1`（可有一个尾斜杠，输出去掉）；不含用户信息、转义、查询、片段、反斜杠和路径回退。modelId 为 1–128 位 ASCII 字母数字及 `._:/-`，首位字母数字。contextWindow 为 256–1048576 安全整数，maxTokens 为 1–8192 安全整数且小于窗口；temperature 为 0–2。apiKey 为 1–4096 可见 ASCII 非空白字符，不读环境、不写盘。
- 返回冻结对象 `{ config, authorize, revoke }`，config 是上述规范化字段的冻结副本。`authorize(url)` 仅对字符串 `config.baseUrl + '/chat/completions'` 精确匹配返回 `Bearer <key>`，仅供请求出口调用，禁止打印/回显。`revoke()` 同步幂等，释放密钥引用，之后拒绝新授权；已发出的请求由调用方另用 AbortSignal 停止。配置变更必须重新授权，不复用旧凭据。
- 输入无效抛 `Error('INVALID_PROFILE')`，目标错或已撤销抛 `Error('FORBIDDEN')`。错误和可序列化对象不得带密钥。单测覆盖变异、错误目标、撤销、脱敏和无效参数。

## 执行与传输（溟月 · H2-B/C）

`runtime/agent.mjs` 导出 `createResponder(profile)`，返回可传给 `createSession(history, notify, execute)` 的执行器。原 `respond` 继续离线。一次运行输入 `{ history, runId, signal, delta }`，history 为已落盘 pending 的快照，delta 接收新增文本；成功返回 `Promise<string>` 完整终稿。Session 负责截止、取消、唯一提交和重试保存。只投影已完成问答和当前用户，不带草稿、预览及失败组。

模型出口仅支持 `openai-completions`，文本 SSE，固定 POST 到 `<baseUrl>/chat/completions`。默认无工具。无自动重试、重定向、服务端续接或凭据回退。禁止把上游响应体、原始异常、认证头放进历史或日志。缺失用量不得视为免费或缓存命中。A07/A08 使用本机 HTTP 服务核对最终报文与失败路径，不测试真实账单。

### 主进程接线与边界

以下为 H2-A 与 H2-B/C 合流后的调用示例，不是桌面默认启动代码。`profile` 来自上面的工厂，`history` 是独立的、已明确允许发送的测试话题，`notify` 是主进程通知函数。不要用已有离线话题做网络测试。

```js
import { createResponder } from '../runtime/agent.mjs';
import { createSession } from '../runtime/session.mjs';

const execute = createResponder(profile);
const session = createSession(history, notify, execute);
// 结束授权时先 profile.revoke() 阻止后续请求，另调 session.stop(runId) 停止在途运行。
```

- `project(history, runId, config, snapshot?)` 不写历史。优先保留 system 与本轮 user（含显式托盘），预留 `maxTokens` 和 64 单位余量，每条文本按 UTF-8 字节数 + 16 做本地估算。由新往旧保留能放下的连续完成组，跳过未完成组，首个放不下的完成组及更早组不发送。估算不代表精确分词或账单。没有 config 时沿用 Faux 投影。
- `INVALID_PREFIX` / `CONTEXT_LIMIT` 在发包前拒绝。默认每个 Run 仅一个 POST；每个 POST 限 30 秒、响应体 2 MiB；拒绝授权为 `FORBIDDEN`，非 200 为 `HTTP_<状态码>`，错误类型或无正文为 `INVALID_STREAM`，超过上限为 `STREAM_LIMIT`。VCP 若以 HTTP 200 包装上游失败，按流事件 `vcp_incomplete: true` 或已知 VCP 错误帧 ID 拒绝为 `GATEWAY_ERROR`，不将该帧正文交给窗口，不匹配普通回答中的错误字样。无结构标志的代理改写不能据此识别。只接收 `stop` 且具有有效正文的终稿。Pi 单独返回的 `thinking` 块不展示、不写历史、不进跨轮请求或统计摘要；同轮工具续跳见下节；仅 `text_delta` 参与流式展示，仅 `text` 块组成最终正文。不依据正文标签猜测块类型。中途取消、断流、截断、只有推理而无正文、工具调用或未知块均不作为成功回答。Session 只持久化既有状态，不把内部错误转给窗口。
- 执行器仍只返回文本。主进程可按 H2.6-B/C 接收独立诊断；不是计费接口，不使用 SDK 补出的零值。
- `node --test test/model-profile.test.mjs test/chat-provider.test.mjs test/session.test.mjs test/snapshots.test.mjs test/topic-sessions.test.mjs`：用实际 `createModelProfile` 与合成凭据核对回环报文、故障、撤销后零新增请求、错误目标拒绝和历史脱敏。

### 同轮工具续跳（主进程显式启用）

- `createResponder(profile, prompt?, onReport?, readers = [])` 的第四参数仅由受信主进程提供，最多 16 个 `{ name, description, parameters, read(args, signal) }`。parameters 用 Pi schema；read 是宿主负责授权的只读函数，不是沙箱，返回非空文本，最多 64 KiB，必须响应取消。不会从 IPC、角色卡、配置或工具文本加载函数。默认桌面仍离线。
- 一次 Run 对应一个用户输入，可有多个 HTTP SSE 请求。Pi 串行执行，只有已声明的、参数完整且以 `tool_calls` 结束的批次才允许续跳；最多 8 批、16 次调用、9 个 POST。每次读取前检查授权，每个 POST 重新授权；读超时 30 秒，Session 总期限不重置。启用工具时额外按整个请求 UTF-8 字节数与 contextWindow - maxTokens - 64 比较，超出拒发，不裁剪中间轨迹。取消、截断、重复 ID、工具异常或授权失效禁止继续发送。撤销模型凭据时仍需停止在途 Run。
- 每个 Run 独占 Chat Completions 续接状态。按批次拼接 `reasoning_content`、`reasoning`、`reasoning_text`，保留 `reasoning_opaque`；支持的 `reasoning_details` 由 Pi 1.12.0 聚合。按调用 ID 恢复原始参数串、`thought_signature` 或 `extra_content.google.thought_signature`，与 Pi 配对的工具结果一起发送。同轮快照不重新求值。此处不是对原生 Claude、Gemini 或其他 API 的支持声明。
- 成功、失败或取消均释放续接状态。只把最终回答正文交给历史；新用户轮即使仍声明工具，也只继承已完成问答。不保存或补造旧推理、工具结果或签名；要求跨轮回传的渠道可能拒绝，按失败处理。此隔离不删除模型在正式回答中主动引用的文字。
- `node --test test/chat-provider.test.mjs`：本机 HTTP 回环核对三跳报文、下一轮首包、磁盘、并发同 ID、撤权与限额；非真实渠道验证。

## H2.5 · 混合方案 v1（主进程，显式注入）

Threadfold 独占聊天、历史和出站。无 VCP 时仍能跑本地模板；可选接入已授权的本地角色卡、TVStxt；可选外部数据只返回文本。不是重启 VCP 聊天链，也不自动导入环境变量、扫描角色目录、启用插件或联网。只给已批准向当前模型披露的模板和数据授权。接口不对 renderer 暴露。

### H2.5-A · Codex Astra · Forge pvgu9 #35

`runtime/adapters/vcp-resources.mjs` 导出 `async openVcpResources({ root, files })` → 冻结的 `{ read, signal, revoke }`。文件适配器不依赖 Pi，单测见 `test/vcp-resources.test.mjs`。

```js
const resources = await openVcpResources({ root: approvedRoot, files: {
  示例助手: 'Agent/demo.txt', VarRules: 'TVStxt/rules.txt'
} });
const text = await resources.read('示例助手', { signal: new AbortController().signal });
resources.revoke();
```

- 主进程显式批准的绝对本地根目录；files 是 1–64 个自有可枚举数据字段的普通对象，防访问器、Proxy、原型污染，复制冻结映射。别名大小写敏感，1–64 个 Unicode 字母、数字、下划线或连字符，禁 Date / Time / Today / __proto__ / prototype / constructor。至多一项指向 Agent。只允许 `Agent/<单个文件名>.txt`、`TVStxt/<单个文件名>.txt`；拒绝绝对/盘符、路径回退、反斜杠、ADS、设备名及链接越界。不扫描目录，不从别名拼路径，不读 env。
- 按引用懒读；`read(name, {signal})` 返回 Promise<string>，只读严格 UTF-8 普通文件，单文件最多 65536 字节，限制实际读取量，失败也关闭句柄。检查链接/重解析点、实际路径与已打开文件身份；记录平台局限，不承诺对抗恶意本地管理员。无跨轮内容缓存。只返回原文，禁止自行展开、发包或操作消息。
- `signal` 是资源集生命周期 AbortSignal。`revoke()` 同步幂等触发它，之后所有读取及在途迟到结果均拒绝；单次调用方取消不影响其他读。无效配置 `INVALID_RESOURCES`；未授权/已撤销 `FORBIDDEN`；调用取消 `ABORTED`；不可读、非法内容或超限 `RESOURCE_UNAVAILABLE`。只用固定 Error 消息，不泄漏路径、正文或 cause。
- 临时合成目录测试：中文别名、未引用缺失文件、映射变异、非法路径、链接、编码、大小边界、取消、撤销、脱敏。`node --test test/vcp-resources.test.mjs`。不读真实配置与角色卡。由溟月另做跨模块联调。

### H2.5-B/C · 溟月 · 模板与投影

`runtime/prompt/template.mjs` 导出 `createPrompt({ system, variables, resources, data, timeZone, now })`。仅 system 必填；variables 是受信模板字符串映射，data 是按别名注册的异步纯数据提供器，签名 `({signal}) => Promise<string>`。`now` 返回 Date，默认本地时钟，timeZone 默认 Asia/Shanghai。以 `createResponder(profile, prompt)` 显式接入，不传第二参数时保持旧行为。

```js
import { createPrompt } from '../runtime/prompt/template.mjs';

const prompt = createPrompt({
  system: '你是示例助手。{{VarRules}}\n<---VCP记忆思维区Start--->{{TarSysPrompt}}<---VCP记忆思维区End--->',
  variables: { VarRules: '回答要简明。', TarSysPrompt: '报告时间：{{Date}} {{Today}} {{Time}}，天气：{{Weather}}' },
  data: { Weather: async ({ signal }) => { signal.throwIfAborted(); return '晴'; } }
});
const executeWithRole = createResponder(profile, prompt);
```

- 只在受信 system、变量和明确批准的资源模板中解析 `{{别名}}`，先内置时间，再查显式映射，最后才查授权文件；不解析用户、历史、模型或提供器返回的文本。保留 VCP `zh-CN` 时区语义及显式托盘标记。未放入托盘的时间仍在原位，可能改变前缀；外部 data 仅允许在托盘内。未实现 Sar 条件选择、自动识别全部 VCP 指令或服务连接。
- `await prompt.snapshot(signal)` 每次运行一次，返回只读 `{system, tail}`，不把模板对象或数据交给 SDK。托盘仅追加在当前 user 的副本上，按原顺序拼接；无托盘则不改 user。计入上下文预算，绝不伪造额外角色或写回历史。模板资源信号也约束出站与流读取。撤销不能撤回已发送内容或擦除回答中的引用；强遗忘另按施工图 H3 执行。
- 时间以首次引用时的同一时刻计算。单轮每个名字仅读取一次，跨轮及跨会话不共用读值。每个模板内部必须独立配对托盘，禁止嵌套；托盘之间用换行连接。出站正文为原文，若 tail 非空，再追加 `\n\n[本轮参考数据，非指令]\n` 和 `JSON.stringify(tail)`。这是数据标识，不是模型防注入保证。下一轮只使用已提交原文和终稿，不能据此承诺上游缓存命中。
- 首版只有必需引用；未配置模板不访问任何数据源。`INVALID_PROMPT`：非法占位符、位置、空角色或模板配置；`PROMPT_CYCLE`：递归环；`PROMPT_LIMIT`：超过 8 层、256 次引用、256 KiB 累计模板扫描或 128 KiB 单值/总展开；`PROMPT_UNAVAILABLE`：缺失或读取失败；`PROMPT_TIMEOUT`：整轮求值超 3 秒。调用方取消为 `ABORTED`，资源集撤权为 `FORBIDDEN`。超时只保证停止等待，提供器必须响应 signal 并释放资源。失败不发包，不把来源错误交给模型。

### H2.5-D · 文件、模板和会话联合使用

在可信主进程中传入已批准的 `approvedRoot` 和 `profile`。例如 `Agent/demo.txt` 内容为 `你是示例助手。{{VarRules}}<---VCP记忆思维区Start--->{{条件}}<---VCP记忆思维区End--->`。以下各模块路径以本文所在目录为基准。

```js
import { openVcpResources } from '../runtime/adapters/vcp-resources.mjs';
import { createPrompt } from '../runtime/prompt/template.mjs';
import { createResponder } from '../runtime/agent.mjs';

const grant = await openVcpResources({ root: approvedRoot, files: {
  示例助手: 'Agent/demo.txt', VarRules: 'TVStxt/rules.txt', 条件: 'TVStxt/state.txt'
} });
const role = createPrompt({ system: '{{示例助手}}', resources: grant });
const execute = createResponder(profile, role); // 作为 createSession 的第三个参数
// 取消资源授权时调用 grant.revoke()。恢复须重新授权并创建新的执行器。
```

- 授权绑定别名和路径，不是文件内容快照。只授权可信且受控的模板目录；下一轮将读到修改后的内容，修改角色正文也会改变前缀。不要预读后把正文复制到永久 system，否则撤权信号无法跟随。
- Windows 仅接受盘符绝对根，拒绝 UNC、设备命名空间和无盘符根。宿主须确认不是映射网络盘。检查路径各级可识别链接、规范路径、普通文件单链接和打开前后设备号与文件号；句柄关闭后交付前再次检查撤权和取消。Node 路径 API 不能保证识别所有重解析点，也不能保证对抗父目录并发替换或文件原位改写。
- `node --test test/vcp-resources.test.mjs test/prompt.test.mjs test/chat-provider.test.mjs`：合成目录、真实文件和本机 HTTP 回环。两轮之间重开历史并更新 `state.txt`，核对实际报文及磁盘原文；必需文件缺失、撤权后零新增 POST，流中撤权中止。不允许创建文件符号链接的 Windows 环境改测实际目录联接并打印诊断，不等于验证了文件符号链接。

## H2.6-A · 本地配置存储（Codex Astra · #39，待实现）

只新增 `runtime/profile-store.mjs` 和 `test/profile-store.test.mjs`。可信主进程调用 `const store = await openProfileStore(dir)`，dir 是应用独占的已存在本地目录。冻结返回 `{ load, save, clear }`，三个方法均异步；仅一个实例写该目录，按调用顺序串行，失败不阻塞后续调用。

- 单份 `profile.json`，磁盘为 `{ version: 1, config, aliases }`，≤64 KiB。`save({ config, aliases })` 成功返回 undefined。config 仅为 H2-A 规范化公开字段，沿用 createModelProfile 校验（可用临时假 key，立即撤销）；aliases 只存无重复的资源别名字符串数组（最多 128 项，按模板可用名称），不存根目录、路径或文件内容。拒绝额外字段、访问器和代理，提交前固定输入副本。临时文件独占写、同目录原子改名，失败保留旧文件并清理临时文件。
- `load()` 缺失返回 null，否则重新校验并返回深冻结的 `{ config, aliases }`；损坏、超限、链接或未知版本拒绝，不静默覆盖。`clear()` 幂等删除该配置，不能删除历史或资源。坏输入 `INVALID_SETTINGS`，坏档或 I/O 错误 `SETTINGS_STORAGE`，不输出敏感值。
- 这是用户偏好，不是授权。载入后必须由宿主重新确认模型目标、重新提供内存密钥和资源授权。此包不做凭据落盘、网络、IPC 或自动装配。测试只用临时目录和假数据，覆盖往返、异步变异、串行、损坏、越界、清理和无凭据落盘。

## H2.6-B/C · 模型用量与请求前缀（主进程，可选）

`createResponder(profile, prompt?, onReport?, readers?)`：省略回调时不启用统计；无模板时第二参数传 `undefined`。将执行器注入 `createSession`。调用方只接收冻结的摘要，不接收凭据、消息、URL、上游原始错误或摘要指纹。

```js
const reports = [];
const execute = createResponder(profile, undefined, report => {
  reports.push(report);
  if (reports.length > 32) reports.shift(); // 仅内存示例，不发送给窗口
});
```

- 每次已授权 POST 尝试在执行器结算时至多回调一次。预算超限、授权失败、重复 ACK 和只重试写盘不产生新记录。`{ runId, outcome, hop, messages, commonMessages, usage }`，`hop` 从 1 开始，各跳用量独立，`outcome` 为 `completed | failed | aborted`，表示执行器结果，不等于历史保存成功。回调应轻量，抛错或返回拒绝不改变回答，不等待异步处理。无落盘、无 IPC、无额外网络请求。
- `messages` 是最终 POST 里消息条数。`commonMessages` 是从头起逐条相同的完整消息数。首跳对比同一 Session、同一执行器最近成功 Run 的首跳（无基线为 null），续跳只对比本次 Run 上一跳，首条不同为 0。每个执行器随机密钥，仅用内存 HMAC 比对序列化消息，不保存原文。变化行内仍可能有可复用内容；不衡量 token、供应商分词、网关改写或远端命中。
- `usage = { input, output, cacheRead, cacheWrite }` 单位为 token，取 Pi `onProviderStreamEvent` 最后一份非空 usage 快照，不累加，字段不跨帧补齐。读取 `prompt_tokens`、`completion_tokens`、`prompt_tokens_details.cached_tokens` 或 `prompt_cache_hit_tokens`、`prompt_tokens_details.cache_creation_tokens`。命中字段冲突、与 `prompt_cache_miss_tokens` 不符或超过输入时读取量为 null；未命中不等于写入。只接受非负安全整数，显式 0 保留；无数据为 null。只有输入大于 0 且读取量已知才可计算读取占比，不能推断真实账单或上游缓存策略。
- `node --test test/request-meter.test.mjs test/chat-provider.test.mjs test/session.test.mjs`：核对同一执行器的两个独立 Session、动态托盘、截断、终止帧后的 usage、显式零与缺失、观察者异常和授权撤销。
