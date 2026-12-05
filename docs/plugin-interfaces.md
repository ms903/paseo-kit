# 插件界面

| 插件 | 版本 | 在 Paseo 中可以看到的变化 |
| --- | --- | --- |
| Antigravity 工作台 | 0.9.0 | 移除 Orchestrator 配置面板和命令，停止在打开会话时同步模型配置。 账号额度按模型池显示 5 小时、每日或每周剩余量及重置时间。选账号时优先显示当前模型的可用额度。 [截图](images/quota-phone.png) |
| Token Usage | 0.7.0 | 新增 Antigravity、Codex、Grok 请求记录：紧凑表格、来源与模型筛选、缓存异常、费用与计时详情。手机使用可展开列表。[设计与数据口径](request-records.md) |
| [Colab 状态](../plugins/colab-status) | 0.2.0 | 左下角显示剩余 CU 和活动机器数。详情中可对照账号色标看余额分布，并查看近期 CU/h 变化。 |
| 主机监控 | 0.2.0 | 上传与下载按同一刻度上下对照，显示可比的实际速率。修复较慢刷新间隔导致速率或 CPU 用量误报为零的问题。 [截图](images/network-traffic.png) |
| 会话管理 | 0.4.0 | 可在已关闭会话中按标题、模型和服务商搜索；多个关键词可组合匹配，保留最近关闭的顺序。 [截图](images/closed-session-filter.png) |
| 文件下载 | 0.2.1 | 将进行中的下载置顶，单独列出历史记录。清理历史时仍可查看和取消活动下载。 [截图](images/download-queue.png) |
| 媒体工作室 | 0.2.0 | 传输队列可展开查看完整列表，正在进行和可续传的任务都有入口。 [截图](images/media-transfers.png) |
| LaTeX Companion | 1.1.3 | 在设置页的表格单元格内实时预览字号和公式开关。 [截图](images/formula-settings.png) |
| Antigravity Artifacts | 0.2.2 | 独立版和工作台内置版使用同一文件列表布局。文件名优先，目录、来源 Agent 与大小分列，窄屏从预览返回列表。 |
| Tab Recovery | 0.2.0 | 独立版的已关闭会话面板同步支持标题、模型和服务商搜索。 |

## 在 Paseo 中的效果

用两个工作区验证时，验收会话在第二个工作区运行，父工作区立即出现蓝圈和人数。子会话完成后，蓝圈和人数随即消失。

![工作中的验收会话在父工作区显示蓝圈和一个子 Agent](images/working-child-row.png)

[Colab 侧栏状态](../plugins/colab-status/assets/sidebar.png) · [Colab 各账号与运行中机器](../plugins/colab-status/assets/panel.png) · [八张 GPU 的负载分布](images/gpu-activity.png) · [嵌套列表中的公式](../plugins/paseo-latex-companion/preview.png) · [手机宽度的账号额度](images/quota-phone.png) · [媒体批注与时间码](images/media-note-list.png)

## 开源设计来源

| 原组件 | 移植到插件的部分 |
| --- | --- |
| [Primer React · ActionList](https://github.com/primer/react/blob/b417a8fa564eafce70ee4633cbcb5a01d41d83fb/packages/react/src/ActionList/ActionList.module.css) | 文件、产物和会话的起始图标、主副标题、右侧操作与选中标记。 |
| [Tremor Blocks · KPI Cards](https://github.com/tremorlabs/tremor-blocks/tree/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/content/components/kpi-cards) | 额度、用量和主机监控中的数值层级、进度条和趋势。 |
| [Tremor Blocks · KPI Card 01](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/content/components/kpi-cards/kpi-card-01.tsx) · [Grid List 06](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/content/components/grid-lists/grid-list-06.tsx) | Colab 状态中的额度数值、副指标和机器状态标记。 |
| [Tremor Blocks · BarList](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/components/BarList.tsx) | Token Usage 展示模型排行的横条、数值和占比。 |
| [Agy Powertools · Events](https://github.com/WhiteBr1ck/agy-powertools/blob/8042a511385aaa97b8b912504720a3bd071d212d/lib/native-panels.js) | Token Usage 请求记录的密集表格、速度与延迟双行单元格、筛选和缓存异常标记。 |
| [btop · Network panel](https://github.com/aristocratos/btop/blob/dff655f59e11bd0a571df43ca9128a96466c35bf/src/btop_draw.cpp) | 主机监控借鉴其上下分向网络图，两个方向采用相同的速率刻度。 |
| [Vidstack · Chapters Menu](https://github.com/vidstack/player/blob/0133da67e4f84a5aaad59c63853b12c6cda0a6a9/packages/react/src/components/layouts/default/ui/menus/chapters-menu.tsx) | 媒体批注的缩略图、标题、时间码和跳转。缩略图复用时间轴已取回的视频帧。 |
| [shadcn/ui · Field](https://github.com/shadcn-ui/ui/blob/c1ead5c92572ce6e95dc7bb3221feaf2b3aa59a7/apps/v4/registry/new-york-v4/ui/field.tsx) | 会话布局和公式设置的字段分组、标签与响应式选择控件。 |

这些插件通过 React Native 或 Paseo SDK 绘制控件。各插件随包提供相应的 MIT 许可。注册表按插件版本更新。[安装与迁移](plugin-registry.md)

会话管理的运行圈使用 Paseo 的中心点、旋转圆弧和 900 毫秒周期，并跟随设备的减少动态效果设置。[Paseo StatusRing](https://github.com/getpaseo/paseo/tree/v0.18.2/packages/app/src/components/status-ring)
