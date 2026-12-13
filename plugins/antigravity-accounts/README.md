# Antigravity 工作台 · Antigravity Workbench

在 Paseo 里选账号、检查套餐额度、检视子代理轨迹、查看任务和会话产物。需要 Ubuntu daemon，以及 **Paseo 0.21.0+**（App `0.20.0+`）。可运行 `paseo plugin require antigravity-accounts` 启用 Paseo `0.21.0+` 必选插件保护，确保账号路由钩子异常时不会绕过隔离配置。

Paseo 客户端和 daemon 均为 **0.18.2 或更新版本**时，AGY 通过 ACP `elicitation/create` 发出的表单由原生提问卡处理。它把选择直接返回给等待中的 AGY 请求。旧记录里的文字回复仍可在会话中阅读。[Paseo 0.18.2 发布说明](https://github.com/getpaseo/paseo/releases/tag/v0.18.2)

| 位置 | 功能 |
|---|---|
| 工作台设置或命令面板 → Antigravity 账号 | 管理账号、登录和重新授权、备注、排序、默认账号、查询及批量迁移会话、回收 profile 文件 |
| 新会话输入框 → 账号 | 选择系统登录、已授权 profile 或按优先级自动选择 |
| 已有会话输入框 → 账号 | 立即切换空闲会话，或在下次打开时切换。也可用 `/account [名称或编号]` |
| 原生使用情况 | 按 daemon 显示系统登录和附加账号。读取套餐、各模型池的余额、重置时间和更新时间 |
| 设置中的侧栏开关 | 打开带刷新和默认账号选择的快捷额度弹层。默认隐藏，命令面板和输入框旁的入口仍可使用 |
| 时间线和输入框旁 | 任务清单、`invoke_subagent` / `swarm` 原地可展开子代理卡片（显示角色、模型、实时真实状态、步数、简报摘要与 Markdown 回报预览，右侧一键「查看记录」在对话旁并排分屏展开），以及 `manage_subagents`、`schedule`、`run_workflow`、`send_message` 摘要 |
| 输入框上方 → 子代理 / 命令面板 → 打开子代理面板 | 纯插件原生的 AGY 内部子代理与 Swarm 检视器（基于 Paseo `0.21` `workspaceLayout` 与 Zod `params`，无需宿主补丁）：弹层顶部提供「并排分屏」「标签页」「右侧抽屉」三种快捷入口，支持动态标签页标题、宽屏左树右详情 / 窄屏 `<Select>` 切换、完整任务简报、每步思考、紧凑文件路径与工具调用输出、最终回报，且已关闭会话自动停止空转轮询 |
| 会话产物 | 查看当前会话和已关联子 Agent 的 Markdown、文本、图片，筛选归属，复制正文或路径，将产物作为附件加入输入框 |

Token 统计和用量筛选在独立的 **Token Usage** 插件中。AGY 内置 `invoke_subagent` 与 `swarm` 子代理状态、执行轨迹和最终回报均由本插件原生解析展示，随 Paseo 升级持续可用（旧版 `0.18` 宿主补丁已退役）。


**派发子 Agent 时使用哪个账号？** 同一台 daemon 上，AGY 子会话沿用父会话实际使用的账号，跨工作区和多层派发也一样。子会话显式选择账号或「自动」时，按它自己的选择启动。排队等待的父会话切号在生效后才影响新派发的子会话。独立会话继续使用新会话默认账号。通过 daemon 配置继承 Antigravity，或以 `agy acp` 启动的命名 provider 也可使用「账号」入口。

已遇到额度错误的旧子会话可在它自己的输入栏打开 **账号**，选择有额度的账号并立即切换，再发送「继续」。也可以输入 `/account 账号全名`。账号设置中的额度按模型组和计费窗口展示。


## 安装和迁移

工作台沿用 `antigravity-accounts` 的安装 ID、账号设置和隔离 profile。旧独立产物插件启用时提供原面板。可在命令面板选择「在工作台接续此会话的产物面板」，再停用 `antigravity-artifacts`。工作台设置中的「Antigravity 产物」控制新的产物与附件入口。

从 Kit 注册表安装 `ms903/antigravity-accounts`。从同一来源安装的账号插件可以原地更新。需要从其他来源迁移时，等相关会话空闲，记下原插件来源及修订号，然后按[插件独立更新说明](../../docs/plugin-registry.md)切换来源。

现有账号名称、备注、排序、默认选择和保存的额度会导入。现有会话保留原来的账号关联。迁移的附加账号会提示在 Kit 建立并验证自己的隔离登录，之后才能在新版本打开这些会话。账号目录中的文件可通过设置页回收。Kit 的状态单独保存在 `$PASEO_HOME/plugin-data/antigravity-accounts/kit-state.json`，原账号记录保留以便回退。

附加账号的 Google 登录使用 Ubuntu 的 `bubblewrap` 和本机官方 `agy`，在单独的 profile 里确认文件凭据。发起登录后，可点「打开 Google 登录」或「复制登录链接」。完成浏览器授权后，粘贴授权码或完整的 Antigravity 回跳链接。向 Google 交换授权码由 Ubuntu daemon 发起，使用该主机的 DNS 和 daemon 进程的代理环境。登录失败时，设置页会提示已识别的原因。系统登录可在 daemon 的交互终端运行 `agy` 管理。要退出一个附加账号，可在其登录环境运行 `/logout`。

## 套餐额度

账号登录后会调用 daemon 上的 `agy -p /usage --output-format json` 查询额度，账号页和原生「使用情况」共享读数。额度按模型池分组，同一行显示计费窗口、剩余百分比和当地重置时间。模型已确定时，切号菜单列出相应模型池的窗口；模型未确定时，会标出各池已知剩余额度最低的窗口。进度条移植自 [Tremor ProgressBar](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/components/ProgressBar.tsx)。

账号卡片可以刷新单个账号，顶部按钮可以刷新全部。获取失败时保留上次读数并提示原因。账号管理菜单仍支持录入一份有时间戳的快照。

「自动选择」可以按优先顺序、剩余额度或重置时间挑选账号。可以设置低额度时在打开会话阶段换号，把某个账号设为仅手动使用，或清除其暂停时间。打开「失败后自动续跑」后，已识别的临时错误可先在当前账号重试，遇到额度或授权错误可切换到其他可用账号再发送 `Continue.`。该开关默认关闭，自动恢复会留下时间线记录。

原版的逐项对照与验证范围见[功能对照](../../docs/antigravity-parity.md)。
