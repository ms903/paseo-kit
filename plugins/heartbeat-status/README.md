# 会话管理 · Workspace Sessions

> **退役归档 · 仅供存量安装兼容**
>
> Paseo `0.21+` 的侧栏已原生显示子 Agent（`◌`）和定时心跳（`♡`）计数。点击输入框上方的心跳胶囊即可打开「管理心跳」弹窗。新环境无需安装本插件。已安装用户可运行 `paseo plugin remove heartbeat-status` 卸载。
>
> **Retired and archived for existing installations only**
>
> Paseo `0.21+` shows subagent (`◌`) and scheduled heartbeat (`♡`) counts in the sidebar. The heartbeat pill above the composer opens **Manage heartbeats**. Skip this plugin on new hosts. To uninstall it, run `paseo plugin remove heartbeat-status`.

## 存量安装的侧栏行为

![Paseo 侧栏中的蓝色机器人和「1 个子 Agent 运行中」](preview.png)

默认侧栏和「会话管理」都在工作区标题下用 Paseo 的蓝色机器人徽章显示「N 个子 Agent 运行中」。主会话或任何后代有定时心跳时，其所有者计入人数，旁边显示绿色波形和「心跳」，两次唤醒之间也可见。一个 Agent 有多个心跳、同时执行或经由祖先汇总都只算一次。只剩主会话执行时由 Paseo 显示原生蓝圈。Paseo 派发的子会话通过实时订阅更新。验收 Agent 在另一个工作区执行时，也会计入父工作区。设备同时连接两个安装了插件的 daemon 时，会按主机和 Agent ID 关联。心跳、provider 子 Agent 和 Ubuntu 上的 AGY worker 约每五秒核对一次。

要让标题左边的灰点在子会话运行时变为蓝圈，请选择 **设置 → 侧边栏 → 侧边栏视图 → 会话管理**。默认视图的主状态点由 Paseo 绘制，插件通过标题下的徽章显示数量。子会话完成后，两处都会清除对应的运行提示。

## 调整工作区列表

1. 在 Paseo 的 **设置 → 侧边栏 → 侧边栏视图** 选择 **会话管理**。
2. 点工作区列表右上的调节按钮，也可以打开 **设置 → 当前主机 → 插件 → 会话管理 → 工作区布局**。
3. 可先选择紧凑、标准或宽松预设，再调整项目组间距、工作区行间距、标题字号、文字行距、标题行数和排序。Git 分支、目录、标签、最近活动时间、Git 增删行数、子 Agent 数量和心跳文字可分别开关。

设置页带预览和恢复默认布局。设备各自保存外观，同一设备上的主机共享布局。自定义列表支持展开和折叠项目、打开工作区，按置顶和最近活动或名称排列。需要使用 Paseo 的原生拖拽或行菜单时，在侧栏视图选择「默认」。默认列表也显示活动徽章。

## 恢复关闭的会话

在命令面板选择「重新打开已关闭的会话」，或在工作区打开「已关闭的会话」面板。有多条记录时，可在面板内按会话名称、服务商或模型搜索。可设置每个工作区的历史条数和入口开关。升级会继承旧 `tab-recovery` 插件的历史条数和启用偏好。两个插件同时启用时只有旧插件注册恢复入口。关闭旧面板、停用旧插件后，新面板即可接手。归档历史保存在 daemon。
