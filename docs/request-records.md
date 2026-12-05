# 请求记录

入口为 **Token Usage → 请求记录**。命令面板可直接打开；已匹配的 Antigravity、Codex、Grok 会话也可从用量弹层查看自己的记录。

## 设计来源

直接移植、适配 [Agy Powertools 的 Events 表格](https://github.com/WhiteBr1ck/agy-powertools/blob/8042a511385aaa97b8b912504720a3bd071d212d/lib/native-panels.js)的列顺序、数字右对齐、速度与延迟双行单元格、语义状态标记和按需详情。[缓存异常与速度算法](https://github.com/WhiteBr1ck/agy-powertools/blob/8042a511385aaa97b8b912504720a3bd071d212d/lib/dashboard.mjs)来自同一提交；MIT 声明随插件保留。

桌面使用紧凑筛选栏和密集表格，手机使用可展开的列表。颜色跟随 Paseo 主题：成功使用绿色，错误使用红色，缓存异常使用琥珀色；异常标记落在缓存列，主体数字保持正常对比度。数字采用等宽数字样式。口径与缺失数据的解释放入详情，不占用主表。

![桌面请求记录](../plugins/ccusage-stats/assets/requests.png)

## 三种原生来源

| 来源 | 读取位置 | 记录规则 |
| --- | --- | --- |
| Antigravity | `$GEMINI_DIR/antigravity*/conversations/*.db` | 只读 SQLite 和 WAL。解析 `gen_metadata` 的实际模型、用量、计时及错误；压缩步骤作为缓存比较边界 |
| Codex | `$CODEX_HOME/sessions` 和 `archived_sessions` | 支持 JSONL 与当前 Node 支持的 Zstd。优先逐调用用量；去重 response 记录与 token_count 镜像；分叉不重复计算继承的历史 |
| Grok Build | `$GROK_HOME/sessions/*/*/updates.jsonl` | 读取 `turn_completed` 的 `modelUsage`；不重复加上聚合总量或已含在输出中的 reasoning。按模型拆分回合，保留「回合汇总」标记 |

未设置环境变量时使用各 CLI 的默认目录。Grok 的格式和计费单位对照 [ccusage 的原生适配器说明](https://github.com/ccusage/ccusage/blob/59e1eb55ad9961dd9c9c634fd99d8eefe87978a2/rust/adapters/grok/README.md)。一个 `costUsdTicks` 为 `1e-10 USD`，已有费用优先于估算；缺失时使用基础 API 价格估算回合，不能用回合输入总量推断单次请求的长上下文价格档位。

Antigravity 沿用工作台的历史账号归属及父会话归属。已知账号切换、不同来源和模型之间不比较缓存。无法确认的账号保持未知。

## 数据口径与索引

- 输入、缓存读取和缓存写入分开计数，避免对已包含缓存的原生输入重复相加。
- 正常流式请求优先使用输出阶段用时；短尾缓冲回退至整体请求用时。Grok 回合吞吐单独标记，不充当纯生成速度。没有计时的 Codex 历史记录保留空值。
- 缓存判断使用完整时间序列，再执行筛选、排序与分页。需要已观察到缓存复用，检查三分钟内的大幅下降；压缩、上下文缩小和不同账号均有边界处理。
- 独立 SQLite 索引只保存元数据，不复制会话正文。扫描发生在后台，复用文件指纹；JSONL 按流读取，AGY 解析在子进程执行。损坏、超预算或无法访问的来源保留上次数据，并在界面标记未更新。
- 查询使用参数化 SQL，分页为每页 40 条。记录保留 90 天，搜索、筛选、排序和账号归属不会改变现有统计总表。

## 验证

回归覆盖原生事件去重、分叉、缓存拆分、多模型回合、Grok 费用 ticks、未知计时、异常边界、AGY WAL 只读、缓存持久化、分页、标题搜索和跨账号隔离。Ubuntu 的 Paseo 0.19.1 隔离 daemon 使用三种原生格式的模拟日志验证了 RPC。

使用同一隔离 daemon 的真实 Paseo 网页验证了筛选、分页、搜索、详情、跳转原生会话及会话内入口；覆盖中英文、明暗主题、1280/1440 像素桌面与 390 像素手机视口。手机视口验证不代表实际 iOS/Android 设备测试。

请求记录自 `ccusage-stats` 0.7.0 起提供。
