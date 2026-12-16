import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";
const en = {
  requests: "Request records", overview: "Overview", time: "Time", model: "Model", result: "Result", speedLatency: "Speed / latency",
  input: "Input", cached: "Cache read", cache: "Cache hit", output: "Output", cost: "Cost", cacheWrite: "Cache write",
  all: "All", allModels: "All models", allAccounts: "All accounts", allSessions: "All sessions", allResults: "All results",
  scope: "Conversation scope", allScopes: "All conversations", mainScope: "Main sessions", subagentScope: "Subagents", subagentTag: "Subagent",
  summaryRequests: "Requests", summaryTokens: "Total tokens", summaryCost: "Estimated cost", summarySpeed: "Avg speed", summaryTtft: "Avg TTFT", summaryCache: "Cache hit rate",
  unattributed: "Unattributed",
  account: "Account", session: "Session", range: "Time range", day: "24 hours", week: "7 days", month: "30 days", quarter: "90 days",
  search: "Search model or conversation", refresh: "Refresh records", success: "Success", error: "Error", recorded: "Recorded",
  anomalies: "Cache anomalies", cleared: "Cleared", dropped: "Dropped", missed: "Missed", order: "Order",
  newest: "Newest first", oldest: "Oldest first", lowestCache: "Lowest cache hit", previous: "Previous page", next: "Next page",
  empty: "No matching records", noSource: "No native usage records found for this filter.", retry: "Retry", failed: "Could not load request records",
  indexing: "Indexing", sources: "sources", skipped: "Sources or records not refreshed", entries: "records", first: "First-token latency",
  turnFirst: "First response in turn", decode: "Streaming duration", duration: "Total duration", timing: "Timing basis",
  providerTiming: "Provider measurement", turnTiming: "Turn timestamps", unknown: "Unavailable", generation: "Streaming output",
  whole: "Whole request", turn: "Turn aggregate", compaction: "Compaction", basis: "Speed basis", costBasis: "Cost basis",
  invoice: "Recorded cost", estimate: "Estimated API cost", responseModel: "Native usage record", sessionModel: "Session model",
  modelBasis: "Model source", open: "Open conversation", openConversationShort: "Open session", previewConversation: "Preview conversation",
  previewTitle: "Conversation preview", readOnlyPreview: "Read-only", cacheShort: "cache",
  copy: "Copy record", copied: "Record copied", effort: "Reasoning", tier: "Service tier",
  anomaly: "Cache comparison", before: "Previous", after: "Current", gap: "Interval", details: "Request details", collapse: "Collapse record",
  filters: "Filters", byAccount: "By account", partialCost: "Partly unpriced", clearSearch: "Clear search",
  treeScopeLabel: "Session tree",
  treeBadgeOneOne: "+1 subagent · 1 session",
  treeBadgeOneMany: "+1 subagent · {{sessions}} sessions",
  treeBadgeManyOne: "+{{subagents}} subagents · 1 session",
  treeBadgeMany: "+{{subagents}} subagents · {{sessions}} sessions",
  treeBadgeZero: "{{sessions}} sessions",
  clearTreeScope: "Clear tree filter",
  host: "Host",
  partialHostsWarning: "Some hosts could not be read: {{error}}",
};
const zh: typeof en = {
  requests: "请求记录", overview: "概览", time: "时间", model: "模型", result: "结果", speedLatency: "速度 / 延迟",
  input: "输入", cached: "缓存读取", cache: "缓存命中率", output: "输出", cost: "费用", cacheWrite: "缓存写入",
  all: "全部", allModels: "全部模型", allAccounts: "全部账号", allSessions: "所有会话", allResults: "全部结果",
  scope: "会话范围", allScopes: "全部会话", mainScope: "主会话", subagentScope: "子代理", subagentTag: "子代理",
  summaryRequests: "请求数", summaryTokens: "总 Token", summaryCost: "估算费用", summarySpeed: "平均速度", summaryTtft: "平均首字延迟", summaryCache: "缓存命中率",
  unattributed: "未归属账号",
  account: "账号", session: "会话", range: "时间范围", day: "24 小时", week: "7 天", month: "30 天", quarter: "90 天",
  search: "搜索模型或会话", refresh: "刷新记录", success: "成功", error: "错误", recorded: "已记录",
  anomalies: "缓存异常", cleared: "已清空", dropped: "骤降", missed: "未命中", order: "排序",
  newest: "最新优先", oldest: "最早优先", lowestCache: "缓存命中率最低", previous: "上一页", next: "下一页",
  empty: "没有匹配的记录", noSource: "当前筛选下尚无原生用量记录。", retry: "重试", failed: "无法读取请求记录",
  indexing: "正在索引", sources: "个来源", skipped: "未更新的来源或记录", entries: "条记录", first: "首 token 延迟",
  turnFirst: "回合首段响应", decode: "流式输出用时", duration: "总耗时", timing: "计时来源",
  providerTiming: "服务商实测", turnTiming: "回合时间戳", unknown: "暂无数据", generation: "纯输出",
  whole: "整体请求", turn: "回合汇总", compaction: "压缩", basis: "速度口径", costBasis: "费用口径",
  invoice: "原始记录费用", estimate: "API 估算费用", responseModel: "原生用量记录", sessionModel: "会话配置模型",
  modelBasis: "模型来源", open: "打开会话", openConversationShort: "跳转原会话", previewConversation: "预览对话",
  previewTitle: "对话预览", readOnlyPreview: "只读", cacheShort: "缓存",
  copy: "复制记录", copied: "已复制记录", effort: "思考级别", tier: "执行档位",
  anomaly: "缓存对比", before: "上次", after: "本次", gap: "间隔", details: "请求详情", collapse: "收起记录",
  filters: "筛选", byAccount: "按账号", partialCost: "部分未定价", clearSearch: "清除搜索",
  treeScopeLabel: "会话树范围",
  treeBadgeOneOne: "含 1 个子代理 · 1 个会话",
  treeBadgeOneMany: "含 1 个子代理 · {{sessions}} 个会话",
  treeBadgeManyOne: "含 {{subagents}} 个子代理 · 1 个会话",
  treeBadgeMany: "含 {{subagents}} 个子代理 · {{sessions}} 个会话",
  treeBadgeZero: "共 {{sessions}} 个会话",
  clearTreeScope: "清除子树筛选",
  host: "主机",
  partialHostsWarning: "部分主机请求记录读取异常：{{error}}",
};
const messages = typeof defineTranslations === "function" && typeof useTranslation === "function"
  ? defineTranslations({ resources: { en, "zh-CN": zh } }) : null;
export type RequestText = (key: keyof typeof en, options?: Record<string, string | number>) => string;
function interpolate(template: string, options?: Record<string, string | number>): string {
  if (!options) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(options[k] ?? ""));
}
export const requestRecordsTitle = messages?.message("requests") ?? "Request records";
export const useRequestText: () => { t: RequestText; locale: string } = messages
  ? () => {
      const { t, locale } = useTranslation(messages);
      return { t: (key, options) => (t as RequestText)(key, options), locale };
    }
  : () => ({ t: (key, options) => interpolate(en[key], options), locale: "en-US" });
