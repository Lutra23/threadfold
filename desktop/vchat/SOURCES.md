# Threadfold · SHELL / SEND 交接

`npm start` 使用持久目录；`node scripts/vchat.cjs` 使用临时样例目录，退出清除。二者共用 `desktop/main.cjs` 的 `openWindow`。预览加 `--check --shots <已有目录>` 输出宽窄窗口截图。

基于 #8 的 `foldRegistry`、`registered.mjs` 与会话池接入 #6 侧栏编辑及空助手保护，#7 的[预览界面](workspace/SOURCES.md)使用 #8 的 `foldPreview` 句柄。`scripts/smoke.cjs`、`scripts/preview-smoke.cjs` 分别实测本地目录与预览。

## 当前主窗 · 原版布局迁入和界面去标识

原作 [lioensky/VCPChat 及贡献者](https://github.com/lioensky/VCPChat/tree/f8a647e8117dc96237adb28e737eb852a3812d12)，其覆盖的原作和改编部分按 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) 非商业共享。源为该提交加本地工作副本，并非整个目录与该提交一致。以下 SHA-256 前 16 位按原文件字节计算。

| 上游（工作副本） | 本目录与改动 |
|---|---|
| main.html · 5e838f10cfeed857 | main.html 直接提取顶栏、助手/话题/设置、账户、主区、输入卡；去掉图标商标、源码推广、空态字标和未接服务，改用中性标题与通用头像。不迁移原脚本和 preload。 |
| style.css · 3cfcfcf1cf2f9863；styles/themes.css · 3a9264fbe6c89d4e | 同路径及递归引入的 styles/、assets/。保留原级联和当前主题两张昼夜壁纸；27 套主题 CSS 中其余主题仅配色，不分发其壁纸。去除宣传背景、字标字体及其他外部资源引用，规范行尾。 |
| styles/ui-system/chat-input.css · 1808fab1a0d22a1a；styles/messageRenderer.css · b9d9d5d0b2ba7037 | 同路径。bindings.css、navigation.mjs 和 shell.mjs 对接受限窗口、搜索、主题、真实目录、预览及增量气泡。原应用设置仅接本地外观项。 |

本地图标和字体：[Material Symbols](assets/font/vcp-ui/Material-Symbols-LICENSE)、[Noto Sans SC](assets/font/vcp-ui/Noto-Sans-SC-LICENSE)。vendor/atom-one-*.css 为 highlight.js 样式，见 [BSD 许可](render/vendor/highlight.js.LICENSE)。原交接记录以下保留用于追踪贡献，不代表当前窗口外观。

## 初版上游与改动（历史）

原作 [lioensky/VCPChat 及贡献者](https://github.com/lioensky/VCPChat)，主窗、样式及交互改编沿用 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)。取自本机 VCPChat-NAS 工作副本；[HEAD 7e73ac54](https://github.com/lioensky/VCPChat/tree/7e73ac542b5abd82bbef4b400d0082bccc41406e) **有未提交差异**，以下列出实读文件 SHA-256 前 16 位，不宣称与公开提交逐字一致。RENDER 与第三方库另见[其来源表](render/SOURCES.md)。

| 原件及本地指纹 | 迁入与裁剪 |
|---|---|
| `main.html` d36052779d7754ff，原件 108–119、234–351、422–601 | `main.html` 保留 container、sidebar、原双列表、主区、空态、chatMessages、输入卡与发送按钮；取消插件、系统标题栏、旧脚本及未接服务，桌面双列表同时可见。品牌沿用 Threadfold 折纸，新增静态山海。 |
| `style.css` 3cfcfcf1cf2f9863、`styles/layout.css` 058769eb7195f483、`styles/chat.css` bd3e7555ba3137d0、`styles/compact-sidebar.css` 6d6fcb143e7050e1、`styles/ui-system/index.css` 78b0c90e272d8c57 | `style.css` 裁剪原层顺序、容器和输入卡。窄窗改为可开合侧栏；仅消息挂载点滚动，避免两层滚动。玻璃使用静态渐变，不为气泡启用滤镜。 |
| `styles/themes.css` 299d779760884500、`modules/renderer/mainChatThemeOwner.js` 51de2364dd369152 | `styles/themes.css` 与 `shell.mjs` 保留主题类和语义变量，改为本地深浅配色，无远程主题及全局设置写入。 |
| `modules/itemListManager.js` 465341ca6801a33b、`modules/topicListManager.js` ba5c9d874f3b2407 | `shell.mjs` 将原列表项选择交互改为原生按钮和稳定 scope，不接旧活动订阅。头像为本地装饰，不伪造个人资料。 |
| `modules/renderer/mainChatDraftOwner.js` d513605110f022b3、`mainChatSendOwner.js` 19b58938ba2ffa9f；Threadfold `desktop/page.js` | `composer/send.mjs` 与 `shell.mjs` 按话题维护草稿，仅当前页保留投影；提取原快照读锁与确认语义，按页面代次丢弃旧结果，只订阅 fold 一次。无旧桥、队列或模型输入改写。 |

动效参考 [Math Curve Loaders](https://github.com/Paidax01/math-curve-loaders) 的曲线思路，独立绘制双环三次曲线，仅 CSS 描边偏移，不复制该库的代码或资源。

### Liquid Glass UI · MIT（历史署名）

以下四个 JS 模块已随旧版主窗动效退役，保留来源与许可供历史版本追溯。

[engine.ts · stepSpring](https://github.com/bilalgursen/liquid-glass/blob/2107a389cc0afecacc98e94c3ebb935123eea4d9/src/components/liquid-glass/engine.ts) → `spring.mjs`：保留原阻尼解与吸附阈值，移除类型标注。[physics.ts](https://github.com/bilalgursen/liquid-glass/blob/2107a389cc0afecacc98e94c3ebb935123eea4d9/src/components/liquid-glass/controls/glass/physics.ts) → `press.mjs`：沿用按压和横纵悬停弹簧参数，形变只作用于控件底片。`motion.mjs` 使用本地共享时钟协调选中底片与新消息，不对历史重放或流式每个字符做入场；降级或失焦时清除弹簧。主题用 Chromium 原生视图转场而非每帧重算整页色值。

[Liquid Glass UI](https://liquidglass.onemorethink.dev/) 的 [refractionMap.ts](https://github.com/bilalgursen/liquid-glass/blob/2107a389cc0afecacc98e94c3ebb935123eea4d9/src/components/liquid-glass/controls/glass/refractionMap.ts) → `glass.mjs`：仅移植圆角盒有符号距离、八次衰减与边缘平滑。针对输入框背后的已知光带做正向几何偏折，尺寸变化才重算。配合原生背景磨砂、高光和原有 textarea，不引入 React、WebGL 全页采样、第三方运行时或图像授权。降低动态效果、透明度和强制颜色时显示纯色输入框。

MIT License

Copyright (c) 2026 Bilal Abdullah Gürşen

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

### 控件图标 · Lucide

`panel-left` 随原页迁入。`main.html` 另取 [Lucide 0.468.0](https://github.com/lucide-icons/lucide/tree/0.468.0/icons) 的 `moon.svg`、`sun.svg`、`arrow-up.svg` 和 `square.svg`，合并同样式路径并以 CSS 调整大小、线宽及停止图标填色。中文优先使用系统已安装的苹方、思源黑体或 Noto Sans CJK，未分发这些字体。

ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

Feather sidebar · The MIT License (MIT)

Copyright (c) 2013-present Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
