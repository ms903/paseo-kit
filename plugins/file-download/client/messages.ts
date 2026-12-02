import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";

const en = {
  settings: "File downloads", shortcut: "Download with Ctrl+S or ⌘S",
  shortcutHint: "Use the save shortcut in file previews on desktop and web.", loading: "Loading…", retrySettings: "Retry",
  downloads: "Downloads", notices: "Download notices", open: "Open downloads", download: "Download current file",
  active: "Downloading", history: "History", clear: "Clear history", preparing: "Preparing", failed: "Failed",
  canceled: "Canceled", done: "Completed", retry: "Download again", copy: "Copy path", cancel: "Cancel download", remove: "Remove from history",
  copied: "Path copied", copyFailed: "Could not copy the path.", empty: "No downloads in this window",
  desktopHint: "Open a file preview and choose “Download current file” in the Command Center.",
  nativeHint: "Use the desktop app or a browser to download a file.",
} as const;
const zh: Record<keyof typeof en, string> = {
  settings: "文件下载", shortcut: "使用 Ctrl+S 或 ⌘S 下载",
  shortcutHint: "在桌面应用和网页版的文件预览中启用下载快捷键。", loading: "加载中…", retrySettings: "重试",
  downloads: "下载", notices: "下载通知", open: "打开下载记录", download: "下载当前文件",
  active: "下载中", history: "历史记录", clear: "清除历史", preparing: "准备中", failed: "失败",
  canceled: "已取消", done: "已完成", retry: "重新下载", copy: "复制路径", cancel: "取消下载", remove: "从历史中移除",
  copied: "已复制路径", copyFailed: "无法复制路径。", empty: "当前窗口暂无下载记录",
  desktopHint: "打开文件预览，在命令中心选择「下载当前文件」。", nativeHint: "请使用桌面应用或浏览器下载文件。",
};

// Early supported hosts only accept string titles and render the English copy.
const messages = defineTranslations?.({ resources: { en, "zh-CN": zh } });
type Key = keyof typeof en;
export const message = (key: Key) => messages?.message(key) ?? en[key];
export const useDownloadLabels = messages
  ? () => useTranslation(messages)
  : () => ({ locale: "en", t: (key: Key) => en[key] });
