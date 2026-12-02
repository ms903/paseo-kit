import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";

const en = {
  active: "{{value}} active", average: "Avg {{value}}", reportedAverage: "Reporting average {{value}}",
  peak: "Peak {{value}}", unknown: "{{value}} unreported",
  load: "Load", vramGib: "VRAM (GiB)", temperature: "Temp", utilization: "Utilization", vram: "VRAM",
  download: "Download", upload: "Upload", historySpan: "Last {{value}} s", sharedPeak: "Scale max {{value}}",
  title: "Host monitor", footer: "Sidebar footer", readings: "Live readings", interval: "Refresh interval",
  hint: "Applies to the sidebar and the details page. GPU and disk readings also follow the host’s sampling limits.",
  cpu: "CPU", memory: "Memory", gpu: "GPU", disk: "Disk", network: "Network", seconds: "{{value}} seconds",
  loading: "Loading settings…", reset: "Restore defaults", retry: "Retry", reload: "Reload settings",
};
const zh: Record<keyof typeof en, string> = {
  active: "{{value}} 活跃", average: "平均 {{value}}", reportedAverage: "已测平均 {{value}}",
  peak: "峰值 {{value}}", unknown: "{{value}} 张无读数",
  load: "负载", vramGib: "显存 (GiB)", temperature: "温度", utilization: "利用率", vram: "显存",
  download: "下载", upload: "上传", historySpan: "近 {{value}} 秒", sharedPeak: "刻度上限 {{value}}",
  title: "主机监控", footer: "侧栏底部", readings: "实时读数", interval: "刷新间隔",
  hint: "应用于侧栏和详情页。GPU 和磁盘读数还取决于主机的采样间隔。",
  cpu: "CPU", memory: "内存", gpu: "GPU", disk: "磁盘", network: "网络", seconds: "{{value}} 秒",
  loading: "正在读取设置…", reset: "恢复默认设置", retry: "重试", reload: "重新加载设置",
};
// Paseo 0.11.1 supplies the settings controls and uses English before the translation SDK.
const messages = typeof defineTranslations === "function" && typeof useTranslation === "function"
  ? defineTranslations({ resources: { en, "zh-CN": zh } }) : null;
type Translate = (key: keyof typeof en, options?: { value: string }) => string;
export const useLabels: () => { t: Translate } = messages
  ? () => useTranslation(messages)
  : () => ({ t: (key, options) => en[key].replace("{{value}}", options?.value ?? "") });
export const settingsTitle = messages?.message("title") ?? en.title;
