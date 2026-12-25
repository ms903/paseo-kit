# 插件界面

| 插件 | 版本 | 在 Paseo 中可以看到的变化 |
| --- | --- | --- |
| Antigravity 工作台 | 0.11.5 | 升级 Paseo 0.21.3 SDK 与 `workspaceLayout`：纯插件原生子代理面板支持「并排分屏（`beside`）」「标签页」「右侧抽屉」、动态标签页标题、Zod `params.childId` 原地切换与已关闭会话停轮询（无需旧 `0.18` 补丁）；子代理执行轨迹默认保持 512 KiB / 120 条轻量首屏读取，并在截断提示卡中提供「加载更早记录」（渐进扩窗）与「加载全部轨迹」（最高 16 MiB / 2,000 条，含 4 MiB 总响应文本预算保护）、一键收起回「仅看最近 120 条」以及单条长工具输出按需「展开完整输出」（最高 16 KiB）；全量迁移异步 `addHook` 与必选插件保护；草稿切换 provider 自动清理残留账号 metadata，子代理浮窗消除双态叠加并以结构化 `unavailable` 状态替代轮询报错；保留「账号」胶囊常驻，「任务」与「子代理」胶囊改用声明式 `addComposerPillItem` + `ComposerPill` 按需显示（无任务／无内置子代理时自动隐藏并停止空闲后台轮询，触发 `update_steps` 或 `invoke_subagent` / `/swarm` 后即时浮现）；额度、换号、任务与子代理四处浮层统一接入 `PopoverShell` 安全边距、移动端底部抽屉自适应最大高度与嵌套滚动约束以及下沉无框 `inset` 卡片，消除双重贴边描边与手机端无法下滑问题。[截图](images/quota-phone.png) |
| Token Usage | 0.10.2 | 默认跨所有已连接就绪主机实时汇总侧栏今日用量与费用、总览趋势、会话列表与请求记录，支持「全部主机／单机」范围筛选、「按主机」分布排行、远端会话速度与诊断对等 RPC 路由及跨主机只读预览与会话跳转；接入 Antigravity 内置子代理（`invoke_subagent`）与原生 `/swarm` worker 树发现（带目录/文件指纹缓存与防软硬链校验）及 `.db` 按需即时预热，输入栏胶囊、会话用量弹窗「整棵会话树／仅本会话」与「子代理明细」、会话列表折叠归并、会话树请求记录（含 `fork` 模式 Swarm worker 父账号归属继承与安全只读绑定）及「Agent 活动」面板完整涵盖全部内置子代理；「性能诊断」采用固定 6 宫格、清晰缺失原因与独立 14 天同模型均值底注（补齐 Antigravity / Codex / Grok 原生回填），浮层固定顶底栏与移动端底部抽屉最大高度约束确保可完整顺畅下滑且底栏不被裁切。[设计与数据口径](request-records.md) |
| [Colab 状态](../plugins/colab-status) | 0.2.4 | 左下角显示剩余 CU 和活动机器数，详情对照账号色标看余额分布与近期 CU/h 曲线；弹窗换用 `PopoverShell` 舒适外边距、移动端底部抽屉最大高度滚动约束与 `inset` 下沉卡片，消除账号卡与宿主弹窗外框贴边重叠。 |
| 主机监控 | 0.2.4 | 上传与下载按同一刻度上下对照显示实际速率，修复慢采样率下速率与 CPU 误报为零；侧栏浮层移除硬编码底色并改用 `PopoverShell`（含移动端抽屉最大高度与嵌套滚动约束）与下沉指标卡，折线与基线留出舒适退距。[截图](images/network-traffic.png) |
| 文件下载 | 0.3.2 | 将进行中的下载置顶并单独列出历史记录，清理历史时仍可查看和取消活动下载；同步最新共享 `client/ui-kit.tsx` 浮层壳与统一历史面板顶栏、分组标题及列表卡片边距。[截图](images/download-queue.png) |
| 媒体工作室 | 0.3.2 | 传输队列可展开查看完整列表并提供进行中与可续传任务入口；同步最新共享 `client/ui-kit.tsx` 浮层壳并精修工作区媒体面板、时间轴卡片与设置页的边距和分隔线层级。[截图](images/media-transfers.png) |
| LaTeX Companion | 1.2.3 | 在设置页的表格单元格内实时预览字号和公式开关，同步最新共享 `client/ui-kit.tsx` 并优化预览卡片的表格细分隔线与单选组呼吸间距。[截图](images/formula-settings.png) |
| 会话管理（退役归档 · 兼容保留） | 0.5.1 | Paseo `0.21+` 已在侧栏原生显示子 Agent 和定时心跳计数，输入框上方的心跳胶囊可打开「管理心跳」。仅为存量安装保留自定义侧栏和[已关闭会话搜索](images/closed-session-filter.png)。 |
| Antigravity Artifacts（兼容旧版） | 0.2.3 | 已并入 Antigravity 工作台，目录仅作存量安装升级兼容保留。同步升级至 Paseo 0.21.3 SDK（`workspaceLayout.open`、`paseo >= 0.20.0`、`app >= 0.20.0`），独立版和工作台内置版共用同一文件列表布局。 |
| Tab Recovery（兼容旧版） | 0.2.2 | 已并入会话管理，目录仅作存量安装升级兼容保留。独立版的已关闭会话面板同步支持标题、模型和服务商搜索。 |

## 在 Paseo 中的效果

用两个工作区验证时，验收会话在第二个工作区运行，父工作区立即出现蓝圈和人数。子会话完成后，蓝圈和人数随即消失。

![工作中的验收会话在父工作区显示蓝圈和一个子 Agent](images/working-child-row.png)

[Colab 侧栏状态](../plugins/colab-status/assets/sidebar.png) · [Colab 各账号与运行中机器](../plugins/colab-status/assets/panel.png) · [八张 GPU 的负载分布](images/gpu-activity.png) · [嵌套列表中的公式](../plugins/paseo-latex-companion/preview.png) · [手机宽度的账号额度](images/quota-phone.png) · [媒体批注与时间码](images/media-note-list.png)

## 开源设计来源

| 开源项目与组件 | 许可证 | 对应插件与借鉴边界 |
| --- | --- | --- |
| [WhiteBr1ck/agy-powertools · Events / dashboard](https://github.com/WhiteBr1ck/agy-powertools/blob/8042a511385aaa97b8b912504720a3bd071d212d/lib/native-panels.js) | MIT | `ccusage-stats` 请求记录的紧凑表格、速度与延迟双行单元格、筛选交互与缓存异常判定（移植适配，随插件附 MIT 许可）。 |
| [zoefix/agent-speed · Metrics / Antigravity](https://github.com/zoefix/agent-speed/blob/1f4ee5859c3a8556d90c6d17105464755caefa0c/spec/METRICS.md) | MIT | `ccusage-stats` 首 token 延迟（TTFT）、14 日性能诊断基线、Agent 运行状态口径与 AGY SQLite / planner 元数据解析（移植适配，随插件附 MIT 许可）。 |
| [Drenalol/paseo-turn-speed](https://github.com/Drenalol/paseo-turn-speed) | MIT | `ccusage-stats` 实时回合 token 输出速度表实现（集成代码，随插件附 MIT 许可）。 |
| [Tremor Blocks · KPI Cards / Tabs / CategoryBar / BarList / Grid List / ProgressBar](https://github.com/tremorlabs/tremor-blocks/tree/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/content/components/kpi-cards) | MIT | `ccusage-stats`、`colab-status`、`antigravity-accounts`、`host-monitor` 的指标卡、标签页、排行条（[BarList](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/components/BarList.tsx)）、分段占比条（[CategoryBar](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/components/CategoryBar.tsx)）、机器/状态列表（[Grid List 06](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/content/components/grid-lists/grid-list-06.tsx)）与额度进度布局（移植至 React Native，各插件附 MIT 许可）。 |
| [shadcn/ui · Field](https://github.com/shadcn-ui/ui/blob/c1ead5c92572ce6e95dc7bb3221feaf2b3aa59a7/apps/v4/registry/new-york-v4/ui/field.tsx) · [Bar Charts](https://ui.shadcn.com/charts/bar) | MIT | `heartbeat-status` 与 `paseo-latex-companion` 移植其响应式设置表单分组（随插件附 MIT 许可）；`ccusage-stats` 堆叠柱状图参考其圆角柱形与水平参考线视觉惯例，使用 React Native 独立绘制。 |
| [Primer React · ActionList](https://github.com/primer/react/blob/b417a8fa564eafce70ee4633cbcb5a01d41d83fb/packages/react/src/ActionList/ActionList.module.css) | MIT | `heartbeat-status`、`tab-recovery`、`antigravity-accounts`、`antigravity-artifacts`、`file-download` 的文件、产物、账号与会话列表行（起始图标、主副标题、右侧操作与选中态，各插件附 MIT 许可）。 |
| [D3 Scale Chromatic · Tableau Categorical](https://d3js.org/d3-scale-chromatic/categorical#schemetableau10) | ISC | `ccusage-stats` 趋势分类色板参考 Tableau 分类配色的色相方向，自行调校浅色/深色主题 4 色色值，未拷贝 D3 源码。 |
| [aristocratos/btop · Network panel](https://github.com/aristocratos/btop/blob/dff655f59e11bd0a571df43ca9128a96466c35bf/src/btop_draw.cpp) | Apache-2.0 | `host-monitor` 上下行镜像网络流量图的设计参考（同刻度上下分向对比；TypeScript / React Native 独立实现，未拷贝 btop 源码）。 |
| [Vidstack · Chapters Menu](https://github.com/vidstack/player/blob/0133da67e4f84a5aaad59c63853b12c6cda0a6a9/packages/react/src/components/layouts/default/ui/menus/chapters-menu.tsx) | MIT | `media-studio` 媒体批注章节列表、缩略图、时间码与跳转布局（缩略图复用时间轴已取回的视频帧，随插件附 MIT 许可）。 |
| [ccusage/ccusage](https://github.com/ccusage/ccusage) | MIT | `ccusage-stats` 多 Agent 用量聚合运行时依赖（锁定 npm 包），并参考其 [原生适配器说明](https://github.com/ccusage/ccusage/blob/59e1eb55ad9961dd9c9c634fd99d8eefe87978a2/rust/adapters/grok/README.md) 核对 Codex 与 Grok 原生日志计费口径。 |

这些插件通过 React Native 或 Paseo SDK 绘制控件，随包分发对应的第三方许可证，完整版权与许可声明见根仓库 [NOTICE](../NOTICE)。注册表按插件版本更新。[安装与迁移](plugin-registry.md)

会话管理的运行圈使用 Paseo 的中心点、旋转圆弧和 900 毫秒周期，并跟随设备的减少动态效果设置。[Paseo StatusRing](https://github.com/getpaseo/paseo/tree/v0.18.2/packages/app/src/components/status-ring)
