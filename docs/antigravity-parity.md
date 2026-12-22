# Antigravity Console 功能对照

对照版本为 Antigravity Console 的 `acee7e8`。Kit 使用 Ubuntu daemon，**Antigravity 工作台 `0.11.4`** 基于 Paseo `0.21.3` SDK（要求 `paseo >= 0.21.0`、`app >= 0.20.0`），并支持运行 `paseo plugin require antigravity-accounts` 开启 Paseo `0.21.0+` 必选插件保护。[原版功能说明](https://github.com/Kel077/paseo-antigravity-console/blob/acee7e846f17c2399e3dc979e85f2bed95136da9/README.md)

| 功能 | Kit 中的位置和行为 | 核对方式 |
| --- | --- | --- |
| Google 登录、重新登录、退出 | 账号页同一张卡片内完成浏览器授权。独立账号可以退出，系统登录由 agy 管理 | Ubuntu daemon 用隔离账号完成授权码回传、凭据保存、刷新和单独退出 |
| 每个账号的套餐和限额 | 账号页、原生「使用情况」、快捷额度面板共享 agy 的实时读数。按模型池分组，显示 5 小时／每周等窗口、重置和更新时间 | 验证了独立账号的套餐和两个模型池、真实 0% 的保留、刷新失败回退到上次读数 |
| 排序、备注、默认账号 | 每张卡片的管理区提供编辑、排序、仅手动选择及暂停状态。新会话选择器提供自动和指定账号 | 核对了旧数据导入、可用账号筛选和自动选择 |
| 会话切换、批量迁移和文件 | 输入区与 `/account` 支持切换。账号页可跳转会话、立即迁移、随下次打开迁移或只迁移已关闭会话，并可预览和复制回收文件 | 在 Ubuntu daemon 验证了排队和立即切换、会话关联及文件回收。批量方式沿用相同的切换处理 |
| 自动选账号和失败恢复 | 支持按顺序、最多余量和最早重置挑选。低额度换号与失败自动续跑可独立开启，每池暂停可在账号卡片解除 | 测试覆盖模型池、耗尽、过期读数和手动排除。Ubuntu daemon 的模拟 429 验证了换号、时间线记录和续跑消息 |
| Orchestrator 配置 | 0.9.0 起移除 Kit 的配置面板、预设和 `/orchestrator`。使用 AGY 原生配置，Kit 不再读写或同步 Planner、Executor 设置 | 回归验证打开账号及其子会话时保留原生 settings.json |
| 原生提问 | Paseo 0.18.2 的客户端和 daemon 展示 ACP 表单并向 AGY 返回选项 | Ubuntu daemon 上同时加载工作台和 Token Usage，用 AGY ACP 测试进程提交原生单选及多选 |
| 任务和工具 | 工作台「任务」胶囊改用 `addComposerPillItem` 按需显示（无任务步骤时隐藏、空闲停轮询），流式或完成 `update_steps` 后即时浮现并打开任务弹层；`schedule`、`run_workflow`、`send_message` 保留摘要 | 从同一会话的 daemon 回读 `update_steps` 结果，并覆盖胶囊按需隐藏／显现与弹窗渲染单测 |
| 用量、费用、价格和上下文 | 在 Token Usage 的 Antigravity 页查看趋势、热力日历、主／子会话、按账号／模型筛选、按账号汇总和会话排行。价格可逐模型填写和重置。会话用量弹层显示上下文与速度 | 回归测试覆盖会话匹配、价格、上下文、时间口径和统计索引 |
| 产物和附件 | 工作台的会话产物按归属筛选，展示 Markdown、文本、图片，可复制正文或路径。附件搜索包含已关联的 worker | 实测主会话和 swarm worker 预览与附件查询。回归测试还覆盖跨会话、链接和预览大小 |
| 子 Agent 运行状态与轨迹 | 纯插件原生子代理与 Swarm 检视器（无需宿主补丁，已退役旧 `0.18` 补丁）：时间线卡片原地展开状态/步数/回报并支持一键「查看记录」并排分屏打开；输入框上方「子代理」胶囊改用 `addComposerPillItem` 按需显示（无内置子代理时自动隐藏且空闲零空转轮询，一旦触发 `invoke_subagent`/`swarm` 即时浮现），弹层提供「并排分屏」「标签页」「右侧抽屉」三种打开方式；面板支持 Zod `params.childId` 原地切换、动态标签标题与关闭态停轮询 | 在 Paseo 0.21.3 SDK 下通过单测与隔离验证覆盖并行 `invoke_subagent`、`swarm`、嵌套子代理、安全防链接穿越、`workspaceLayout` 并排分屏路由、按需胶囊门控与弹窗 Props 兼容、动态标题与空闲／已关闭会话零空转轮询 |

纯插件原生子代理检视器已完整呈现任务简报、每步思考、工具调用摘要与输出以及最终 Markdown 回报；原 Console 独立检查器里的逐 worker 费用统计在 Token Usage 的 Antigravity 标签中查看。账号卡片使用保存的别名、备注和套餐识别账号，原版从日志提取的邮箱字段暂未接入。

账号和额度面板在 390px、1420px 的 Paseo Web 渲染中检查过。移动入口通过客户端 API 检查。自动续跑默认关闭，开启后才会发送续跑消息。Ubuntu 联调使用模拟账号与 CLI 输出，个人 Google 套餐的实际数值由各自 daemon 查询。
