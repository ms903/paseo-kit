# 插件独立更新

直接从 `git:ms903/paseo-kit:plugins/<id>` 安装时，Paseo 比较安装提交和仓库默认分支的最新提交。因此只发一个插件时，其他 Git 安装也可能出现更新提示。`paseo plugin update <id> --ref <该插件的发布标签>` 可以单独升级指定插件。在 Kit 注册表安装后，Paseo 则比较该插件条目所指向的正式发布提交。[Paseo 插件来源说明](https://github.com/getpaseo/paseo/blob/v0.18.1/docs/plugins.md#install-from-a-registry)

## 在 Ubuntu daemon 上使用

注册表安装在 Paseo 0.18.1 上验证，旧 Git 安装的来源迁移在 Paseo 0.19.1 上验证。Kit 注册表地址为 `https://raw.githubusercontent.com/ms903/paseo-kit/plugin-registry`。

在空闲时，通过 `paseo daemon run` 启动目标 daemon，并设置 `PASEO_PLUGIN_REGISTRY`。使用 systemd 时，把变量加到运行 `paseo daemon run` 的服务环境。对于默认实例，可以先停止旧进程，再临时启动一次。

```sh
paseo daemon stop
PASEO_PLUGIN_REGISTRY=https://raw.githubusercontent.com/ms903/paseo-kit/plugin-registry paseo daemon run
```

保持这个进程运行，再从 Paseo 插件浏览页选择 Kit 插件，或在另一终端运行对应的命令。

```sh
paseo plugin add ms903/ccusage-stats
paseo plugin update ccusage-stats --check
```

注册表安装会记住完整的目录地址。装完需要的 Kit 插件后，可以移除 `PASEO_PLUGIN_REGISTRY` 并重启 daemon，恢复官方目录的浏览入口。临时前台运行的实例可以用 Ctrl+C 退出，再用常规的 `paseo daemon start` 启动。已通过 Kit 注册表安装的插件仍从 Kit 获取各自的更新。

## 迁移已安装的插件

若多个插件都显示相同的「旧提交 → 新提交」，它们仍从 Git 的默认分支检查更新。独立发布 Release 后，需要在每台 Ubuntu daemon 上迁移一次已安装的来源。

下面的工具逐个比较已安装插件目录和它的正式发布版本。内容相同的安装对齐发布提交；内容发生变化的插件继续在 App 显示独立更新。设置、账号数据和停用状态都保存在原位置，来源记录会先备份到 daemon 目录的 `kit-update-backups/`。

```sh
curl -fsSL https://raw.githubusercontent.com/ms903/paseo-kit/main/scripts/migrate-kit-updates.mjs -o /tmp/paseo-kit-updates.mjs
node /tmp/paseo-kit-updates.mjs --apply --restart
```

`--restart` 仅在核实原用户级 systemd 服务拥有该 daemon 后停止并恢复服务。可追加 `--service paseo.service` 指定服务名。工具保存恢复命令到 daemon 目录的 `kit-update-recovery.json`，停止报错、迁移失败或收到 Ctrl+C／终端挂断时都会尝试恢复原服务。结束前还会核对 daemon 可连接、标识及监听地址保持一致。

无法核实服务、daemon 尚未就绪或配置使用临时端口时，工具会在停服前退出。CLI 启动和系统级服务需要先按原方式停止，使用 `--apply` 迁移，再按原方式启动；工具不再从当前终端重新构造启动环境。自定义 daemon 目录时，在命令后加 `--home /实际/daemon/目录`。只想预览时，去掉 `--apply --restart`。

若运行旧脚本后 App 断连，先用 `paseo daemon status --json` 查看 daemon 状态。原来是用户级 `paseo.service` 且显示 stopped 时，恢复原服务即可；不要重复迁移或更换启动方式。

```sh
systemctl --user start paseo.service
systemctl --user status paseo.service --no-pager
```

启动失败时，用 `journalctl --user -u paseo.service -n 60 --no-pager` 查看原因。其他服务名以实际配置为准。

迁移后，App 重连并刷新插件页，就会按各插件的发布版本检查更新。也可在终端确认。

```sh
paseo plugin update --all --check
```

工具会保留其他仓库的插件。需要对齐提交但存在本地修改的安装会列出具体原因，需先处理该安装后再迁移。迁移可重复运行。

## 两个合并插件的交接

> **Paseo `0.21+`** 已原生提供子 Agent 与心跳计数及「管理心跳」弹窗。`heartbeat-status` 和 `tab-recovery` 均已退役归档，新环境无需安装。仅迁移产物面板时，只需按下文处理 `antigravity-artifacts` 和 `antigravity-accounts`。

以下步骤供仍需交接旧面板的存量安装参考。

1. 在原 daemon 更新 `heartbeat-status` 到 0.3.0 或更新版本，更新 `antigravity-accounts` 到 0.6.0 或更新版本。同一安装来源可直接在 App 插件页更新。只装了旧独立插件时，先安装对应的合并插件。
2. 两套都启用时，旧插件继续提供恢复菜单或产物附件。已有产物标签页绑定旧插件 ID，可在同一 Agent 的命令面板选择「在工作台接续此会话的产物面板」，确认文件可读后关闭旧标签页。已选入草稿的产物保留选择时的正文。
3. 停用旧 `tab-recovery` 和 `antigravity-artifacts`。会话管理会提供「已关闭的会话」，工作台会提供产物面板与附件搜索。首次加载会继承旧插件的停用偏好及恢复条数。之后可在新插件设置单独开关模块。归档记录、账号及产物文件继续使用原 daemon 数据。
4. 需要回到旧入口时重新启用独立插件。两个旧 ID 仍有各自的注册表详情和固定安装提交。

仍使用旧版自定义侧栏时，可在每台设备的「设置 → 侧边栏 → 侧边栏视图」选择「会话管理」。从列表右上的调节按钮设置外观。每台设备可独立选择视图和布局。

## 维护发布目录

照常在 `main` 合并代码，为要发布的插件创建对应的 GitHub Release，例如 `ccusage-stats-v0.2.0`。**Publish plugin registry** 工作流从各插件最新的正式 Release 生成目录，并将完整目录写入 `plugin-registry` 分支。单纯向 `main` 合并代码时，已发布的条目仍指向各自的 Release。

工作流也可手动运行。需要回退时，可把回退代码作为该插件的新修订版本发布。这样已有安装会通过同一个注册表条目看到更新。
