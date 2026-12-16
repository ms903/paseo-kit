# ms903 的 Paseo 插件库

[English](README.en.md) · [维护指南](docs/maintenance.md) · [更新记录](CHANGELOG.md)

这里是 ms903 维护和发布 Paseo 插件的仓库。当前套件已在 **Paseo 0.21.3** 实测验证；其中 **Token Usage（`0.9.0`）** 支持跨所有已连接 Paseo 主机实时汇总 Token 用量、估算费用、会话性能与请求记录，**Antigravity 工作台（`0.11.2`）** 基于 Paseo `0.21` 布局与生命周期 API（要求 `paseo >= 0.21.0`、`app >= 0.20.0`）提供纯插件原生子代理左右并排分屏检视器（无需旧 `0.18` 宿主补丁），八款主力插件统一采用适配 Paseo `0.21` 裸画布弹窗的浮层留白与下沉卡片规范。通过 Kit 注册表安装即可按各插件的正式 Release 独立更新。[Paseo v0.21.3](https://github.com/getpaseo/paseo/releases/tag/v0.21.3)

| 插件 | 用途 | 使用条件 |
| --- | --- | --- |
| [会话管理 · Workspace Sessions](plugins/heartbeat-status) | 自定义工作区侧栏，查看子 Agent 与心跳，找回已关闭会话 | 侧栏视图选择「会话管理」。外观按设备保存 |
| [media-studio](plugins/media-studio) | 在会话中审阅图片、视频和音频，发送带时间码的批注，传输媒体文件 | 播放和上传使用网页或桌面端；预览和转码需要 daemon 主机上的 FFmpeg |
| [file-download](plugins/file-download) | 用 Ctrl+S 或 Cmd+S 下载当前预览的文件，包括工作区外的预览 | 网页或桌面端；光标位于文件编辑器时继续保存编辑 |
| [paseo-latex-companion](plugins/paseo-latex-companion) | 在 Better Paseo 接管的 Markdown 正文及表格中排版公式 | 网页或桌面端，同时启用官方 Better Paseo 及其 Markdown 设置 |
| [host-monitor](plugins/host-monitor) | 在侧边栏查看所选主机的 CPU、内存、磁盘、网络和 GPU 指标 | GPU 指标取决于主机硬件及驱动 |
| [Colab 状态](plugins/colab-status) | 左下角显示剩余计算单元（CU）和运行中的云端机器，点开查看各账号的余额、消耗速率和机器列表 | Ubuntu daemon 上已安装并授权 colab-ctl |
| [ccusage-stats](plugins/ccusage-stats) | 跨已连接主机实时汇总或按单机筛选各 Agent 用量趋势、「按主机」分布、首 token 延迟、子 Agent 状态与 14 天性能对比；查询跨机 Antigravity、Codex、Grok 请求记录、只读预览与缓存异常 | Paseo 0.21.0+（App 0.20.0+）；各 daemon 使用 npm 安装锁定的 ccusage 运行时依赖 |
| [Antigravity 工作台](plugins/antigravity-accounts) | 多账号、实时额度、自动换号、任务、原生子代理并排分屏检视器、会话产物和附件 | Ubuntu daemon，Paseo 0.21.0 及以上（App 0.20.0+）；可运行 `paseo plugin require antigravity-accounts` 启用必选插件保护 |

原 Heartbeat Status 与 Antigravity accounts 分别沿用安装 ID `heartbeat-status` 和 `antigravity-accounts`。升级后可停用独立的 `tab-recovery` 和 `antigravity-artifacts`。[旧面板与设置迁移](docs/plugin-registry.md#两个合并插件的交接)

[查看插件界面、预览和设计来源](docs/plugin-interfaces.md)

## 安装和更新

如果 App 中多个插件都显示相同的提交更新，请在每台 Ubuntu daemon 上运行一次来源迁移工具。它会保留设置、账号与停用状态，并让现有安装按插件检查更新。自动重启仅支持已核实的用户级 systemd 服务。[一次性迁移与服务恢复](docs/plugin-registry.md#迁移已安装的插件)

在目标 daemon 的 **Settings → Plugins** 启用插件。以下 Git 来源可用于安装，安装后运行上述迁移即可使用独立更新。

```sh
paseo plugin install git:ms903/paseo-kit:plugins/heartbeat-status
paseo plugin install git:ms903/paseo-kit:plugins/media-studio
paseo plugin install git:ms903/paseo-kit:plugins/file-download
paseo plugin install git:ms903/paseo-kit:plugins/paseo-latex-companion
paseo plugin install git:ms903/paseo-kit:plugins/host-monitor
paseo plugin install git:ms903/paseo-kit:plugins/colab-status
paseo plugin install git:ms903/paseo-kit:plugins/ccusage-stats
paseo plugin install git:ms903/paseo-kit:plugins/antigravity-accounts
```

已从本仓库安装的插件可以原地更新。以会话管理为例，先查看更新，再应用并确认当前版本。

```sh
paseo plugin update heartbeat-status --check
paseo plugin update heartbeat-status
paseo plugin ls
```

Windows PowerShell 下，下面这段可以一次处理六个通用插件。它会安装缺少的插件，更新来自本仓库的 Git 安装，并列出其他来源的同名安装。

```powershell
$installed = @(paseo plugin ls --json | Out-String | ConvertFrom-Json)
$plugins = 'ccusage-stats', 'heartbeat-status', 'media-studio',
           'file-download', 'host-monitor', 'paseo-latex-companion'
foreach ($id in $plugins) {
    $item = $installed | Where-Object { $_.id -eq $id }
    if (-not $item) {
        paseo plugin install "git:ms903/paseo-kit:plugins/$id"
    } elseif ($item.installation.identity.remote -match '^https://github\.com/ms903/paseo-kit(?:\.git)?$') {
        paseo plugin update $id
    } else {
        Write-Host "$id 已从其他来源安装，请按原安装方式更新"
        continue
    }
    if ($LASTEXITCODE -ne 0) { break }
}
```

Git 安装跟随记录的来源。若某个插件仍显示其他仓库为来源，请先核对安装记录和设置。需要重现某个版本时，在安装命令后加 `--ref <tag-or-commit>`，或运行 `paseo plugin update <id> --ref <tag-or-commit>`。[Paseo 的 Git 插件安装说明](https://github.com/getpaseo/paseo/blob/v0.18.1/docs/plugins.md#install-a-git-source)

通过 **设置 → 当前主机 → 插件 → Antigravity 工作台 → Antigravity 账号** 管理账号，或用 `/account` 切换当前会话。在 **Paseo 0.21.0+** 上可运行 `paseo plugin require antigravity-accounts`（或在插件设置页开启「Stop daemon if this plugin fails」）启用必选插件保护，防止账号路由钩子未就绪时绕过隔离配置。原生「使用情况」读取各账号的套餐额度，Token Usage 的 **Antigravity** 标签提供会话分析。[原 Console 功能对照](docs/antigravity-parity.md)

## 在 Paseo 内配置

打开 **设置 → 当前主机 → 插件**，选择已安装的插件即可看到开关和选项。需要停用整个插件时，可用同一页顶部的启用开关。

| 插件 | 可调内容 | 默认值 |
| --- | --- | --- |
| 会话管理 | 三种密度预设、项目组和工作区间距、字号、文字行距、标题行数、排序、七项行内信息、恢复入口和历史条数 | 标准布局，恢复最近 50 条 |
| Antigravity 工作台 | 账号选择和额度策略、会话产物与附件入口 | 产物启用，继承原独立插件的启用偏好 |
| Token Usage（ccusage-stats） | 会话速度开关、输入区显示口径（首 token 延迟／实时／解码均速／整轮）、实时统计窗口 | 开启，实时，5 秒 |
| Download file（file-download） | Ctrl+S / Cmd+S 下载预览文件 | 开启。关闭后仍可从命令面板下载 |
| Colab 状态 | 刷新间隔（1、2 或 5 分钟）、在侧栏显示每小时 CU 消耗 | 每分钟刷新，仅在详情中显示消耗速率 |
| Host Monitor | CPU、内存、GPU、磁盘、网络的侧栏开关，CPU 与内存刷新间隔 | 五项均开启，2 秒 |
| Media Studio | 输入框媒体提示、回合媒体卡、agent 工具与提供商、播放画质、硬件编码、FFmpeg 与目录、远程主机 | 输入框提示和媒体卡关闭，自动画质，硬件编码开启 |
| LaTeX Companion | 公式字号、表格公式 | 100%，表格排版开启；显示偏好保存在当前客户端 |

Token Usage 的输出速度参考 Drenalol 的 Turn Speed，计量来源和估算标记在会话内显示。[Turn Speed](https://github.com/Drenalol/paseo-turn-speed)

## 开发和许可

每个插件的源码、manifest 和依赖锁文件都在 `plugins/<id>/`。根目录的检查命令、兼容性验证步骤和版本发布约定见[维护指南](docs/maintenance.md)。

本仓库源自 [a31521424/paseo-kit](https://github.com/a31521424/paseo-kit)，保留了原作者署名和提交历史。项目采用 Apache-2.0。公式插件内置 KaTeX、Marked 和字体，其各自的许可证随源码分发。[LICENSE](LICENSE) · [NOTICE](NOTICE) · [第三方许可证](plugins/paseo-latex-companion/licenses)
