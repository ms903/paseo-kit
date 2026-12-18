# ccusage-stats

Token usage and estimated cost of your coding agents across connected Paseo hosts, powered by ccusage.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="preview/session-dark.png">
  <img src="preview/session-light.png" width="320" alt="Session overview with separate first-token and output-speed cards">
</picture>

See [OVERVIEW.md](OVERVIEW.md) for what it shows, how it works and its limits.

## 跨主机汇总与主机筛选

当客户端连接多台启用 `ccusage-stats` 的 Paseo daemon 时，侧栏底栏默认实时汇总全部在线就绪主机的今日 Token 与估算费用，并在部分主机离线或未安装插件时以紧凑角标（如 `3/4`）提示在线覆盖范围。

- **侧栏弹窗与主面板范围切换**：可在「全部主机」与任意单台主机之间即时切换（各主机带就绪／离线／插件未就绪状态标识），弹窗在多机汇总态下附带按主机贡献摘要并把当前周期与主机筛选透传至主面板。
- **按主机对比与容错刷新**：总览视图在多机汇总态下提供「按主机」Token／费用排行（点击主机可切入单机视图）；顶部「刷新」与「更新价格」并发触发所选范围内的在线主机，单机失败时以非阻塞告警提示而不遮挡其余健康主机的数据。
- **跨主机会话性能与请求记录**：会话列表与请求记录看板按时间合并多机条目并标注所属主机徽章；展开远端会话时通过对应主机的对等 RPC 读取会话速度、14 天诊断、活动列表与 AGY 请求计时，且请求记录只读会话预览与「打开会话」跳转均精确路由至该记录所属的远端主机。

## Orchestrator 用量

Antigravity 的统计按每次实际生成记录归属模型。一次会话使用 Neon Planner 和 Hydrogen Executor 时，两者分别出现在模型明细里；切换模型后的记录按各自的模型计算。用量包括输入、缓存读取和输出 token，输出包含思考 token。费用按对应模型的 API 价格估算，无法确定价格的记录显示横线。更新后自动重建旧汇总。

在 **Token Usage → Antigravity** 按模型筛选，或在会话详情中查看模型明细。此实现核对了 Agent Speed 的 SQLite 记录结构、agy-hud 的 token 字段及 tokscale 的固定路由标识。[Agent Speed](https://github.com/zoefix/agent-speed/blob/main/spec/research/antigravity.md) · [agy-hud](https://github.com/franksde/agy-hud/blob/main/src/tokenMetrics.ts) · [模型标识](https://github.com/junhoyeo/tokscale/blob/main/crates/tokscale-core/src/pricing/aliases.rs)

运行时更新到 ccusage 20.1.2，已在 Paseo 0.19.1 daemon 验证。2026-12-04 核对的 Antigravity CLI 稳定版为 1.5.24。[Paseo 0.19.1](https://github.com/getpaseo/paseo/releases/tag/v0.19.1) · [AGY 1.5.24](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.24)

## 会话性能

在会话输入栏点 **Token Usage**（空闲时可显示为 **Usage**）。「概览」并排显示首 token 延迟和输出速度，下方的色条列出输入、输出和缓存用量。桌面弹窗固定标题栏并可流畅滚动，将总量和费用排在回合明细前，展开明细可用两列比较耗时。进入插件设置的「输入栏速度口径」可让输入栏在运行期间持续显示首 token 延迟。打开「Agent 活动」可在一张主会话紧凑卡与下方聚合子代理列表中直接查看当前会话树成员的实时阶段、模型、执行模式与思考吞吐。「性能诊断」以固定 2×3 六宫格展示首 token 延迟（多步回合附带步均延迟）、输出速度、思考吞吐、工具耗时、工具成功率与缓存命中率，并与过去 14 天的同模型记录对比；单回合缺少某项实测值时会明确标注「本回合无工具」「本回合无思考」「仅回合视图统计」「测量中…」或「未上报」，并继续保留近 14 天同模型历史均值与样本数。有 AGY 原始记录时，点「AGY 请求」可查看请求级数据。

| 开源功能 | 在 Paseo Kit 中的位置和口径 |
| --- | --- |
| Agent 与子 Agent 状态 | 会话用量面板。分别展示生成、执行工具、等待输入、运行阶段未知和空闲。合并 Paseo 委派的 Agent 和服务商原生子 Agent。Ubuntu 上，AGY 内部 worker 还可按本地数据库的父会话和步骤状态识别。模型、推理档位、Fast 等执行模式按实际可见的元数据显示。 |
| 首段延迟和输出速度 | 首段可包含思考。单次 TTFT 与输出 tok/s 单独展示，多步模型调用的平均请求 TTFT 以附注并入首 token 延迟卡片。服务商记录优先；按流式文本估算的速度带 ≈。 |
| 思考与工具 | AGY 有完整 planner 记录时，思考吞吐等于思考 token 总数除以对应请求总时长；Codex rollout 与流式观测也可补充思考与工具耗时。并行工具的计时区间取并集（推断区间带 ≈），Paseo 观测的成功率为成功次数除以成功与失败次数之和，排除取消和交互提问。 |
| 本机历史对比 | 用今日之前 14 个完整 UTC 日的同服务商、同模型数据做对照，即使当回合无工具或无思考也保留 14 天历史均值与样本数；涨跌幅徽章仅在同口径时显示。缓存有原始计数时按 token 加权，工具成功率按调用次数加权。 |
| Antigravity 请求记录 | 在最近有记录的一小时内汇总所选会话和模型的本地请求，独立显示服务商 TTFT、解码、缓存和可读取的思考速度。这个时间窗可包含多个回合。 |

启用「显示会话性能」后，daemon 即使在客户端关闭时也会收集新回合，并在读取诊断时结合 Antigravity、Codex 与 Grok 的本地原生记录补齐历史性能。观察开始前已合并的流片段可能缺少部分指标；缺少实测值时会按原因说明状态而非空白横线。daemon 的性能索引保留 45 天，仅保存标识、模型、时间和数值。

移植参考为 Agent Speed 的 Linux 性能统计和 AGY 数据格式，输入栏实时测量沿用 Turn Speed。两个项目的 MIT 许可证均随插件提供。[Agent Speed 指标规范](https://github.com/zoefix/agent-speed/blob/1f4ee5859c3a8556d90c6d17105464755caefa0c/spec/METRICS.md) · [Agent Speed MIT](server/licenses/agent-speed-MIT.txt) · [Turn Speed MIT](client/turn-speed/LICENSE)

### 界面来源

会话面板直接移植 Tremor Blocks 的指标卡、状态列表和变化徽章，用 React Native 实现浅色与深色界面。概览的 token 色条来自同一项目。对比中的箭头表示数值变化方向，缓存命中率和工具成功率的差值使用百分点。截图使用测试会话的数据。[指标卡](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/content/components/kpi-cards/kpi-card-24.tsx) · [Token 构成](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/content/components/kpi-cards/kpi-card-21.tsx) · [Agent 状态](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/content/components/grid-lists/grid-list-06.tsx) · [变化徽章](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/content/components/kpi-cards/kpi-card-06.tsx) · [MIT 许可证](client/tremor/LICENSE)

[Agent 活动截图](preview/session-agents.png) · [14 天对比截图](preview/session-diagnostics.png)

侧栏色条和紧凑用量弹窗借鉴 [Tremor CategoryBar](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/components/CategoryBar.tsx) 与上述 KPI 卡片。token 和费用并排显示，刷新位于标题旁。历史费用完整时，色条显示费用构成和日常参考线；价格未知、费用为零或历史仍在扫描时，继续显示各 Agent 的 token 构成。刚开始读取且只有总量时保留中性轨道。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="preview/sidebar-dark.png">
  <img src="preview/sidebar-light.png" width="336" alt="Compact Token Usage popover with totals, a history chart and aligned agent rows">
</picture>

[手机面板](preview/sidebar-mobile.png) · [侧栏色条](preview/footer-light.png)

## Filter the report by agent

Open the full **Token usage** report and use **All agents** next to the period controls. Pick a source such as Codex or OpenCode. The totals, estimated cost, history, model breakdown, and sessions follow that choice. The filter stays selected when you change the period or refresh usage. Use the clear button to return to the combined report.

Hover or focus a history column to read a period and its value. Tap a column to select that period throughout the report. The KPI mini-charts end at the selected period. Under **By model**, switching between **Tokens** and **Cost** changes the ranking, values, and shares together. The list adapts the label-over-bar layout from Tremor Blocks. [BarList (MIT)](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/components/BarList.tsx)

<img src="preview/report-agent-filter.png" width="320" alt="Narrow Token Usage report filtered to Claude Code with its own totals and history">

## Antigravity analysis

In Token Usage, select **Antigravity**. Compare the last 24 hours, 7 days, or 30 days. Filter by conversation scope, saved account attribution, or model, and inspect daily activity, requests, estimated cost, cache hit rate, output speed, or first-token latency. Timings are shown when they are present in the provider's records. Custom prices apply to AGY totals in both views.

## Request records

Open **Token Usage → Request records**, or **Request records** in the command palette. A matched Antigravity, Codex or Grok session also links to its own records from the Usage popover.

The compact table adapts [Agy Powertools' request-event UI](https://github.com/WhiteBr1ck/agy-powertools/blob/8042a511385aaa97b8b912504720a3bd071d212d/lib/native-panels.js) and its [cache and speed calculations](https://github.com/WhiteBr1ck/agy-powertools/blob/8042a511385aaa97b8b912504720a3bd071d212d/lib/dashboard.mjs), with the MIT license included. Filter by agent, date range, model, conversation, saved account or result. Search model and conversation names, sort by time or cache hit rate, and page through the index. Select a row for timing and cost bases, error details, copying, or opening its Paseo conversation. Phones use expandable compact rows.

| Source | Record granularity | Timing and cost |
| --- | --- | --- |
| Antigravity | Native generations, including served Planner / Executor models and failures | Native first-token and streaming timings; existing AGY price overrides apply |
| Codex | Per-call token events, deduplicated against response usage records | Timings when explicitly recorded; context tiers and execution-tier prices apply |
| Grok Build | Completed turn, split by the reported model; marked **Turn aggregate** | Recorded invoice ticks take priority; turn timestamps provide turn-level response latency and throughput |

Missing counters or timings display `—`. Cache alerts compare the same provider, conversation, account and model, before filtering or pagination. Cold starts, known compaction, long gaps and smaller contexts reset or exclude the comparison. The index reads native logs and databases without modifying them and persists metadata only in the daemon cache. It refreshes changed files in the background; the page shows progress and any sources or records that could not be refreshed. Records cover the last 90 days.

[Sources, design and validation](../../docs/request-records.md)

## Install

```bash
paseo plugin install git:ms903/paseo-kit:plugins/ccusage-stats
```

Or from a local clone of [paseo-kit](../../README.md):

```bash
cd plugins/ccusage-stats && npm install
paseo plugin install "$PWD"
```

Requires Paseo 0.21.0 or later (App 0.20.0+) with plugins enabled on each daemon.

## Develop

```bash
npm run typecheck
paseo plugin reload ccusage-stats
paseo plugin logs ccusage-stats
```

### Try the smaller native scanner

Run `npm run build:scanner` in the plugin directory registered with the Paseo daemon. The build uses Node.js, Git, curl, rustup, and a C toolchain. It takes the ccusage version from `package.json`, checks out the matching upstream tag, and builds the offline JSON entry point with the upstream Rust toolchain, Cargo lockfile, and pricing snapshots. The plugin selects the resulting executable for that version. A normal plugin install uses the platform binary from npm.

To update the scanner, update the exact npm dependency and its lockfile. The scanner workflow rebuilds the entry point against that same release and compares its daily and session JSON with the official package on a test fixture. Run `npm run check:scanner` in a test environment to repeat the comparison.
