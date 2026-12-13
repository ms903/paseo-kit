# LaTeX Math Companion

在 Paseo 网页版与桌面端自动排版行内和块级 LaTeX 数学公式。**Paseo `0.20+` 已原生内置 KaTeX 数学公式渲染**；在 `0.20+` 环境下，本插件会自动避让宿主生成的 `[data-math-source]` 与 `[role="math"]` 原生数学节点（含 KaTeX 懒加载前的过渡文本节点），避免与 React DOM 发生冲突，同时继续兜底旧版宿主（`0.14–0.19`）与未被原生接管的边缘场景。KaTeX 和字体已内联打包，公式在当前客户端本地排版。

## 从 GitHub 安装

在 Paseo 守护进程所在的机器上运行以下命令，也可以在 **设置 → 插件 → 插件来源** 填入相同的 Git 来源。

```sh
paseo plugin install git:ms903/paseo-kit:plugins/paseo-latex-companion
```

安装后启用 **LaTeX Math Companion（LaTeX 数学公式排版）** 即可直接生效，不再强依赖安装 Better Paseo 或开启其 Markdown 接管开关；若同时启用官方 **Better Paseo**，双方也会自动协同工作。

![Paseo 与 Better Paseo 中的嵌套列表、粗体和独立公式](preview.png)

## 公式显示设置

打开 **设置 → 当前主机 → 插件 → LaTeX Math Companion**。预览区同时显示独立公式和一个表格单元格，可直接对照两项设置的效果。公式字号可选 100%、110%、125% 和 150%，默认 100%。关闭 **排版表格中的公式** 会恢复原生及 Better Paseo 的原始表格文本，正文里的公式继续排版。

这两个阅读偏好保存在当前浏览器或桌面客户端，同一客户端打开的其他标签页也会更新。不同设备可以使用各自的字号。

## 使用 ZIP 安装

下载预构建的 [LaTeX Companion 1.2.1 ZIP](https://github.com/ms903/paseo-kit/releases/download/paseo-latex-companion-v1.2.1/Paseo-LaTeX-Companion-1.2.1.zip)。

1. 将 ZIP 解压到运行 **Paseo 守护进程** 的机器上，保留解压目录。如果连接的是 WSL 或远程主机，请使用那台主机上的目录。
2. 在该主机的 **设置 → 插件 → 插件来源** 中填入包含 `paseo-plugin.json` 的目录绝对路径，点击安装。也可在终端执行 `paseo plugin install "目录的绝对路径"`。预构建包可以直接安装，无需运行 npm。
3. 启用 **LaTeX Math Companion**（如此前启用过旧替代版 **Better Paseo LaTeX**，请停用那个替代版）。是否同时启用官方 **Better Paseo** 或开启其 Markdown 接管开关均可正常排版公式。

打开任意助手回复、思考摘要或 `<Markdown>` 面板即可查看。支持：
- 行内公式 `$…$`、`\(…\)` 与块级公式 `$$…$$`、`\[…\]`；
- 段落或有序/无序列表项内与正文混排的多行 `$$…$$` / `\[…\]`；
- Paseo 原生 Markdown 渲染器下因成对下标 `_` 被解析为 `<em>` 时的自动还原，以及表格中绝对值竖线（如 `$\eta\lambda_E \ge |X_E^\top r_K|_\infty/n$`）的完整列恢复；
- 严格跳过用户输入气泡、输入框、代码块、行内代码、流式输出中的半截块以及 `$0.10` 等货币金额。

## 兼容范围

本插件用于 Paseo 网页端和使用网页渲染的桌面端，采用双引擎自适应渲染：
- **Paseo `0.20+` 原生 KaTeX 避让**：Paseo `0.20+` 与新版 Better Paseo 已内置 KaTeX 渲染；本插件会自动跳过所有 `[data-math-source]` 与 `[role="math"]` 原生数学节点（即使在宿主动态加载 `katex` 资源前的瞬间也不会改写文本节点），实现零冲突共存；
- **Better Paseo 模式**：支持助手回复、思考摘要、子代理/工具卡片与表格公式排版；
- **旧版 Paseo 原生与 `<Markdown>` 面板模式**：在 Paseo `<0.20`、未安装 Better Paseo、关闭其 Markdown 接管以及未被原生委托的边缘场景中直接排版公式，未受损的文本节点原地替换以保留原生文件链接交互。

原生 iOS 和 Android 客户端保持空安全入口，不访问任何浏览器 DOM 全局对象。所有渲染仅以非破坏镜像方式附加，停用本插件或关闭表格公式开关即可无损恢复原始 DOM。

[Better Paseo 上游讨论](https://github.com/RoundRedDot/better-paseo/issues/24) · [Paseo 插件文档](https://paseo.sh/docs/plugins)

## 从源码构建

源码位于 `client/`，发布入口为自包含的 `index.client.ts`。在 Node.js 24 下运行 `npm ci`、`npm test` 和 `npm run build` 即可重新生成入口。第三方字体与代码许可证位于 `licenses/`。
