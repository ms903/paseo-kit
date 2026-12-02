import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";

const en = {
  title: "Colab status", remaining: "Remaining balance", burn: "Current usage rate",
  balanceSplit: "By account", trendSpan: "{{n}} min", rateTrend: "Rate over {{span}} min, from {{from}} to {{to}} CU/h",
  machines_one: "{{count}} runtime", machines_other: "{{count}} runtimes", unknownCount: "— runtimes",
  knownBalance: "Known balance", knownRate: "Known usage rate", known: "Known {{value}}",
  available: "Runtimes", empty: "No active runtimes", managed: "Managed", external: "Unmanaged",
  unnamed: "Unnamed runtime", highMem: "High memory", uptime: "Lease {{time}}",
  minutes: "{{n}}m", hours: "{{n}}h", days: "{{n}}d", lessMinute: "<1m",
  refresh: "Refresh Colab status", loading: "Loading…", checked: "Checked {{time}}",
  cached: "Last known", cachedAt: "Last known · {{time}}", partial: "Partial data",
  missing: "Install colab-ctl for the daemon user, then refresh.",
  timeout: "colab-ctl timed out. Refresh to try again.",
  invalid: "Unexpected colab-ctl output. Check colab-ctl status --all --json on the daemon.",
  unavailable: "Cannot read Colab status. Check colab-ctl status --all --json on the daemon.",
  disconnected: "Could not reach the daemon. Refresh to reconnect.",
  auth: "Sign in again on the daemon with colab-ctl setup-auth -a {{name}}.",
  accountError: "Some readings are unavailable.", noInventory: "Runtime list unavailable",
  noAccounts: "No Colab accounts reported.", balance: "{{n}} CU", rate: "{{n}} CU/h",
  display: "Sidebar", cadence: "Refresh interval", seconds: "{{n}} seconds", rateSetting: "Show usage rate in the status line",
  retry: "Retry", reset: "Restore defaults",
} as const;
const zh: Record<keyof typeof en, string> = {
  title: "Colab 状态", remaining: "剩余额度", burn: "消耗速度",
  balanceSplit: "账号占比", trendSpan: "近 {{n}} 分钟", rateTrend: "近 {{span}} 分钟消耗速率从 {{from}} 到 {{to}} CU/h",
  machines_one: "{{count}} 台运行中", machines_other: "{{count}} 台运行中", unknownCount: "— 台",
  knownBalance: "已知剩余额度", knownRate: "已知消耗速度", known: "已知 {{value}}",
  available: "运行实例", empty: "暂无运行实例", managed: "受管", external: "非受管",
  unnamed: "未命名实例", highMem: "高内存", uptime: "租约 {{time}}",
  minutes: "{{n}} 分钟", hours: "{{n}} 小时", days: "{{n}} 天", lessMinute: "不到 1 分钟",
  refresh: "刷新 Colab 状态", loading: "读取中…", checked: "更新于 {{time}}",
  cached: "上次读数", cachedAt: "上次读数 · {{time}}", partial: "部分数据缺失",
  missing: "在 daemon 用户环境安装 colab-ctl 后刷新。",
  timeout: "colab-ctl 查询超时，请刷新重试。",
  invalid: "无法识别输出，请在 daemon 运行 colab-ctl status --all --json。",
  unavailable: "无法读取状态，请在 daemon 运行 colab-ctl status --all --json。",
  disconnected: "暂时无法连接 daemon，请刷新重试。",
  auth: "请在 daemon 运行 colab-ctl setup-auth -a {{name}} 重新授权。",
  accountError: "部分读数暂不可用。", noInventory: "暂时无法读取实例列表",
  noAccounts: "未检测到 Colab 账号。", balance: "{{n}} CU", rate: "{{n}} CU/h",
  display: "侧栏", cadence: "刷新间隔", seconds: "{{n}} 秒", rateSetting: "在状态栏显示消耗速度",
  retry: "重试", reset: "恢复默认设置",
};
export const messages = defineTranslations({ resources: { en, "zh-CN": zh } });
export const useLabels = () => useTranslation(messages);
export type Labels = ReturnType<typeof useLabels>;
