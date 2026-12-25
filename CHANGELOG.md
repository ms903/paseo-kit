# 更新记录

## 2026-12-25 Antigravity 工作台 0.11.5 与 Token Usage 0.10.2 联合更新（子代理完整轨迹与全链路用量统计）

- **Antigravity 工作台 (`antigravity-accounts`) 0.11.5 — 子代理轨迹按需加载与长工具输出展开**：
  - `subagents.read` 默认首屏保持 `512 KiB / 120 条` 轻量读取并与旧对端 100% 兼容，新增可选 `maxEntries`（`120..2000`）、`maxBytes`（`512 KiB..16 MiB`）与 `fullToolOutput` 参数以及覆盖度元数据（`totalEntries`、`byteTruncated`、`entryTruncated`、`transcriptBytes`、`loadedBytes`、`canLoadMore`）；对齐 `reply` 与 `finalReply` 的 `32 KiB` UTF-8 切片防止长结项回复重复渲染，所有字符与字节截断均保证不劈开 UTF-16 代理对，并施加 `4 MiB` 单次响应文本总预算保护（从旧到新裁剪超长正文、不丢弃条目并标记 `outputTruncated`），同时完整保留 `O_NOFOLLOW`、`nlink === 1` 与跨会话归属校验。
  - 子代理详情面板在轨迹截断时展示精确条数或字节覆盖范围，提供适配手机窄屏换行的「加载更早记录」（渐进扩窗 `120 -> 360 -> 840 -> 2000` / `512 KiB -> 4 MiB -> 16 MiB`）与一键「加载全部轨迹」按钮，展开完整轨迹后自动消除截断提示并在「执行轨迹」标题栏提供「仅看最近 120 条」收起入口；触达 `16 MiB / 2,000 条` 安全硬顶时不显示无效加载按钮；展开被截断的 `tool_call` 时支持点击「展开完整输出」按需拉取最高 `16 KiB` 工具输出（已达 `16 KiB` 单条上限时显示温和提示）；同实例切换子代理首帧即同步复位窗口与隔离 `placeholderData`，并在运行态扩窗查看时将详情轮询放宽至 `5 s`。
- **Token Usage (`ccusage-stats`) 0.10.2 — Antigravity 内置子代理与 Swarm 全链路用量统计**：
  - 新增带目录/文件指纹缓存与防软硬链校验的 AGY 原生子代理与 `/swarm` worker 树发现（合并 `.system_generated/subagents/*.json`、`swarm/members.json` 与 `logs/transcript.jsonl`，深度 `1..4`、自动排除 `coordinator` 自身防重，虚拟节点不污染持久化 `agent-tree-*-v1.json`），统一规范化 `"antigravity/<model>"` 与 `plugin:{...}` 持久化会话句柄。
  - 会话用量弹窗（`usage.session.detail`）与输入栏胶囊（`usage.sessions`）提升刷新缓存上限至 `256`、单次覆盖至 `48` 个后代，并在 45 分钟全局扫描间隔内对未入全局索引或活跃的 Antigravity 父会话与内置子代理按需节流读取 `.db`，无需手动刷新即可即时汇总整棵会话树 Token、费用、模型明细与「子代理明细」，同时保持全局报表零重复计数。
  - 全链路对齐会话列表、请求记录与 Agent 活动：会话列表默认树视图将多层内置子代理折叠吸收至父会话行，展开或筛选子代理时使用真实父 Paseo `openAgentId` 防止虚拟 ID 导航报错；请求记录「会话树」筛选纳入全部内置子代理，虚拟节点绑定 `agentId: null` 防止只读预览异常，并增强 `parentsOf` 支持 `fork` 模式 Swarm worker 与超长首行反查父会话继承账号归属；「Agent 活动」展示全部内置子代理真实角色名、模型与实时 SQLite 阶段且消除 `AGY · <hex8>` 占位重复项。

## 2026-12-22 移动端底部抽屉浮层下滑与底栏裁切修复（7 款主力插件补丁更新）

- **移动端底部抽屉最大高度与嵌套滚动修复**：共享组件 `PopoverShell`（`client/ui-kit.tsx`）新增运行时安全的窗口高度读取（兼容精简测试桩）与自适应高度上限计算（`resolvePopoverMaxHeight`）：移动端／紧凑抽屉在宿主 80% 屏幕抽屉预算内扣除顶部拖拽把手、原生标题栏与底部安全区余量，并对横屏、极小窗口及缺少窗口尺寸 API 的环境提供保底上限；桌面宽屏端严格保持 `440px` 浮层上限。
- **固定顶底栏防挤出与短内容自然收缩**：带 `header`/`footer` 浮层（如 `ccusage-stats` 会话用量弹窗）外层启用 `overflow: "hidden"`，顶栏与底栏固定 `flexShrink: 0` 稳固停留在可视区域上下缘不被挤出屏幕，内层 `HostScrollView` 与无顶底栏单层浮层均启用 Android `nestedScrollEnabled`、保留 `keyboardShouldPersistTaps="handled"` 与 `flexGrow: 0` / `flexBasis: "auto"`，长内容可完整顺畅下滑到底部，短内容自然包裹收缩不留空白或坍缩。
- **跨插件自包含同步与补丁发布**：同步更新 7 款活跃主力插件至补丁版本：`ccusage-stats` `0.10.1`、`antigravity-accounts` `0.11.4`、`colab-status` `0.2.4`、`host-monitor` `0.2.4`、`file-download` `0.3.2`、`media-studio` `0.3.2`、`paseo-latex-companion` `1.2.3`（重新构建客户端产物）；已退役归档的 `heartbeat-status` 保持 `0.5.1` 版本号不变，仅同步 `client/ui-kit.tsx` 以维持 8 插件一致性。

## 2026-12-18 Token Usage (ccusage-stats) 0.10.0 会话性能诊断与活动视图精修

- **性能诊断固定 6 宫格与明确缺失说明**：会话「性能诊断」固定以 2×3 六宫格展示首 token 延迟、输出速度、思考吞吐、工具耗时、工具成功率与缓存命中率，多步回合的平均请求首 token 延迟合并为首 token 卡片附注；无实测值时不再显示裸横线，而是按实际原因清晰标注「本回合无工具」「本回合无思考」「仅回合视图统计」「测量中…」或「未上报」，并始终保留同模型近 14 天历史均值与样本数底注（仅同口径指标显示涨跌幅徽章）。
- **多源性能数据补全**：补齐 Antigravity 本地 SQLite、Codex rollout、Grok 原生会话日志及前台流式工具耗时的性能采集与归档，跨主机连接旧版对端时在 Paseo 回合视图下自动合并同模型 AGY 请求指标与 14 天基线。
- **Agent 活动精简版式与浮层防裁切**：移除冗余的「本机正在工作」切换栏，聚焦当前会话树——顶部以紧凑无描边主会话卡展示实时阶段、模型、模式与思考吞吐，下方将一层子代理聚合在单一圆角容器内以细分隔线高密度排列（无子代理时仅显示单行温和提示）；消除会话活动树的无关部分读取误报，并将「会话用量」弹窗标题与底部入口固定在滚动区外，避免向下滚动时裁切标题文字。

## 2026-12-17 Antigravity 工作台 (antigravity-accounts) 0.11.3 任务与子代理胶囊按需显示

- **任务与子代理胶囊按需显示**：保留「账号」（`agy-account`）胶囊常驻显示，将「任务」（`agy-tasks`）与「子代理」（`agy-subagents`）胶囊迁移至 Paseo `0.21` 声明式 `addComposerPillItem` + `ComposerPill`。受管 AGY 会话在无任务步骤或无内置子代理时自动隐藏不占位；一旦会话通过 `update_steps` 或 `invoke_subagent` / `/swarm` 产生任务或内置子代理，对应胶囊立即自动浮现。
- **零非 AGY 误触发与空闲停轮询**：两个声明式胶囊基于 `useAgent` 与账号列表自定义 AGY `aliases` 门控，非 AGY 会话（含残留历史 metadata）、不存在或已归档会话直接隐藏且保持底层查询 `enabled: false`；空闲且无任务／无内置子代理的 AGY 会话首次查询完成后停止后台轮询，回合由运行态切回非运行态时补刷一次，并在时间线 `ToolCard` 渲染或更新 `update_steps`、`invoke_subagent`、`manage_subagents`、`swarm` 时即时同步或失效对应查询缓存。
- **弹窗 Props 兼容**：`TaskPopover` 与 `SubagentPopover` 同时兼容 Paseo `0.21` `PluginComposerPillPopoverProps` 与旧版 `PluginButtonContentProps`，点击声明式 `ComposerPill` 可直接展开任务清单或子代理列表与分屏检视入口。

## 2026-12-17 会话管理 (heartbeat-status) 退役归档

Paseo `0.21+` 已在侧栏原生显示子 Agent（`◌`）与定时心跳（`♡`）计数，点击输入框上方的心跳胶囊即可打开「管理心跳」弹窗。会话管理（`heartbeat-status`）退役归档，已安装用户可停用插件或运行 `paseo plugin remove heartbeat-status`。

- 目前维护 7 款主力插件，包括 `ccusage-stats`、`antigravity-accounts`、`colab-status`、`host-monitor`、`file-download`、`media-studio` 和 `paseo-latex-companion`。
- 为兼容存量安装和历史发布标签，仓库保留 `heartbeat-status`、`tab-recovery` 和 `antigravity-artifacts` 的目录、源码和 manifest ID。全部 10 个插件的版本号保持不变。

## 2026-12-16 跨主机 Token 汇总与 Paseo 0.21 浮层界面精修（8 个主力插件更新）

本轮完成 Token Usage 跨多台已连接 Paseo 主机的全界面合并汇总，并针对 Paseo 0.21+ 裸画布弹窗机制统一精修 8 款主力活跃插件的浮层外壳与卡片描边层级（已并入退役的两个兼容旧包 `antigravity-artifacts` `0.2.3` 与 `tab-recovery` `0.2.2` 未改动运行时代码，保持原版本号）：

- **Token Usage (`ccusage-stats`) 0.9.0**：接入跨主机对等发现与合并引擎，左下角侧栏底栏默认实时汇总全部在线就绪主机的今日 Token 与费用，并在部分主机离线或未就绪时提供紧凑覆盖角标；侧栏弹窗、Token Usage 主页面与请求记录看板支持「全部主机／单台主机」范围筛选、在线覆盖提示以及并发多机刷新／价格更新（部分主机失败时以非阻塞告警提示，不影响其余健康主机渲染）；多机汇总总览新增「按主机」用量与费用排行卡片；会话列表与请求记录行标注所属主机徽章，展开远端会话时通过 `usePeerRpc` 定向查询对应主机的会话速度、14 天性能诊断、活动列表与 AGY 请求计时，请求记录只读预览 `AgentChat` 与「打开会话」按钮精确绑定行级 `hostId` 实现跨机预览与跳转。
- **共享浮层设计套件（8 款主力插件同步自包含 `client/ui-kit.tsx`）**：新增适配 Paseo 0.21 裸画布弹窗的 `PopoverShell`（统一桌面与紧凑端外层安全呼吸边距、宽度约束与内置 `ScrollView` 安全滚动，不强刷 `surface0` 底色）、无描边下沉卡片 `Card variant="inset"`（`c.inset`）以及紧凑主机标签 `HostBadge`，消除弹窗内卡片与宿主浮层外框紧贴形成的双重描边。
- **Colab 状态 (`colab-status`) 0.2.3 与主机监控 (`host-monitor`) 0.2.3**：`colab-status` 弹窗改用 `PopoverShell` 与 `inset` KPI／账号卡片，为余额占比条与 CU/h 速率折线留出退距；`host-monitor` 浮层移除根部 `surface0` 硬底色并改用下沉指标卡，舒展趋势折线与上下行网络流量基线间距。
- **Antigravity 工作台 (`antigravity-accounts`) 0.11.2**：在 Paseo 0.21.3 原生 `workspaceLayout` 子代理并排分屏检视器、异步 `addHook` 及 `0.11.1` 结构化不可用子代理状态与草稿切换 provider 自动清理残留账号 metadata 的基础上，将额度弹窗、快速换号弹窗、任务快照（含加载／空态／错误态与 RPC 报错净化）与子代理弹窗统一接入 `PopoverShell` 与 `inset` 内层卡片层级。
- **会话管理 (`heartbeat-status`) 0.5.1、文件下载 (`file-download`) 0.3.1、媒体工作室 (`media-studio`) 0.3.1 与 LaTeX Companion (`paseo-latex-companion`) 1.2.2**：同步最新 `client/ui-kit.tsx`，统一巡检精修自定义侧栏选中指示条与已关闭会话恢复面板、下载历史面板、媒体工作区时间轴与传输面板，以及公式预览设置卡片的表格细分隔线与控件呼吸间距，并重新构建 `paseo-latex-companion` 客户端产物。

## 2026-12-06 维护更新（9 个插件补丁版本）

本轮围绕稳定性、移动端兼容、原生日志解析边界与打包规范发布 9 个插件的补丁版本（`antigravity-artifacts` 运行时代码未变，保持 `0.2.2`）：

- **Token Usage (`ccusage-stats`) 0.7.1**：保留 Antigravity 毫秒级步骤时间戳，修正同毫秒压缩事件排序与全账号缓存基线重置；Grok 保留零费用记录并支持大整数 `costUsdTicks`；Codex 修正分叉基线、直接调用计数与 `service_tier: null` 重置，来源部分跳过时保留存量索引且不覆盖已有异常标记；修复请求记录切页、筛选、翻页、实时速度定时器、图表零值与订阅释放问题。
- **Media Studio (`media-studio`) 0.2.1**：上传 `.part` 临时文件增加非符号链接与 inode 一致性校验，下载跨分片核对文件大小和修改时间，波形生成失败或超时不再缓存残缺结果；消除客户端 ES `class` 并隔离 Web 焦点样式，修复下载取消竞态及卸载时播放与订阅清理。
- **LaTeX Companion (`paseo-latex-companion`) 1.1.4**：修复打包脚本字符串替换中的 `$&`/`$$` 污染，关闭表格公式时继续排版正文，补齐停止状态防复活与挂载异常清理；补齐 `package.json` 许可/仓库/白名单、`paseo-plugin.json` 预览图及独立 ZIP 中的 `NOTICE` 与 `package.json`。
- **Antigravity 工作台 (`antigravity-accounts`) 0.9.1**：仅在宿主 `.gitconfig` 存在且未指定 `GIT_CONFIG_GLOBAL` 时透传，互斥处理在途启动与登出/移除；补齐登录链接协议校验、轮询代次守卫、重复面板防重入与卸载清理。
- **会话管理 (`heartbeat-status`) 0.4.1 与 Tab Recovery (`tab-recovery`) 0.2.1**：恢复已关闭会话时防双击重复提交，修复独立版 `tab-recovery` 分页游标防死循环与订阅清理，隔离 Web 焦点外框样式；在旧独立插件清单与 README 补充已合并提示。
- **文件下载 (`file-download`) 0.2.2**：完善 `Ctrl+S` / `Cmd+S` 在编辑器与输入法组合态下的拦截判定，并改进文件选择器取消与回退处理。
- **主机监控 (`host-monitor`) 0.2.1 与 Colab 状态 (`colab-status`) 0.2.1**：修复详情页滚动与气泡关闭、GPU 利用率 `[0, 100]` 夹紧及渲染期读取 `ref` 问题。
- **仓库与文档维护**：改进来源迁移工具的失效锁回收与预览只读行为；在 `NOTICE` 和[插件界面对照](docs/plugin-interfaces.md)补齐全部十个借鉴开源项目的许可与边界说明；移除仓库内未被引用的旧版 `Paseo-LaTeX-Companion-{1.0.0,1.1.0}.zip`。

## Token Usage 0.7.0

新增 Antigravity、Codex、Grok 原生请求记录：提供紧凑筛选栏、桌面密集表格、手机可展开列表、来源/模型/账号/结果筛选、缓存异常标记、费用与计时详情，以及从会话用量弹层直达本会话记录的入口。[设计与数据口径](docs/request-records.md)

## Antigravity 工作台 0.9.0

移除插件托管的 Orchestrator 配置面板、预设与 `/orchestrator` 命令。打开账号会话及子会话时不再读写或同步 AGY 原生 `settings.json`，改由 Antigravity 原生配置管理。

## 迁移工具的服务恢复修复

修复停止服务部分成功后报错时跳过恢复、以及迁移被中断后可能留下停止服务的问题。自动重启先核实 daemon 对应的用户级 systemd 服务，保存恢复命令，始终恢复原服务并核对连接、标识和监听地址。无法核实原启动方式时会在停服前退出，不再改用当前终端的 CLI 启动环境。本次维护不改变任何插件版本或发布提交。

## Token Usage 0.6.1

修复历史费用缺少价格、仍在扫描或当天费用为零时侧栏色条消失的问题。没有可靠的费用基准时显示各 Agent 的 token 构成，有完整历史时继续显示日常费用参考线。用量弹窗采用 Tremor 的紧凑指标卡，刷新移到标题栏；总览页统一使用分段导航。本次仅发布 Token Usage。

## 已安装插件的独立更新迁移

新增一次性来源迁移工具，修复旧 Git 安装仍跟踪整个仓库、多个插件显示相同提交更新的问题。逐个核对插件完整目录，将代码相同的安装对齐各自发布提交，保留实际待更新的插件。迁移保留配置、账号数据与停用状态，备份原来源记录，并在 daemon 重启后使用各插件的独立注册表条目。本次维护不改变插件版本或发布提交。[迁移命令](docs/plugin-registry.md#迁移已安装的插件)

## Token Usage 0.6.0

Antigravity Orchestrator 按每次生成的实际模型分别累计用量和估算费用。修复把模型枚举计入输入 token、跳过超过 1 MB 的有效记录及重复响应计数的问题，并补齐新版记录的步骤关联。旧汇总自动重建，未知价格显示横线。ccusage 运行时升级至 20.1.2，插件 SDK 和主机验证更新到 Paseo 0.19.1。

## 文件下载 0.2.1

修复 iOS、Android 原生客户端启用文件下载时出现「contribution must return a cleanup function」、下载记录面板随之加载失败的问题。插件注册表改为按标签核对正式 Release，避免 GitHub 列表延迟时把更新入口指回旧版。

## 用量图表、传输列表与会话搜索

- Token Usage 0.5.0 的模型排行随费用或 token 口径排序；查看过去的月份时，趋势止于所选账期。桌面悬停或键盘聚焦历史柱、手机轻点，即可查看精确读数。
- 主机监控 0.2.0 将下载与上传放在同一刻度上下对照，并修复较慢采样时的零值误报。Antigravity 工作台 0.8.0 按模型池列出各个额度窗口，选账号时能直接查看对应模型的额度。
- 会话管理 0.4.0 和独立 Tab Recovery 0.2.0 都可按名称、模型和服务商搜索已关闭会话。文件下载 0.2.0 将活动下载和历史分组；Media Studio 0.2.0 可展开完整传输队列，找回早先任务的续传入口。
- LaTeX Companion 1.1.3 的设置预览会随表格开关显示排版结果或原始公式。

## Colab 状态 0.1.0 与 0.2.0

- **0.1.0**：新增独立插件，在侧栏左下角显示 Google Colab 剩余计算单元（CU）和运行中云端机器，点开可按账号查看余额、消耗速率与机器列表。
- **0.2.0**：新增多账号余额占比色条、近期 CU/h 消耗速率折线图，以及遵循系统「减少动态效果」设置的余额平滑过渡。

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
