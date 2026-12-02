# 插件界面

| 插件 | 版本 | 在 Paseo 中可以看到的变化 |
| --- | --- | --- |
| Antigravity 工作台 | 0.7.1 | 账号按模型组显示 5 小时和每周剩余额度，0% 与暂缺的读数分别显示。每个账号独立刷新，子会话继承父会话有效账号。产物面板支持按文件名、目录与 Agent 筛选。 |
| Token Usage | 0.4.2 | 总览中的 token、费用、输出和缓存各用一种颜色。点卡片切换历史图。桌面会话弹窗并排显示首 token 延迟与输出速度，下方可直接查看用量，展开回合明细可并排比较各项耗时。 |
| [Colab 状态](../plugins/colab-status) | 0.2.0 | 左下角显示剩余 CU 和活动机器数。详情中可对照账号色标看余额分布，并查看近期 CU/h 变化。 |
| 主机监控 | 0.1.2 | 多卡底栏显示「4/8 活跃」。点开可看平均、峰值和每张 GPU 的负载、显存与温度。CPU 与内存卡显示当前值、近期趋势与容量。 |
| 会话管理 | 0.3.2 | 侧栏选中行有竖向标记。紧凑、标准、宽松三个预设可以直接点选，设置页即时预览。跨工作区的运行子会话也会点亮父工作区蓝圈，标题下显示人数和心跳。 |
| 文件下载 | 0.1.2 | 下载列表同时显示文件名、目录和进度。取消、失败、完成各有图标，右侧可重试、复制路径或移除。窄屏网页的文件预览也能直接下载。 |
| 媒体工作室 | 0.1.2 | 批注列表显示视频缩略图、批注和时间码，点按可跳到对应位置。窄面板可以点播放器的批注按钮打开列表。路径与工具配置可展开。 |
| LaTeX Companion | 1.1.2 | Better Paseo 接管回复后，正文、表格和嵌套列表都可排版公式。网页及桌面可在设置中预览字号。 |
| Antigravity Artifacts | 0.2.2 | 独立版和工作台内置版使用同一文件列表布局。文件名优先，目录、来源 Agent 与大小分列，窄屏从预览返回列表。 |
| Tab Recovery | 0.1.2 | 独立版和会话管理内置版均将已关闭会话排成可点击的列表，显示模型、关闭时间和恢复操作。 |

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
| [Vidstack · Chapters Menu](https://github.com/vidstack/player/blob/0133da67e4f84a5aaad59c63853b12c6cda0a6a9/packages/react/src/components/layouts/default/ui/menus/chapters-menu.tsx) | 媒体批注的缩略图、标题、时间码和跳转。缩略图复用时间轴已取回的视频帧。 |
| [shadcn/ui · Field](https://github.com/shadcn-ui/ui/blob/c1ead5c92572ce6e95dc7bb3221feaf2b3aa59a7/apps/v4/registry/new-york-v4/ui/field.tsx) | 会话布局和公式设置的字段分组、标签与响应式选择控件。 |

这些插件通过 React Native 或 Paseo SDK 绘制控件。各插件随包提供相应的 MIT 许可。注册表按插件版本更新。[安装与迁移](plugin-registry.md)

会话管理的运行圈使用 Paseo 的中心点、旋转圆弧和 900 毫秒周期，并跟随设备的减少动态效果设置。[Paseo StatusRing](https://github.com/getpaseo/paseo/tree/v0.18.2/packages/app/src/components/status-ring)
