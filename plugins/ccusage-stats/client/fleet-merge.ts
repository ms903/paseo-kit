import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { RequestFilters, RequestPage, RequestRow } from "../shared/requests";
import {
  addUsage, EMPTY_USAGE, mergeModelUsages, SESSION_PAGE_SIZE, type PeriodKind, type sessionListRpc,
  type ReportResponse, type SessionUsage, type TodayPreview, type Usage, type UsagePeriod,
  type UsageReport, type UsageView,
} from "../shared/usage";
import { extractFleetError, fleetHostErrors } from "./fleet-error";
import { filterPeriod } from "./report-filter";

export type FleetSource = { hostId: string; hostLabel: string };
export type FleetSessionUsage = SessionUsage & FleetSource;
export type FleetRequestRow = RequestRow & FleetSource;
export type FleetUsageReport = Omit<UsageReport, "recentSessions"> & { recentSessions: FleetSessionUsage[] };
export type FleetReportInput = FleetSource & { report?: ReportResponse; error?: unknown };
export type FleetPeriod = {
  view: UsageView;
  period?: string;
  agent?: string | null;
  visiblePeriods?: number | Partial<Record<PeriodKind, number>>;
};
export type FleetMergeOptions = { attributeHosts?: boolean };

function group<T>(items: readonly T[], key: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const id = key(item);
    const bucket = groups.get(id);
    if (bucket) bucket.push(item);
    else groups.set(id, [item]);
  }
  return groups;
}
const unique = <T extends string>(items: T[]) => [...new Set(items)].sort();
const sum = <T>(items: readonly T[], value: (item: T) => number) =>
  items.reduce((n, item) => n + value(item), 0);
const byWeight = (a: { usage: Usage }, b: { usage: Usage }) => b.usage.totalTokens - a.usage.totalTokens;
const combineUsage = (rows: { usage: Usage }[]) => rows.reduce((acc, row) => addUsage(acc, row.usage), EMPTY_USAGE);
const activityTime = (row: SessionUsage) => {
  const time = Date.parse(row.lastActivity ?? "");
  return Number.isFinite(time) ? time : -Infinity;
};
const recentFirst = (a: FleetSessionUsage, b: FleetSessionUsage) =>
  activityTime(b) - activityTime(a) || a.hostId.localeCompare(b.hostId);
function sourced<T>(rows: T[], { hostId, hostLabel }: FleetSource) {
  return rows.map(row => ({ ...row, hostId, hostLabel }));
}
function errors(inputs: readonly (FleetSource & { error?: unknown })[], attributeHosts = true) {
  return fleetHostErrors(inputs, attributeHosts).join("\n") || null;
}

function mergePeriod(period: string, rows: UsagePeriod[]): UsagePeriod {
  const agents = group(rows.flatMap(row => row.agents), row => row.agent);
  return {
    period, usage: combineUsage(rows),
    agents: [...agents].map(([agent, parts]) => ({
      agent, usage: combineUsage(parts), models: mergeModelUsages(parts.map(p => p.models)),
    })).sort(byWeight),
  };
}
function series(rows: UsagePeriod[]) {
  return [...group(rows, row => row.period)].map(([key, parts]) => mergePeriod(key, parts))
    .sort((a, b) => a.period.localeCompare(b.period));
}
function calendar(reports: UsageReport[], today: string) {
  const days = group(reports.flatMap(r => r.activity ?? []), row => row.day);
  const start = Date.parse(today) - 365 * 86_400_000;
  return [...days.keys()].filter(day => day <= today && Date.parse(day) >= start).sort().map(day => ({
    day,
    sources: [...group(days.get(day)!.flatMap(row => row.sources), row => row.agent)]
      .map(([agent, parts]) => ({ agent, tokens: sum(parts, part => part.tokens) })),
  }));
}

function full(response?: ReportResponse) {
  return response && !("status" in response) ? response : undefined;
}

/** Inputs are the current scope's ready hosts only. ISO buckets use daemon-local dates.
 * todayTokens sums each host's local today, even across midnight or during a partial scan. */
export function mergeUsageReports(
  inputs: readonly FleetReportInput[],
  selection: FleetPeriod = { view: "daily" },
  options: FleetMergeOptions = {},
) {
  const attributeHosts = options.attributeHosts ?? true;
  const reports = inputs.flatMap(input => full(input.report) ?? []);
  const daily = series(reports.flatMap(r => r.daily));
  const weekly = series(reports.flatMap(r => r.weekly));
  const monthly = series(reports.flatMap(r => r.monthly));
  const seriesByView = { daily, weekly, monthly };
  const effectiveView: UsageView =
    selection.view === "total" || !reports.length || seriesByView[selection.view].length > 0
      ? selection.view
      : "daily";
  const visibleLimit = effectiveView === "total"
    ? undefined
    : typeof selection.visiblePeriods === "number"
      ? selection.visiblePeriods
      : selection.visiblePeriods?.[effectiveView];
  const fullSeries = effectiveView === "total" ? [] : seriesByView[effectiveView];
  const activeSeries =
    visibleLimit !== undefined && Number.isFinite(visibleLimit)
      ? (visibleLimit > 0 ? fullSeries.slice(-Math.floor(visibleLimit)) : [])
      : fullSeries;
  const selectedKey = effectiveView === "total"
    ? undefined
    : (selection.period && activeSeries.some(row => row.period === selection.period)
      ? selection.period
      : activeSeries.at(-1)?.period);
  const byHost = inputs.map(({ hostId, hostLabel, report, error }) => {
    const data = full(report);
    const partial = report && "status" in report ? report : undefined;
    const rawTodayPeriod = data?.daily.find(row => row.period === data.today);
    const hostToday = rawTodayPeriod && selection.agent != null
      ? filterPeriod(rawTodayPeriod, selection.agent)
      : rawTodayPeriod;
    const today = hostToday?.usage;
    const rawSelectedPeriod = effectiveView === "total"
      ? data?.total
      : data?.[effectiveView].find(row => row.period === selectedKey);
    const hostSelected = rawSelectedPeriod && selection.agent != null
      ? filterPeriod(rawSelectedPeriod, selection.agent)
      : rawSelectedPeriod;
    const selected = hostSelected?.usage;
    const selectedAvailable = Boolean(data && (effectiveView !== "total" || data.total));
    const refreshError = error != null ? extractFleetError(error) :
      report && "refreshError" in report ? report.refreshError : null;
    return {
      hostId, hostLabel, today, selected, selectedAvailable,
      todayTokens: today?.totalTokens ?? (partial?.status === "today" && selection.agent == null ? partial.totalTokens : undefined),
      status: data ? "report" : partial?.status ?? (refreshError ? "error" : "loading"),
      refreshing: data?.refreshing ?? (!data && !refreshError),
      refreshError, sessionRefreshError: data?.sessionRefreshError ?? null,
    };
  });
  const todayTokens = sum(byHost, host => host.todayTokens ?? 0);
  const refreshError = errors(byHost.map(host => ({ ...host, error: host.refreshError })), attributeHosts);
  const sessionRefreshError = errors(byHost.map(host => ({ ...host, error: host.sessionRefreshError })), attributeHosts);
  const progress = inputs.find(input => input.report?.progress)?.report?.progress;
  const previewDate = inputs.flatMap(({ report }) => report && "today" in report ? [report.today] : []).sort().at(-1);
  const preview: TodayPreview | undefined = previewDate && byHost.some(h => h.status === "today")
    ? { status: "today", today: previewDate, totalTokens: todayTokens, refreshError, progress } : undefined;
  const latest = reports.reduce<UsageReport | undefined>((last, r) => !last || r.today > last.today ? r : last, undefined);
  const todayPeriod: UsagePeriod | undefined = latest
    ? mergePeriod(
        latest.today,
        reports.map(r => {
          const localToday = r.daily.find(row => row.period === r.today) ?? { period: r.today, usage: EMPTY_USAGE, agents: [] };
          return selection.agent != null ? filterPeriod(localToday, selection.agent) : localToday;
        }),
      )
    : undefined;
  const incomplete = reports.length < inputs.length;
  const totals = reports.flatMap(r => r.total ?? []);
  const weights = new Map<string, number>(reports.flatMap(r => r.agents.map(name => [name, 0] as const)));
  for (const day of daily) for (const { agent, usage } of day.agents) {
    weights.set(agent, (weights.get(agent) ?? 0) + usage.totalTokens);
  }
  const refreshed = reports.flatMap(r => r.usageRefreshedAt ?? []);
  const report: FleetUsageReport | undefined = latest && {
    today: latest.today, timezone: latest.timezone,
    generatedAt: Math.max(...reports.map(r => r.generatedAt)),
    usageRefreshedAt: refreshed.length ? Math.max(...refreshed) : undefined,
    agents: [...weights.keys()].sort((a, b) => weights.get(b)! - weights.get(a)!),
    knownModels: unique(reports.flatMap(r => r.knownModels ?? [])),
    unpricedModels: unique(reports.flatMap(r => r.unpricedModels ?? [])),
    sessionAgents: unique(reports.flatMap(r => r.sessionAgents ?? [])),
    daily, weekly, monthly, activity: calendar(reports, latest.today),
    total: totals.length ? mergePeriod(totals[0].period, totals) : undefined,
    recentSessions: inputs.flatMap(input => sourced(full(input.report)?.recentSessions ?? [], input)).sort(recentFirst),
    refreshError, sessionRefreshError, progress,
    refreshing: byHost.some(h => h.refreshing),
    historyPending: incomplete || (totals.length > 0 && totals.length < reports.length) || reports.some(r => r.historyPending),
    sessionsPending: incomplete || reports.some(r => r.sessionsPending),
  };
  return { report, todayPeriod, byHost, todayTokens, preview, refreshError, sessionRefreshError, progress };
}

export type SessionListInput = RpcInput<typeof sessionListRpc>;
export type SessionList = RpcOutput<typeof sessionListRpc>;
export type FleetPageInput<P> = FleetSource & { page?: P; error?: unknown };
export type FleetSessionList = Omit<SessionList, "sessions"> & {
  sessions: FleetSessionUsage[]; partialError: string | null;
};
export type FleetRequestPage = Omit<RequestPage, "rows"> & {
  rows: FleetRequestRow[]; partialError: string | null;
};

function pages<P>(inputs: readonly FleetPageInput<P>[]) {
  return inputs.filter((input): input is FleetPageInput<P> & { page: P } => input.page !== undefined);
}
function pageOffset(total: number, requested: number, size: number) {
  return Math.min(requested, Math.floor(Math.max(0, total - 1) / size) * size);
}

/** One prefix per source for global pagination, or the requested page for a single source. */
export function mergeSessionLists(
  inputs: readonly FleetPageInput<SessionList>[],
  filters: SessionListInput = {},
  options: FleetMergeOptions = {},
): FleetSessionList {
  const attributeHosts = options.attributeHosts ?? true;
  const results = pages(inputs);
  const total = sum(results, r => r.page.total);
  const offset = pageOffset(total, filters.offset ?? 0, SESSION_PAGE_SIZE);
  const start = offset - (results[0]?.page.offset ?? 0);
  const tokens = (row: SessionUsage) => (filters.hierarchy === "tree" ? row.treeUsage ?? row.usage : row.usage).totalTokens;
  const sessions = results.flatMap(r => sourced(r.page.sessions, r)).sort((a, b) =>
    (filters.sort === "tokens" ? tokens(b) - tokens(a) : 0) || recentFirst(a, b));
  const partialError = errors(inputs, attributeHosts);
  return {
    total, offset, sessions: sessions.slice(start, start + SESSION_PAGE_SIZE),
    agents: unique(results.flatMap(r => r.page.agents)),
    complete: !!results.length && results.length === inputs.length && !partialError && results.every(r => r.page.complete),
    partialError,
  };
}

type Account = RequestPage["summary"]["byAccount"][number];
type Metrics = Omit<Account, "id" | "label">;
type Samples = { avgSpeed: number; avgTtftMs: number };
export type RequestWindow = RequestPage;

export function countSamples(rows: RequestRow[], counts = new Map<string | null, Samples>()) {
  for (const row of rows) {
    for (const id of [null, row.account ?? "~unknown"]) {
      const entry = counts.get(id) ?? { avgSpeed: 0, avgTtftMs: 0 };
      if (row.speed != null) entry.avgSpeed++;
      if (row.ttftMs != null) entry.avgTtftMs++;
      counts.set(id, entry);
    }
  }
  return counts;
}

function mergeMetrics(parts: { metrics: Metrics; samples?: Samples }[]): Metrics {
  const requests = sum(parts, p => p.metrics.requests);
  const average = (key: keyof Samples, sampleKey: "speedSamples" | "ttftSamples") => {
    let count = 0, weighted = 0, exact = true;
    for (const { metrics, samples } of parts) {
      const value = metrics[key];
      if (value == null) continue;
      const known = metrics[sampleKey] ?? samples?.[key];
      // Legacy partial pages lack a denominator. Never publish the fallback weight as a real count.
      if (known === undefined) exact = false;
      const n = known ?? metrics.requests;
      count += n;
      weighted += value * n;
    }
    return { value: count ? weighted / count : null, samples: exact ? count : undefined };
  };
  const speed = average("avgSpeed", "speedSamples");
  const ttft = average("avgTtftMs", "ttftSamples");
  return {
    requests, totalTokens: sum(parts, p => p.metrics.totalTokens),
    cost: requests && !parts.some(p => p.metrics.requests && p.metrics.cost != null) ? null :
      sum(parts, p => p.metrics.cost ?? 0),
    unpricedRequests: sum(parts, p => p.metrics.unpricedRequests),
    avgSpeed: speed.value, speedSamples: speed.samples, avgTtftMs: ttft.value, ttftSamples: ttft.samples,
  };
}

function mergeSummaries(windows: RequestWindow[]): RequestPage["summary"] {
  const parts = windows.map(({ rows, summary }) => {
    const { totals, byAccount } = summary;
    const needsCounts = rows.length === totals.requests && [totals, ...byAccount].some(
      m => m.speedSamples === undefined || m.ttftSamples === undefined);
    return { totals, byAccount, samples: needsCounts ? countSamples(rows) : undefined };
  });
  const inputTokens = sum(parts, p => p.totals.inputTokens);
  const cachedTokens = sum(parts, p => p.totals.cachedTokens);
  const cacheWriteTokens = sum(parts, p => p.totals.cacheWriteTokens);
  const prompt = inputTokens + cachedTokens + cacheWriteTokens;
  // Preserve the raw account ID used by the server's equality filter, including the unattributed sentinel.
  const accounts = group(parts.flatMap(p => p.byAccount.map(metrics => ({
    metrics, samples: p.samples?.get(metrics.id),
  }))), p => p.metrics.id);
  return {
    totals: {
      ...mergeMetrics(parts.map(p => ({ metrics: p.totals, samples: p.samples?.get(null) }))),
      inputTokens, cachedTokens, cacheWriteTokens, outputTokens: sum(parts, p => p.totals.outputTokens),
      cacheHitRate: prompt ? cachedTokens / prompt : null,
    },
    byAccount: [...accounts].map(([id, group]) => ({
      id, label: group[0].metrics.label, ...mergeMetrics(group),
    })).sort((a, b) => b.totalTokens - a.totalTokens),
  };
}

export function mergeRequestPages(
  inputs: readonly FleetPageInput<RequestWindow>[],
  filters: Partial<Pick<RequestFilters, "offset" | "order">> = {},
  options: FleetMergeOptions = {},
): FleetRequestPage {
  const attributeHosts = options.attributeHosts ?? true;
  const results = pages(inputs);
  const windows = results.map(r => r.page);
  const pageSize = windows[0]?.pageSize ?? 40;
  const total = sum(windows, p => p.total);
  const offset = pageOffset(total, filters.offset ?? 0, pageSize);
  const start = offset - (windows[0]?.offset ?? 0);
  const rows = results.flatMap(r => sourced(r.page.rows, r)).sort((a, b) => {
    const cache = filters.order === "cache" ? (a.cacheHit ?? Infinity) - (b.cacheHit ?? Infinity) : 0;
    return cache || (filters.order === "oldest" ? a.at - b.at : b.at - a.at) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : a.hostId.localeCompare(b.hostId));
  });
  const dates = windows.flatMap(p => p.updatedAt == null ? [] : [p.updatedAt]);
  return {
    total, offset, pageSize, rows: rows.slice(start, start + pageSize), partialError: errors(inputs, attributeHosts),
    summary: mergeSummaries(windows),
    tree: windows.length === 1 ? windows[0].tree : undefined,
    providers: unique(windows.flatMap(p => p.providers)),
    models: unique(windows.flatMap(p => p.models)),
    accounts: [...group(windows.flatMap(p => p.accounts), a => a.id).values()].map(items => items[0]),
    sessions: [...group(windows.flatMap(p => p.sessions), s => JSON.stringify([s.provider, s.id])).values()].map(items => items[0]),
    indexing: windows.some(p => p.indexing),
    scanned: sum(windows, p => p.scanned), sources: sum(windows, p => p.sources), skipped: sum(windows, p => p.skipped),
    updatedAt: dates.length ? Math.max(...dates) : null,
  };
}
