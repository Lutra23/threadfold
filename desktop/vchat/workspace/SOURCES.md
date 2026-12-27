# PREVIEW · 本地预览

改编自 [lioensky/VCPChat 及贡献者](https://github.com/lioensky/VCPChat/tree/f8a647e8117dc96237adb28e737eb852a3812d12)，沿用 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)。以下为实读源文件 SHA-256 前 16 位。`main.html` 含本地未提交差异，其他三项在该提交上无工作树差异。

| 原件 | 迁入位置与改动 |
|---|---|
| `main.html` 5e838f10cfeed857 | `../main.html`，提取 attachmentPreviewArea、workspacePickerBtn、vcpSidePane 和标签栏，去掉侧聊、终端和通知入口。 |
| `modules/renderer/attachmentSortable.js` 3516f2531116070a | `../attachments/images.mjs` 保留 reorderArrayByMove，改用前后移按钮，不带 SortableJS 或系统鼠标钩子。 |
| `modules/ui-system/side-pane/side-pane-state.js` d4070f33e9a34377 | `preview.mjs` 改编打开、激活、关闭时先左后右的选择逻辑，单工作区，不跨话题保留。 |
| `styles/ui-system/side-pane-shell.css` 6d3344dc538d6897 | `preview.css` 保留 hidden 开关，改用现有主题与窄屏覆盖布局。 |

仅在 `node scripts/vchat.cjs` 预览。主进程通过文件选择框授权，渲染进程不提供路径。预览 PNG ≤2 MiB、单边 ≤2048、最多八张，生成缩略图后释放解码对象。工作区只列顶层、非点号开头的受支持文本文件；扫描上限 512 项，列出至多 128 项，最多开八页，单文件 ≤128 KiB。不是防御恶意并发替换文件系统的沙箱，请仅选择可信本地目录。换目录、清除或切话题撤销旧文件句柄，切话题也清除缩略图。不会把预览附加到提问。自动检查以临时样例替换系统选择器，其他路径共用；不代替手动测试原生选框。
