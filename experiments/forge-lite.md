# Forge Lite：让模型只拿到调查需要的证据

基线 `ef7806a`。独立实验，不替换桌面入口，不需要 VCPToolBox、账号或模型密钥。Node >=22.19，首次准备依赖用 `npm ci --ignore-scripts`（需网络或已有缓存，独立测试目录使用，不安装 Electron 二进制）。已有完整开发依赖可跳过安装。

在仓库根目录执行：

```sh
node experiments/forge-compare.mjs
node --test test/forge-lite.test.mjs test/forge-projection.test.mjs
```

第一条使用内存购物车工程。看 13 个调用点里哪些没传 count：cart.js:3、channel4.js:2、channel9.js:2；同名导出不应混入。第二条包含本机回环 HTTP 测试，请允许监听 127.0.0.1；不请求外部模型。预期 5 通过、0 跳过。

## 如何解读

|路径|工具次数|UTF-8 回执字节（含首次提醒）|
|---|---:|---:|
|分别搜索和分析|4|3756|
|组合查询|1|3646|
|已知目标，只查调用关系|1|1508|
|只返回缺字段候选|1|693|

前两行对比等价证据；第三行任务更窄。第四行 `forge_query({symbol:'total',view:'missing'})` 保留相同的异常位置及传入字段，不保留完整证据。81% 是相对第二行的回执字节降幅，不是 Token、费用或模型请求降幅。

## 三个机制如何配合

- Forge：只读 Reader + Acorn，受限查询，不执行模型提供的 JS。分析范围仅覆盖样例中的 JS 导入和解构模式，缺字段只是候选。通知样例覆盖默认值、别名与未知输入。
- VAbility 思路：通过 ability_read 按需拿调查手册。Tavern 思路：首次提示，避免重复。两者都不是原插件移植。
- 本地模拟服务指定 forge_search → ability_read → forge_query，真实 PI 循环负责执行和回传。它证明协议可用，不证明模型会主动选 Query 或提醒能提高正确率。

工程状态只驻留内存；不读取真实工作区、不写工程、不执行 Shell。下一步请评审：是否保留独立 forge_links 和受限 Query 两个入口？在未提示目标函数的相同任务上，分别开关手册、提醒，再比较正确率、工具次数、实测用量和超时。