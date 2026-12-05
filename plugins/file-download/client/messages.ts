import { defineTranslations, useTranslation, type PluginClientContext } from "@getpaseo/plugin/client";

const en = {
  settings: "File downloads",
  shortcut: "Download with Ctrl+S or ⌘S",
  shortcutHint: "Use the save shortcut in file previews on desktop and web.",
  loading: "Loading…",
  retrySettings: "Retry",
  downloads: "Downloads",
  notices: "Download notices",
  open: "Open downloads",
  download: "Download current file",
  active: "Downloading",
  history: "History",
  clear: "Clear history",
  preparing: "Preparing",
  failed: "Failed",
  canceled: "Canceled",
  done: "Completed",
  retry: "Download again",
  copy: "Copy path",
  cancel: "Cancel download",
  remove: "Remove from history",
  copied: "Path copied",
  copyFailed: "Could not copy the path.",
  empty: "No downloads in this window",
  desktopHint: "Open a file preview and choose “Download current file” in the Command Center.",
  nativeHint: "Use the desktop app or a browser to download a file.",
  notAFile: "The current tab is not a file. Open a file preview first.",
  alreadyRunning: "Two downloads are already running",
  downloadingFile: "Downloading {{name}}",
  downloadedFile: "Downloaded {{name}}",
  downloadFailed: "Could not download {{name}}: {{error}}",
  errorFileChanged: "The file changed while it was being downloaded.",
  errorWebRequired: "Downloads require a browser or desktop app.",
  errorStreamingUnavailable: "Streaming file saving is unavailable for this download.",
  errorNotAbsolute: "Not an absolute path: {{path}}",
  errorNotFound: "File not found: {{path}}",
  errorNotRegularFile: "Not a regular file: {{path}}",
  errorTooLarge: "The file is larger than 1 GB.",
  errorExpired: "This download expired. Start it again.",
  errorInvalidOffset: "Invalid download offset.",
} as const;

const zh: Record<keyof typeof en, string> = {
  settings: "文件下载",
  shortcut: "使用 Ctrl+S 或 ⌘S 下载",
  shortcutHint: "在桌面应用和网页版的文件预览中启用下载快捷键。",
  loading: "加载中…",
  retrySettings: "重试",
  downloads: "下载",
  notices: "下载通知",
  open: "打开下载记录",
  download: "下载当前文件",
  active: "下载中",
  history: "历史记录",
  clear: "清除历史",
  preparing: "准备中",
  failed: "失败",
  canceled: "已取消",
  done: "已完成",
  retry: "重新下载",
  copy: "复制路径",
  cancel: "取消下载",
  remove: "从历史中移除",
  copied: "已复制路径",
  copyFailed: "无法复制路径。",
  empty: "当前窗口暂无下载记录",
  desktopHint: "打开文件预览，在命令中心选择「下载当前文件」。",
  nativeHint: "请使用桌面应用或浏览器下载文件。",
  notAFile: "当前标签页不是文件，请先打开文件预览。",
  alreadyRunning: "已有两个下载任务正在进行",
  downloadingFile: "正在下载 {{name}}",
  downloadedFile: "已下载 {{name}}",
  downloadFailed: "无法下载 {{name}}：{{error}}",
  errorFileChanged: "下载过程中文件发生了变化，请重新下载。",
  errorWebRequired: "仅支持在桌面应用或浏览器中下载文件。",
  errorStreamingUnavailable: "当前环境不支持流式保存超过 64 MB 的大文件。",
  errorNotAbsolute: "不是绝对路径：{{path}}",
  errorNotFound: "找不到文件：{{path}}",
  errorNotRegularFile: "不是普通文件：{{path}}",
  errorTooLarge: "文件大小超过 1 GB 上限。",
  errorExpired: "下载会话已过期，请重新下载。",
  errorInvalidOffset: "无效的下载偏移量。",
};

// Early supported hosts only accept string titles and render the English copy.
const messages = typeof defineTranslations === "function" && typeof useTranslation === "function"
  ? defineTranslations({ resources: { en, "zh-CN": zh } })
  : null;

export type DownloadKey = keyof typeof en;
type PlainDownloadKey = {
  [K in DownloadKey]: (typeof en)[K] extends `${string}{{${string}}}${string}` ? never : K;
}[DownloadKey];
export type Translate = (key: DownloadKey, options?: Record<string, string | number>) => string;

function formatFallback(template: string, options?: Record<string, string | number>): string {
  if (!options) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(options[key] ?? ""));
}

export const message = (key: PlainDownloadKey) => messages?.message(key) ?? en[key];

export const translateClient = (
  client: Pick<PluginClientContext, "i18n">,
  key: DownloadKey,
  options?: Record<string, string | number>,
): string => (messages && client.i18n ? client.i18n.t(messages, key as never, options as never) : formatFallback(en[key], options));

export const useDownloadLabels: () => { locale: string; t: Translate } = messages
  ? () => useTranslation(messages) as unknown as { locale: string; t: Translate }
  : () => ({ locale: "en", t: (key, options) => formatFallback(en[key], options) });

export function localizeDownloadError(raw: string | null | undefined, t: Translate): string {
  if (!raw) return "";
  if (/file changed (?:during download|while it was being downloaded)/i.test(raw)) return t("errorFileChanged");
  if (/require a browser or desktop app/i.test(raw)) return t("errorWebRequired");
  if (/streaming file saving is unavailable/i.test(raw)) return t("errorStreamingUnavailable");
  if (/larger than 1 GB/i.test(raw)) return t("errorTooLarge");
  if (/download expired/i.test(raw)) return t("errorExpired");
  if (/invalid download offset/i.test(raw)) return t("errorInvalidOffset");
  const notAbsolute = /(?:^|:\s*)Not an absolute path:\s*(.+)$/i.exec(raw);
  if (notAbsolute) return t("errorNotAbsolute", { path: notAbsolute[1] });
  const notFound = /(?:^|:\s*)File not found:\s*(.+)$/i.exec(raw);
  if (notFound) return t("errorNotFound", { path: notFound[1] });
  const notRegular = /(?:^|:\s*)Not a regular file:\s*(.+)$/i.exec(raw);
  if (notRegular) return t("errorNotRegularFile", { path: notRegular[1] });
  return raw;
}
