import { isCostPartial, type PeriodKind, type ScanProgress, type Usage, type UsageView } from "../shared/usage";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

const formatters = new Map<string, Intl.DateTimeFormat>();

function dateFormat(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}:${JSON.stringify(options)}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat(locale, options);
    } catch {
      formatter = new Intl.DateTimeFormat("en-US", options);
    }
    formatters.set(key, formatter);
  }
  return formatter;
}

export function isZhLocale(locale?: string): boolean {
  return typeof locale === "string" && /^zh\b/i.test(locale);
}

export function formatTokens(tokens: number): string {
  const value = Math.max(tokens, 0);
  if (value < 999.5) return `${Math.round(value)}`;
  let scaled = value;
  for (const unit of ["K", "M", "B", "T"]) {
    scaled /= 1000;
    // Use the next unit when rounding would display 1000 of the current unit.
    if (scaled < 9.995) return `${scaled.toFixed(2)}${unit}`;
    if (scaled < 99.95) return `${scaled.toFixed(1)}${unit}`;
    if (scaled < 999.5 || unit === "T") return `${Math.round(scaled)}${unit}`;
  }
  return "";
}

export function formatCost(cost: number | null): string {
  if (cost === null) return "—";
  const value = Math.max(cost, 0);
  return value > 0 && value < 0.005 ? "<$0.01" : usd.format(value);
}

export function formatUsageCost(usage: Usage): string {
  if (usage.cost === null) return "—";
  return isCostPartial(usage) ? `~${formatCost(usage.cost)}` : formatCost(usage.cost);
}

const stageLabelsEn: Record<ScanProgress["stage"], string> = {
  recentUsage: "Reading recent usage",
  recentSessions: "Reading recent sessions",
  dailyHistory: "Reading daily history",
  sessionHistory: "Reading session history",
  totals: "Calculating usage totals",
};

const stageLabelsZh: Record<ScanProgress["stage"], string> = {
  recentUsage: "正在读取近期用量",
  recentSessions: "正在读取近期会话",
  dailyHistory: "正在读取每日历史",
  sessionHistory: "正在读取会话历史",
  totals: "正在汇总历史总计",
};

export function formatScanProgress(
  { stage, elapsedSeconds, window: bounds, codexSessions }: ScanProgress,
  locale = "en-US",
): string {
  const zh = isZhLocale(locale);
  let label = (zh ? stageLabelsZh : stageLabelsEn)[stage];
  if (codexSessions?.length) {
    label = zh
      ? `正在读取 Codex 会话 · ${codexSessions.join(", ")}`
      : `Reading Codex sessions · ${codexSessions.join(", ")}`;
  } else if (bounds) {
    if (zh) {
      const dates = [
        bounds.since && `自 ${formatPeriodLong("daily", bounds.since, undefined, locale)}`,
        bounds.until && `至 ${formatPeriodLong("daily", bounds.until, undefined, locale)}`,
      ];
      label += ` · ccusage ${dates.filter(Boolean).join("")}`.trimEnd();
    } else {
      const longDay = dateFormat(locale, { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" });
      const dates = [
        bounds.since && `from ${longDay.format(dateOf(bounds.since))}`,
        bounds.until && `through ${longDay.format(dateOf(bounds.until))}`,
      ];
      label += ` · ccusage ${dates.filter(Boolean).join(" ")}`.trimEnd();
    }
  }
  if (elapsedSeconds < 5) return label + "…";
  const minutes = Math.floor(elapsedSeconds / 60);
  const seconds = elapsedSeconds % 60;
  if (zh) return minutes ? `${label} · ${minutes}分 ${seconds}秒` : `${label} · ${seconds}秒`;
  return minutes ? `${label} · ${minutes}m ${seconds}s` : `${label} · ${seconds}s`;
}

export function formatPercent(fraction: number): string {
  const percent = fraction * 100;
  if (percent > 0 && percent < 1) return "<1%";
  return `${integer.format(percent)}%`;
}

// The report's keys already use the daemon's calendar. UTC keeps browser and host dates aligned.
function dateOf(key: string): Date {
  const [year = 1970, month = 1, day = 1] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

export function formatPeriodShort(kind: PeriodKind, key: string, locale = "en-US"): string {
  const date = dateOf(key);
  if (isZhLocale(locale)) {
    return kind === "monthly"
      ? `${key.slice(2, 4)}年${Number(key.slice(5, 7))}月`
      : `${date.getUTCMonth() + 1}月${date.getUTCDate()}日`;
  }
  const shortMonth = dateFormat(locale, { timeZone: "UTC", month: "short" });
  const shortDay = dateFormat(locale, { timeZone: "UTC", month: "short", day: "numeric" });
  return kind === "monthly"
    ? `${shortMonth.format(date)} ’${key.slice(2, 4)}`
    : shortDay.format(date);
}

function periodEnd(kind: PeriodKind, start: Date, through?: string): Date {
  if (kind === "daily") return start;
  const year = start.getUTCFullYear();
  const month = start.getUTCMonth();
  const end = kind === "monthly"
    ? new Date(Date.UTC(year, month + 1, 0))
    : new Date(Date.UTC(year, month, start.getUTCDate() + 6));
  const reportDay = through ? dateOf(through) : end;
  return reportDay >= start && reportDay < end ? reportDay : end;
}

export function periodDateBounds(kind: PeriodKind, key: string, through?: string) {
  const start = dateOf(key);
  return { since: start.toISOString().slice(0, 10), until: periodEnd(kind, start, through).toISOString().slice(0, 10) };
}

export function formatPeriodRange(kind: PeriodKind, key: string, through?: string, locale = "en-US"): string {
  const start = dateOf(key);
  const last = periodEnd(kind, start, through);
  const year = start.getUTCFullYear();
  const month = start.getUTCMonth();
  if (isZhLocale(locale)) {
    if (last.valueOf() === start.valueOf()) return `${year}年${month + 1}月${start.getUTCDate()}日`;
    if (last.getUTCFullYear() !== year) {
      return `${year}年${month + 1}月${start.getUTCDate()}日 – ${last.getUTCFullYear()}年${last.getUTCMonth() + 1}月${last.getUTCDate()}日`;
    }
    if (last.getUTCMonth() !== month) {
      return `${year}年${month + 1}月${start.getUTCDate()}日–${last.getUTCMonth() + 1}月${last.getUTCDate()}日`;
    }
    return `${year}年${month + 1}月${start.getUTCDate()}日–${last.getUTCDate()}日`;
  }
  const shortDay = dateFormat(locale, { timeZone: "UTC", month: "short", day: "numeric" });
  const longDay = dateFormat(locale, { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" });
  if (last.valueOf() === start.valueOf()) return longDay.format(start);
  if (last.getUTCFullYear() !== year) return `${longDay.format(start)} – ${longDay.format(last)}`;
  if (last.getUTCMonth() !== month) return `${shortDay.format(start)} – ${shortDay.format(last)}, ${year}`;
  return `${shortDay.format(start)}–${last.getUTCDate()}, ${year}`;
}

export function formatPeriodLong(kind: UsageView, key: string, through?: string, locale = "en-US"): string {
  if (kind === "total") return isZhLocale(locale) ? "全部时间" : "All time";
  if (kind === "monthly") {
    if (isZhLocale(locale)) return `${Number(key.slice(0, 4))}年${Number(key.slice(5, 7))}月`;
    return dateFormat(locale, { timeZone: "UTC", month: "long", year: "numeric" }).format(dateOf(key));
  }
  return formatPeriodRange(kind, key, through, locale);
}

export function reportTimeFormatter(timeZone: string, seconds = false, locale = "en-US") {
  const options: Intl.DateTimeFormatOptions = {
    month: "short", day: "numeric", year: "numeric",
    hour: "2-digit", minute: "2-digit", second: seconds ? "2-digit" : undefined, hourCycle: "h23",
  };
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone });
  } catch {
    return new Intl.DateTimeFormat("en-US", options);
  }
}

export function formatAgo(timestamp: number, now = Date.now(), locale = "en-US"): string {
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  const zh = isZhLocale(locale);
  if (seconds < 10) return zh ? "刚刚" : "just now";
  if (seconds < 60) return zh ? `${seconds} 秒前` : `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return zh ? `${minutes} 分钟前` : `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return zh ? `${hours} 小时前` : `${hours}h ago`;
  const days = Math.round(hours / 24);
  return zh ? `${days} 天前` : `${days}d ago`;
}

const AGENT_LABELS: Record<string, string> = {
  "": "Unknown agent",
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  amp: "Amp",
  droid: "Droid",
  codebuff: "Codebuff",
  hermes: "Hermes",
  pi: "Pi",
  goose: "Goose",
  kilo: "Kilo",
  copilot: "Copilot CLI",
  gemini: "Gemini CLI",
  antigravity: "Antigravity",
  kimi: "Kimi",
  qwen: "Qwen",
  openclaw: "OpenClaw",
  grok: "Grok Build",
  zcode: "ZCode",
};

export function agentLabel(agent: string, locale = "en-US"): string {
  if (agent === "" && isZhLocale(locale)) return "未知 Agent";
  const label = AGENT_LABELS[agent];
  return typeof label === "string" ? label : agent.charAt(0).toUpperCase() + agent.slice(1);
}

/** A Codex rollout name or a UUID, shortened to something recognizable. */
export function shortSessionId(id: string): string {
  const tail = id.split(/[/-]/).filter(Boolean);
  const uuidStart = tail.length >= 5 ? tail[tail.length - 5] : undefined;
  return (uuidStart ?? id).slice(0, 8);
}
