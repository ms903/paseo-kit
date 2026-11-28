# Antigravity 账号

在 Paseo 里选账号、检查套餐额度、回答交互式提问和管理 Orchestrator。需要 Ubuntu daemon 和 Paseo 0.18.1 或更新版本。

| 位置 | 功能 |
|---|---|
| 设置或命令面板 → Antigravity 账号 | 管理账号、登录和重新授权、备注、排序、默认账号、查询及批量迁移会话、回收 profile 文件 |
| 新会话输入框 → 账号 | 选择系统登录、已授权 profile 或按优先级自动选择 |
| 已有会话输入框 → 账号 | 立即切换空闲会话，或在下次打开时切换。也可用 `/account [名称或编号]` |
| 原生使用情况 | 每台 daemon 的系统登录和附加账号。卡片显示套餐、已保存余量、重置时间和采集时间 |
| 设置中的侧栏开关 | 显示快捷额度弹层。默认隐藏该行，命令面板和输入框旁的入口仍可使用 |
| 时间线和输入框旁 | `ask_question` 的单选、多选、自定义回复和跳过。任务清单与 `schedule`、`run_workflow`、`send_message` 摘要 |
| Orchestrator | 从账号页设置 Planner 和 Executor，也可用 `/orchestrator planner <model>`、`executor <model>` 或 `default`。刷新账号可用模型后，也可选择均衡或最高质量预设 |

Token 统计和用量筛选在独立的 **Token Usage** 插件中。浏览及引用会话产物使用 **Antigravity 产物**。AGY 内部子代理接入的是 Paseo 的原生列表，需要 daemon 上的 [Antigravity provider 补丁](https://github.com/ms903/paseo/tree/fix/antigravity-native-subagents)。

## 安装和迁移

从 Kit 注册表安装 `ms903/antigravity-accounts`。同 ID 的既有安装需要切换安装来源。迁移前等相关会话空闲，记下原插件来源及修订号，然后按[插件独立更新说明](../../docs/plugin-registry.md)切换来源。

现有账号名称、备注、排序、默认选择和保存的额度会导入。现有会话保留原来的账号关联。迁移的附加账号会提示在 Kit 建立并验证自己的隔离登录，之后才能在新版本打开这些会话。账号目录中的文件可通过设置页回收。Kit 的状态单独保存在 `$PASEO_HOME/plugin-data/antigravity-accounts/kit-state.json`，原账号记录保留以便回退。

附加账号的 Google 登录使用 Ubuntu 的 `bubblewrap` 和本机官方 `agy`，在单独的 profile 里确认文件凭据。打开本次登录的 Google 链接后，可粘贴授权码或浏览器返回的完整 Antigravity 回跳链接。向 Google 交换授权码由 Ubuntu daemon 发起，使用该主机的 DNS 和 daemon 进程的代理环境。登录失败时，设置页会提示已识别的原因。系统登录可在 daemon 的交互终端运行 `agy` 管理。要退出一个附加账号，可在其登录环境运行 `/logout`。

## 套餐额度

首次加载会导入已有的额度快照。也可在账号页录入经过核实的额度及采集时间。额度数据只作展示，已用 Token 和估算费用由 Token Usage 单独统计。实时配额刷新与依赖实时额度的自动切换需要 AGY 支持的数据接口。参见 [Paseo 0.18.1 的变更说明](https://github.com/getpaseo/paseo/pull/10953)。
