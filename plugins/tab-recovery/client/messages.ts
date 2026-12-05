import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";

const en = {
  search: "Search by title, provider or model",
  clear: "Clear search",
  matches: "{{n}} of {{total}} sessions",
  noMatch: "No matching sessions.",
  description: "Reopen a closed agent with its conversation history.",
  empty: "No closed sessions in this workspace.",
  restored: "Session restored. Open it from the sidebar.",
  untitled: "Untitled agent",
  open: "Reopen",
  openAgent: "Reopen {{name}}",
  closedAt: "Closed {{time}}",
  heading: "Closed sessions",
  reopen: "Reopen a closed agent",
  limit: "Maximum sessions",
  loading: "Loading…",
  retry: "Retry",
  reset: "Reset",
} as const;

const zh: Record<keyof typeof en, string> = {
  search: "搜索会话名称、服务商或模型",
  clear: "清除搜索",
  matches: "匹配 {{n}} 个，共 {{total}} 个会话",
  noMatch: "没有匹配的会话。",
  description: "重新打开会话即可继续查看完整对话记录。",
  empty: "当前工作区没有已关闭的会话。",
  restored: "已恢复，可从侧栏打开会话。",
  untitled: "未命名 Agent",
  open: "重新打开",
  openAgent: "重新打开 {{name}}",
  closedAt: "关闭于 {{time}}",
  heading: "已关闭的会话",
  reopen: "重新打开已关闭的会话",
  limit: "最多显示会话数",
  loading: "正在读取…",
  retry: "重试",
  reset: "重置",
};

// Paseo 0.11.1 hosts before the translation SDK render the English copy.
const messages = typeof defineTranslations === "function" && typeof useTranslation === "function"
  ? defineTranslations({ resources: { en, "zh-CN": zh } })
  : null;

export type RecoveryKey = keyof typeof en;
type PlainRecoveryKey = {
  [K in RecoveryKey]: (typeof en)[K] extends `${string}{{${string}}}${string}` ? never : K;
}[RecoveryKey];
type Translate = (key: RecoveryKey, options?: Record<string, string | number>) => string;

function formatFallback(template: string, options?: Record<string, string | number>): string {
  if (!options) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(options[key] ?? ""));
}

export const message = (key: PlainRecoveryKey) => messages?.message(key) ?? en[key];

export const useRecoveryText: () => { locale: string; t: Translate } = messages
  ? () => useTranslation(messages) as unknown as { locale: string; t: Translate }
  : () => ({ locale: "en", t: (key, options) => formatFallback(en[key], options) });
