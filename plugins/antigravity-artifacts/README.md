# Antigravity Artifacts

> **已合并提示**：本插件功能已并入 [Antigravity 工作台（`antigravity-accounts`）](../antigravity-accounts/README.md)，本目录仅作存量安装升级兼容保留。新安装请改用 `antigravity-accounts`；存量用户升级工作台后，可在命令面板选择「在工作台接续此会话的产物面板」并停用本插件，详见[两个合并插件的交接](../../docs/plugin-registry.md#两个合并插件的交接)。

在 Antigravity 会话的「+」菜单选择 **Antigravity 产物**，也可在命令面板搜索 **打开 Antigravity 产物**。可以筛选文件、预览文本和图片、复制 daemon 路径，或把路径插入当前会话的输入框。

需要 Paseo 0.20.0 及以上（App 0.20.0+），以及 Linux daemon。在目标 daemon 上安装。

```sh
paseo plugin install git:ms903/paseo-kit:plugins/antigravity-artifacts
```

产物来自 daemon 用户的 `~/.gemini/antigravity-cli/brain`。如果 daemon 使用 `GEMINI_DIR`，插件从对应目录读取。面板支持当前会话、同一工作区的 Paseo 子代理和 AGY 内部子代理。输入框的附件菜单可搜索其他近期 Antigravity 会话的文本产物。

Markdown 可渲染预览。文本预览上限 256 KiB，并支持复制正文。图片预览上限 2 MB。可以按当前 Agent、子 Agent 或已关联的 swarm worker 筛选。可复制大型图片、文档、音视频的路径，在 Paseo 文件预览中打开。

在 Kit 的 [**Antigravity 工作台**](../antigravity-accounts/README.md) 中统一管理账号、额度、任务与会话产物。

产物面板设计参考 [Kel077/paseo-antigravity-console](https://github.com/Kel077/paseo-antigravity-console/tree/db762dbe295665d70e24d3e00078b29184340c86)。
