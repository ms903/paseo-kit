# 更新记录

## Token Usage 0.6.0

Antigravity Orchestrator 按每次生成的实际模型分别累计用量和估算费用。修复把模型枚举计入输入 token、跳过超过 1 MB 的有效记录及重复响应计数的问题，并补齐新版记录的步骤关联。旧汇总自动重建，未知价格显示横线。ccusage 运行时升级至 20.1.2，插件 SDK 和主机验证更新到 Paseo 0.19.1。

## 文件下载 0.2.1

修复 iOS、Android 原生客户端启用文件下载时出现「contribution must return a cleanup function」、下载记录面板随之加载失败的问题。插件注册表改为按标签核对正式 Release，避免 GitHub 列表延迟时把更新入口指回旧版。

## 用量图表、传输列表与会话搜索

- Token Usage 0.5.0 的模型排行随费用或 token 口径排序；查看过去的月份时，趋势止于所选账期。桌面悬停或键盘聚焦历史柱、手机轻点，即可查看精确读数。
- 主机监控 0.2.0 将下载与上传放在同一刻度上下对照，并修复较慢采样时的零值误报。Antigravity 工作台 0.8.0 按模型池列出各个额度窗口，选账号时能直接查看对应模型的额度。
- 会话管理 0.4.0 和独立 Tab Recovery 0.2.0 都可按名称、模型和服务商搜索已关闭会话。文件下载 0.2.0 将活动下载和历史分组；Media Studio 0.2.0 可展开完整传输队列，找回早先任务的续传入口。
- LaTeX Companion 1.1.3 的设置预览会随表格开关显示排版结果或原始公式。

## 子会话状态、账号继承与九个插件界面

会话管理 0.3.2 实时汇总跨工作区子会话，父工作区在「会话管理」视图显示蓝圈，默认侧栏显示运行数量。Antigravity 子会话继承父会话正在使用的账号，显式指定的账号优先。独立会话继续采用原来的默认选择。

9 个插件分别发布界面更新。Antigravity 工作台 0.7.1 将每个账号的额度、套餐查询和等待时限分开。慢账号在原生「使用情况」里可先显示带原采集时间的读数，其他账号可以独立刷新。会话列表、指标卡、媒体批注和公式预览的变化见[插件界面对照](docs/plugin-interfaces.md)。

## Token Usage 0.4.0

会话用量移植 Tremor Blocks 的指标卡、状态列表和变化徽章。首 token 延迟与输出速度并排展示，可在输入栏固定首 token。新增会话及本机 Agent 活动列表、思考和执行模式，以及同机同模型过去 14 天的性能对照。AGY 还可读取已有请求的首 token、解码、思考和缓存数据。[指标与来源](plugins/ccusage-stats/README.md#会话性能)

## Antigravity 工作台 0.7.0

AGY 的 ACP 表单交由 Paseo 0.18.2 的原生提问卡处理。移除工作台的问答卡、回显折叠和代发消息 RPC。工作台继续提供任务清单、工具摘要、账号、额度和产物。[原生提问](https://github.com/getpaseo/paseo/pull/11135)

## 会话管理 0.3.1

工作区标题下的子 Agent 数量改用 Paseo 原生蓝色机器人徽章，与 Antigravity Console 的样式一致。开启心跳时，旁边另有绿色波形。默认侧栏、自定义侧栏和设置预览共用这套显示。

## Antigravity 工作台 0.6.0

账号插件集成会话产物面板、附件搜索和独立开关。已打开的旧面板可从同一 Agent 的命令面板接续。Kit 注册表按功能分组，保留两项独立插件的固定来源。

## 会话管理 0.3.0

集成原 tab-recovery 的归档恢复、历史上限和入口开关，保留旧安装并避免双入口。

## 会话管理 0.2.0

侧栏按 Agent 合并运行状态与心跳。新增跨平台的工作区侧栏视图，字号、间距、排序和显示字段按设备保存。

## Antigravity 账号 0.5.0、Token Usage 0.3.1 与 Antigravity 产物 0.2.1

- 新登录的账号自动读取实时套餐额度，并与原生「使用情况」共享。账号设置和快捷额度面板改用按模型池分组的卡片。
- 恢复按策略选账号、低额度换号、失败续跑、单独退出登录、查看及回收文件。Orchestrator 支持全局设置和每个账号的覆盖。
- Token Usage 补上可排序的按账号汇总、子代理归属链和逐模型价格设置。
- 产物支持按归属筛选、Markdown 预览、复制正文与关联 swarm worker。[逐项验证](docs/antigravity-parity.md)

## Token Usage 0.2.0 与 Antigravity Artifacts 0.1.0

- Token Usage 新增总量、估算费用、输出量和缓存命中率的可切换趋势图。用量日历和可搜索的模型表跟随 Agent 来源筛选。Total 支持按会话累计 token 用量排名。
- 趋势图采用柔和的蓝、琥珀、青绿和灰紫分类色，适配浅色和深色主题。柱形间距、网格线和选中标记也一并调整。
- Antigravity Artifacts 在 Linux daemon 上为当前会话及可验证的直接 Paseo 子 Agent 提供只读产物面板。面板支持文本和图片预览，以及复制或插入产物路径。
- Kit 中的新增插件无需额外额度行。现有 Antigravity Console 可在 Paseo 的侧栏底部设置中关闭 5H／7D 行。

## Token Usage 0.1.1

新增按 Agent 来源筛选总报表。可单独查看 Codex、OpenCode 等来源的日、周、月和总计，费用、历史图、模型明细和会话列表同步筛选。

## 会话速度与插件设置

| 插件 | 版本 | 更新 |
| --- | --- | --- |
| ccusage-stats | 0.1.0 | 在会话的 Token Usage 弹窗及历史详情内查看输出速度，区分实际用量和估算。可关闭速度显示，或调整实时窗口。 |
| heartbeat-status | 0.1.1 | 会话标签及空闲工作区状态点使用 Carbon 青绿细线时钟，长针连续匀速转动。新增颜色、动画设置，遵循系统“减少动态效果”。 |
| host-monitor | 0.1.0 | 在设置中选择侧栏指标与刷新间隔，全部隐藏时停止侧栏采样。 |
| tab-recovery | 0.1.1 | 选择每个工作区列出的已关闭 agent 数量。 |
| file-download | 0.1.1 | 可独立关闭 Ctrl+S 或 Cmd+S 下载快捷键。 |
| media-studio | 0.1.1 | 输入框媒体提示实时响应主机设置。 |
| paseo-latex-companion | 1.1.0 | 可在当前客户端调整公式字号和表格公式排版。兼容官方 Better Paseo 1.7.0。 |

## Heartbeat Status 0.1.0

新增独立插件，在网页和桌面端的 agent 标签、工作区侧栏标出启用中的心跳。子 agent 和更深层后代的心跳也会标记父会话。需要 Paseo 0.18.1 或更高版本。[安装和使用](plugins/heartbeat-status)

## Paseo 0.18.1 维护版

| 插件 | 版本 | 变化 |
| --- | --- | --- |
| tab-recovery | 0.1.0 | 新版主机直接调用 daemon 恢复归档会话，旧版主机沿用 CLI。并发恢复、缓存以及打开标签时的导航都按主机和工作区区分。 |
| media-studio | 0.1.0 | 关闭输入框媒体提示后停止其目录扫描；启用时分批查询，覆盖超过 200 个目录的主机。重载可交接正在上传和排队的文件，并按主机隔离上传任务和播放位置。可识别 Windows 的 FFmpeg 可执行文件、盘符和 UNC 路径。 |
| file-download | 0.1.0 | 下载快捷键识别当前浏览器窗口中的预览并校验主机归属，支持 Windows 文件名和大量工作区中的相对路径。分块传输期间检测文件变化，避免拼接出混合内容。 |

六个插件保留原安装地址。使用 Paseo SDK 的五个插件均已更新开发依赖至 0.18.1。LaTeX Companion 继续分发原有 1.0.0 构建，新增构建一致性检查。

已在 Linux 上用真实 daemon 验证六个插件可加载。另在 Paseo 0.11.1、0.15.0 和 0.18.1 验证了主机监控数据与 ccusage 会话统计。维护步骤和回归入口见[维护指南](docs/maintenance.md)。

## LaTeX Companion 1.0.0

首次独立发布，用于 Better Paseo 接管的 Markdown 正文和表格。插件自带 KaTeX 和字体。[版本与下载](https://github.com/ms903/paseo-kit/releases/tag/paseo-latex-companion-v1.0.0)

[早期修复记录](docs/history/fixes.zh-CN.md)
