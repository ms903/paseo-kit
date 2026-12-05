import { addUsage, cacheHitRate, EMPTY_USAGE, isCostPartial, type Usage, type UsagePeriod, type UsageReport, type UsageView } from "../shared/usage";
import { formatCost, formatPercent, formatTokens, formatUsageCost } from "./format";
import type { UsageMessageKey } from "./messages";

export type UsageMetric = "tokens" | "cost" | "output" | "cache";

export const METRIC_LABELS: Record<UsageMetric, string> = {
  tokens: "Total tokens",
  cost: "Estimated cost",
  output: "Output tokens",
  cache: "Cache hit rate",
};

export const METRIC_LABEL_KEYS: Record<UsageMetric, UsageMessageKey> = {
  tokens: "metricTokens",
  cost: "metricCost",
  output: "metricOutput",
  cache: "metricCache",
};

export function metricValue(usage: Usage, metric: UsageMetric): number | null {
  if (metric === "cache") return cacheHitRate(usage);
  if (metric === "cost") return usage.cost;
  return metric === "output" ? usage.outputTokens : usage.totalTokens;
}

export function periodMetricValue(period: UsagePeriod, metric: UsageMetric): { value: number | null; partial: boolean } {
  if (metric !== "cost") {
    const raw = metricValue(period.usage, metric);
    return { value: raw !== null && Number.isFinite(raw) ? raw : null, partial: false };
  }
  if (period.usage.cost !== null && Number.isFinite(period.usage.cost)) {
    return { value: period.usage.cost, partial: isCostPartial(period.usage) };
  }
  let knownCost = 0;
  let hasKnown = false;
  for (const agent of period.agents) {
    if (agent.usage.cost !== null && Number.isFinite(agent.usage.cost) && agent.usage.cost > 0) {
      knownCost += agent.usage.cost;
      hasKnown = true;
    }
  }
  return hasKnown ? { value: knownCost, partial: true } : { value: null, partial: false };
}

export function formatMetric(value: number | null, metric: UsageMetric): string {
  if (value === null) return "—";
  if (metric === "cache") return formatPercent(value);
  if (metric === "cost") return formatCost(value);
  return formatTokens(value);
}

export function formatUsageMetric(usage: Usage, metric: UsageMetric): string {
  if (metric === "cost") return formatUsageCost(usage);
  return formatMetric(metricValue(usage, metric), metric);
}

const preciseCost = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 6,
});

export function formatHistoryReading(
  value: number | null,
  metric: UsageMetric,
  options?: { partial?: boolean; locale?: string },
): string {
  if (value === null) return "—";
  const locale = options?.locale ?? "en-US";
  if (metric === "cache") {
    return new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 }).format(value);
  }
  if (metric === "cost") {
    const formatted = value > 0 && value < 0.000001 ? "<$0.000001" : preciseCost.format(value);
    return options?.partial ? `~${formatted}` : formatted;
  }
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value) + (/^zh(?:-|$)/i.test(locale) ? " Token" : " tokens");
}

/** Past-period cards end at the selected bucket. The all-time view uses the latest available buckets. */
export function cardHistory(history: readonly UsagePeriod[], kind: UsageView, period: string) {
  const end = kind === "total" ? history.length : history.findIndex(row => row.period === period) + 1;
  return history.slice(Math.max(0, end - 12), end);
}

export function modelShare(usage: Usage, period: Usage, metric: "tokens" | "cost") {
  const value = metricValue(usage, metric);
  const total = metricValue(period, metric);
  return value === null || total === null || total <= 0 ? null : value / total;
}

export function modelUsage(period: UsagePeriod) {
  const models = new Map<string, Usage>();
  for (const agent of period.agents) {
    for (const { model, usage } of agent.models) {
      models.set(model, addUsage(models.get(model) ?? EMPTY_USAGE, usage));
    }
  }
  return [...models].map(([model, usage]) => ({ model, usage }));
}

const DAY_MS = 86_400_000;

interface ActivityDay {
  day: string;
  tokens: number | null;
}

/** Dates are already in the daemon's calendar. Align the visible ledger to Mondays in UTC. */
export function activityWeeks(report: Pick<UsageReport, "activity" | "daily">): ActivityDay[][] {
  const days = report.activity?.map(({ day, sources }) => ({ day, tokens: sources.reduce((sum, source) => sum + source.tokens, 0) }))
    ?? report.daily.map(({ period, usage }) => ({ day: period, tokens: usage.totalTokens }));
  if (!days.length) return [];

  const byDay = new Map(days.map(({ day, tokens }) => [day, tokens]));
  const first = new Date(days[0].day);
  const monday = first.valueOf() - ((first.getUTCDay() + 6) % 7) * DAY_MS;
  const last = Date.parse(days[days.length - 1].day);
  const weeks = Math.floor((last - monday) / (7 * DAY_MS)) + 1;
  return Array.from({ length: weeks }, (_, week) => Array.from({ length: 7 }, (_, offset) => {
    const day = new Date(monday + (week * 7 + offset) * DAY_MS).toISOString().slice(0, 10);
    return { day, tokens: byDay.get(day) ?? null };
  }));
}
