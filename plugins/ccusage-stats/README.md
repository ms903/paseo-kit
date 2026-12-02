# ccusage-stats

Token usage and estimated cost of your coding agents, powered by ccusage.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="preview/session-dark.png">
  <img src="preview/session-light.png" width="320" alt="Session overview with separate first-token and output-speed cards">
</picture>

See [OVERVIEW.md](OVERVIEW.md) for what it shows, how it works and its limits.

## 会话性能

在会话输入栏点 **Token Usage**（空闲时可显示为 **Usage**）。「概览」并排显示首 token 延迟和输出速度，下方的色条列出输入、输出和缓存用量。桌面弹窗将总量和费用排在回合明细前，展开明细可用两列比较耗时。进入插件设置的「输入栏速度口径」可让输入栏在运行期间持续显示首 token 延迟。打开「Agent 活动」可在当前会话和本机正在工作的 Agent 之间切换。「性能诊断」对比过去 14 天的同模型记录。有 AGY 原始记录时，点「AGY 请求」可查看请求级数据。

| 开源功能 | 在 Paseo Kit 中的位置和口径 |
| --- | --- |
| Agent 与子 Agent 状态 | 会话用量面板。分别展示生成、执行工具、等待输入、运行阶段未知和空闲。合并 Paseo 委派的 Agent 和服务商原生子 Agent。Ubuntu 上，AGY 内部 worker 还可按本地数据库的父会话和步骤状态识别。模型、推理档位、Fast 等执行模式按实际可见的元数据显示。 |
| 首段延迟和输出速度 | 首段可包含思考。单次 TTFT、多个模型调用的平均 TTFT 及输出 tok/s 单独展示。服务商记录优先；按流式文本估算的速度带 ≈。 |
| 思考与工具 | AGY 有完整 planner 记录时，思考吞吐等于思考 token 总数除以对应请求总时长。流式思考估算使用连续思考片段。并行工具的计时区间取并集，Paseo 观测的成功率为成功次数除以成功与失败次数之和，排除取消和交互提问。 |
| 本机历史对比 | 用今日之前 14 个完整 UTC 日的同服务商、同模型、同口径数据做对照。诊断按指标给出样本数。缓存有原始计数时按 token 加权，工具成功率按调用次数加权。 |
| Antigravity 请求记录 | 在最近有记录的一小时内汇总所选会话和模型的本地请求，独立显示服务商 TTFT、解码、缓存和可读取的思考速度。这个时间窗可包含多个回合。 |

启用「显示会话性能」后，daemon 即使在客户端关闭时也会收集新回合。打开诊断会限量补读已有时间线中带模型名的原生指标。观察开始前已合并的流片段经常缺少首段时间；没有足够依据时显示横线。daemon 的性能索引保留 45 天，仅保存标识、模型、时间和数值。

移植参考为 Agent Speed 的 Linux 性能统计和 AGY 数据格式，输入栏实时测量沿用 Turn Speed。两个项目的 MIT 许可证均随插件提供。[Agent Speed 指标规范](https://github.com/zoefix/agent-speed/blob/1f4ee5859c3a8556d90c6d17105464755caefa0c/spec/METRICS.md) · [Agent Speed MIT](server/licenses/agent-speed-MIT.txt) · [Turn Speed MIT](client/turn-speed/LICENSE)

### 界面来源

会话面板直接移植 Tremor Blocks 的指标卡、状态列表和变化徽章，用 React Native 实现浅色与深色界面。概览的 token 色条来自同一项目。对比中的箭头表示数值变化方向，缓存命中率和工具成功率的差值使用百分点。截图使用测试会话的数据。[指标卡](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/content/components/kpi-cards/kpi-card-24.tsx) · [Token 构成](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/content/components/kpi-cards/kpi-card-21.tsx) · [Agent 状态](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/content/components/grid-lists/grid-list-06.tsx) · [变化徽章](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/content/components/kpi-cards/kpi-card-06.tsx) · [MIT 许可证](client/tremor/LICENSE)

[Agent 活动截图](preview/session-agents.png) · [14 天对比截图](preview/session-diagnostics.png)

## Filter the report by agent

Open the full **Token usage** report and use **All agents** next to the period controls. Pick a source such as Codex or OpenCode. The totals, estimated cost, history, model breakdown, and sessions follow that choice. The filter stays selected when you change the period or refresh usage. Use the clear button to return to the combined report.

Hover or focus a history column to read a period and its value. Tap a column to select that period throughout the report. The KPI mini-charts end at the selected period. Under **By model**, switching between **Tokens** and **Cost** changes the ranking, values, and shares together. The list adapts the label-over-bar layout from Tremor Blocks. [BarList (MIT)](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/components/BarList.tsx)

<img src="preview/report-agent-filter.png" width="320" alt="Narrow Token Usage report filtered to Claude Code with its own totals and history">

## Antigravity analysis

In Token Usage, select **Antigravity**. Compare the last 24 hours, 7 days, or 30 days. Filter by conversation scope, saved account attribution, or model, and inspect daily activity, requests, estimated cost, cache hit rate, output speed, or first-token latency. Timings are shown when they are present in the provider's records. Custom prices apply to AGY totals in both views.

## Install

```bash
paseo plugin install github:ms903/paseo-kit:plugins/ccusage-stats
```

Or from a local clone of [paseo-kit](../../README.md):

```bash
cd plugins/ccusage-stats && npm install
paseo plugin install "$PWD"
```

Requires Paseo 0.11.1 or later with plugins enabled on the daemon.

## Develop

```bash
npm run typecheck
paseo plugin reload ccusage-stats
paseo plugin logs ccusage-stats
```

### Try the smaller native scanner

Run `npm run build:scanner` in the plugin directory registered with the Paseo daemon. The build uses Node.js, Git, curl, rustup, and a C toolchain. It takes the ccusage version from `package.json`, checks out the matching upstream tag, and builds the offline JSON entry point with the upstream Rust toolchain, Cargo lockfile, and pricing snapshots. The plugin selects the resulting executable for that version. A normal plugin install uses the platform binary from npm.

To update the scanner, update the exact npm dependency and its lockfile. The scanner workflow rebuilds the entry point against that same release and compares its daily and session JSON with the official package on a test fixture. Run `npm run check:scanner` in a test environment to repeat the comparison.
