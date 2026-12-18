import type { AgentTreeSnapshot } from "./agent-tree";
import { agyRequestPerformance, latestRequestMeta, type AgyTurn } from "./performance";
import type { AgyRates } from "../shared/pricing";
import { randomUUID } from "node:crypto";
import { createAntigravityReport, mergeAntigravity } from "./antigravity";
import {
  EMPTY_USAGE, addUsage,
  SESSION_PAGE_SIZE,
  type AgentUsage,
  type ModelUsage,
  type SessionUsage,
  type Usage,
  type UsagePeriod,
  type UsageReport,
  type UsageRead,
  type ReportResponse,
  type ScanProgress,
} from "../shared/usage";
import {
  runCcusage,
  type RawAgentRow,
  type RawModel,
  type RawReport,
  type RawRow,
} from "./ccusage";
import { createReportPricer, type ReportPrices } from "./codex-prices";
import { createPriceCatalog, pricingDeadline, type PriceCatalog } from "./price-catalog";
import { createUsageHistory, oldestReportDay, REPORT_MONTHS, type RecentSessions, type RefreshMode } from "./usage-history";
import { emptyRow, rollupDays } from "./usage-rows";
import { createUsageStore } from "./usage-store";
import { createSessionList, type SessionListInput, type SessionListResult } from "./session-list";

const AUTO_REFRESH_MS = 45 * 60_000;
const MAX_RETRY_DELAY_MS = 3 * 60 * 60_000;
const SERIES_LENGTH = { daily: 30, weekly: 12, monthly: REPORT_MONTHS } as const;
const DAY_MS = 86_400_000;

function usageOf(row: RawAgentRow | RawModel, total?: number, cost?: number): Usage {
  if (!("modelName" in row) && row.modelBreakdowns.length) return row.modelBreakdowns.map(m => usageOf(m)).reduce(addUsage, EMPTY_USAGE);
  const sum = row.inputTokens + row.outputTokens + row.cacheCreationTokens + row.cacheReadTokens;
  const unknown = "modelName" in row ? row.unpricedTokens ?? (row.missingPricing ? sum : 0) : 0;
  return { inputTokens: row.inputTokens, outputTokens: row.outputTokens, cacheCreationTokens: row.cacheCreationTokens,
    cacheReadTokens: row.cacheReadTokens, totalTokens: total ?? sum,
    cost: "modelName" in row && row.costPending || sum > 0 && unknown >= sum ? null : cost ?? ("cost" in row ? row.cost : 0),
    ...("modelName" in row && row.costPending ? { costPending: true as const } : {}),
    ...(unknown > 0 ? { unpricedTokens: unknown, unpricedModels: "modelName" in row ? [row.modelName] : [] } : {}) };
}

function modelsOf(row: RawAgentRow): ModelUsage[] {
  return row.modelBreakdowns
    .map((model) => ({ model: model.modelName, usage: usageOf(model) }))
    .sort((a, b) => b.usage.totalTokens - a.usage.totalTokens);
}

function agentsOf(row: RawRow): AgentUsage[] {
  // Without per-agent rows (older ccusage), the row itself belongs to one agent.
  const rows = row.agents ?? [row];
  return rows
    .map((agent) => ({
      agent: agent.agent,
      usage: usageOf(agent, agent.totalTokens, agent.totalCost),
      models: modelsOf(agent),
    }))
    .filter((agent) => agent.usage.totalTokens > 0)
    .sort((a, b) => b.usage.totalTokens - a.usage.totalTokens);
}

function periodOf(row: RawRow): UsagePeriod {
  const agents = agentsOf(row);
  const usage = agents.map(a => a.usage).reduce(addUsage, EMPTY_USAGE);
  return { period: row.period, usage, agents };
}

function sessionOf(row: RawRow): SessionUsage {
  return {
    id: row.period,
    agent: row.agent,
    usage: usageOf(row, row.totalTokens, row.totalCost),
    models: modelsOf(row),
    lastActivity: row.metadata?.lastActivity ?? null,
  };
}

// Calendar keys are handled as UTC midnights so arithmetic never crosses a DST change.
function dayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function keyMs(key: string): number {
  const [year = 1970, month = 1, day = 1] = key.split("-").map(Number);
  return Date.UTC(year, month - 1, day);
}

export function localToday(timezone: string): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** The last `length` period keys ending at the one containing `today`, oldest first. */
function periodKeys(kind: keyof typeof SERIES_LENGTH, today: string): string[] {
  const length = SERIES_LENGTH[kind];
  const todayMs = keyMs(today);
  const keys: string[] = [];
  if (kind === "monthly") {
    const date = new Date(todayMs);
    for (let back = length - 1; back >= 0; back -= 1) {
      const month = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - back, 1));
      keys.push(month.toISOString().slice(0, 7));
    }
    return keys;
  }
  // ccusage weeks start on Monday and are keyed by that date.
  const step = kind === "weekly" ? 7 * DAY_MS : DAY_MS;
  const end =
    kind === "weekly" ? todayMs - ((new Date(todayMs).getUTCDay() + 6) % 7) * DAY_MS : todayMs;
  for (let back = length - 1; back >= 0; back -= 1) keys.push(dayKey(end - back * step));
  return keys;
}

function series(kind: keyof typeof SERIES_LENGTH, rows: RawRow[], today: string, from?: string): UsagePeriod[] {
  const byPeriod = new Map(rows.map((row) => [row.period, row]));
  const keys = periodKeys(kind, today).filter((key) => !from || (kind === "monthly" ? key + "-01" : key) >= from);
  return keys.map((key) => {
    const row = byPeriod.get(key);
    return row ? periodOf(row) : { period: key, usage: EMPTY_USAGE, agents: [] };
  });
}

function agentOrder(rows: RawRow[]): string[] {
  const totals = new Map<string, number>();
  for (const row of rows) {
    for (const agent of row.agents ?? [row]) {
      totals.set(agent.agent, (totals.get(agent.agent) ?? 0) + agent.totalTokens);
    }
  }
  return [...totals.entries()]
    .filter(([, total]) => total > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([agent]) => agent);
}

function buildReport(
  raw: RawReport, timezone: string, today: string, generatedAt: number, sessions: SessionUsage[],
  options: { from?: string; allDates: boolean },
): UsageReport {
  const { from, allDates } = options;
  const firstDay = from ?? oldestReportDay(today);
  const firstMs = keyMs(firstDay);
  const byDay = new Map(raw.daily.map((row) => [row.period, row]));
  const total = allDates ? rollupDays(raw.daily.filter((row) => row.period <= today), "total")[0] : undefined;
  return {
    knownModels: [...new Set(raw.daily.flatMap(r => (r.agents ?? [r]).flatMap(a => a.modelBreakdowns.map(m => m.modelName))))].sort(),
    unpricedModels: [...new Set(raw.daily.flatMap(r => (r.agents ?? [r]).flatMap(a => a.modelBreakdowns.filter(m => m.missingPricing).map(m => m.modelName))))].sort(),
    generatedAt,
    today,
    timezone,
    agents: agentOrder(raw.daily.filter((row) => row.period >= firstDay)),
    sessionAgents: sessionAgentIds(sessions),
    daily: series("daily", raw.daily, today, from),
    weekly: series("weekly", raw.weekly, today, from),
    monthly: series("monthly", raw.monthly, today, from),
    activity: Array.from({ length: (keyMs(today) - firstMs) / DAY_MS + 1 }, (_, index) => {
      const day = dayKey(firstMs + index * DAY_MS);
      const row = byDay.get(day);
      const sources = row ? (row.agents ?? [row]).filter(({ totalTokens }) => totalTokens > 0)
        .map(({ agent, totalTokens }) => ({ agent, tokens: totalTokens })) : [];
      return { day, sources };
    }),
    total: allDates ? periodOf(total ?? emptyRow("total", "all")) : undefined,
    recentSessions: sessions.slice(0, SESSION_PAGE_SIZE),
    refreshError: null,
  };
}

function sessionAgentIds(sessions: SessionUsage[]): string[] {
  return [...new Set(sessions.map(({ agent }) => agent))].sort();
}

interface Snapshot {
  report: UsageReport;
  sessions: SessionUsage[];
  sessionsComplete: boolean;
}

export interface ReportCache {
  invalidatePrices(): void;
  readonly pricingRevision: number;
  requestPrices(): Promise<PriceCatalog>;
  agyRoster(): { requests: ReturnType<typeof latestRequestMeta>; activities: ReturnType<ReturnType<typeof createAntigravityReport>["activities"]> };
  agyPerformance(session: string, turn?: AgyTurn): Promise<ReturnType<typeof agyRequestPerformance>>;
  read(refresh?: boolean): Promise<ReportResponse>;
  read(refresh: boolean | undefined, knownRevision: string | undefined): Promise<UsageRead>;
  updatePrices(): Promise<ReportResponse>;
  sessions(refreshReport?: boolean): Promise<SessionUsage[]>;

  refreshSession(sessionId: string): Promise<SessionUsage | undefined>;
  listSessions(input: SessionListInput, tree?: AgentTreeSnapshot): Promise<SessionListResult>;
  stop(): void;
}

export function createReportCache(scan = runCcusage, cacheDirectory?: string, rates?: () => AgyRates): ReportCache {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let pricingRevision = 0;
  const catalogSource = createPriceCatalog(signal);
  let effectiveCatalog: PriceCatalog = new Map();
  const priceCatalog = {
    async read() { effectiveCatalog = await catalogSource.read(); return effectiveCatalog; },
    async update() { await catalogSource.update(); effectiveCatalog = await catalogSource.read(); return effectiveCatalog; },
  };
  const store = createUsageStore(timezone, cacheDirectory, signal, () => JSON.stringify([rates?.() ?? {}, [...effectiveCatalog]]));
  const preparePrices = createReportPricer(undefined, store, undefined, rates);
  const readAntigravity = createAntigravityReport(store, undefined, rates);
  const sessionList = createSessionList(timezone);
  const history = createUsageHistory(timezone, signal, scan, store, (kind, since, until) => {
    const window = { since, until };
    if (kind === "daily") startStage(until ? "dailyHistory" : "recentUsage", window);
    else startStage(until ? "sessionHistory" : "recentSessions", window);
  });
  let snapshot: Snapshot | undefined;
  const instance = randomUUID();
  let version = 0;
  let activePricingRevision = 0;
  let rendered: { history: string; antigravity: RawReport; catalog: PriceCatalog } | undefined;
  let startup: Promise<void> | undefined;
  let refreshAfterRestore = false;
  let restored = false;
  let running = false;
  let nextRefreshAt = 0;
  let failures = 0;
  let refreshError: string | null = null;
  let priceUpdate: Promise<ReportResponse> | null = null;
  let pricesChanged = false;
  let manualRequested = false;
  let browsingSessions = false;
  let stage: { name: ScanProgress["stage"]; start: number; window?: ScanProgress["window"] } | undefined;
  const codexReads = new Set<string>();

  function startStage(name: ScanProgress["stage"], window?: ScanProgress["window"]) {
    if (stage?.name !== name) stage = { name, start: Date.now() };
    stage.window = window;
  }

  function trackCodexRead(id: string) {
    codexReads.add(id);
    return () => { codexReads.delete(id); };
  }

  async function publish(
    today: string, daily: RawRow[], lifetimeSessions: RawRow[], antigravity: RawReport, prices: ReportPrices,
    options: { from?: string; sessionsKnownFrom?: string; sessionError?: string | null; refreshed?: boolean } = {},
  ) {
    if (activePricingRevision !== pricingRevision) return;
    const sessionsPending = options.sessionsKnownFrom !== undefined;
    const base: RawReport = { daily, weekly: [], monthly: [], session: lifetimeSessions };
    prices(base, options.sessionsKnownFrom);
    if (signal.aborted) throw new Error("Usage scan cancelled");
    const oldestDay = oldestReportDay(today);
    const calendarDays = daily.filter((row) => row.period >= oldestDay);
    base.weekly = rollupDays(calendarDays, "weekly");
    base.monthly = rollupDays(calendarDays, "monthly");
    const raw = mergeAntigravity(base, antigravity);
    const sessions = raw.session.map(sessionOf);
    if ((sessionsPending || options.sessionError) && !base.session.length && snapshot) {
      sessions.push(...snapshot.sessions.filter((row) => row.agent !== "antigravity"));
    }
    sessions.sort((a, b) => (b.lastActivity ?? "").localeCompare(a.lastActivity ?? "")
      || a.agent.localeCompare(b.agent) || a.id.localeCompare(b.id));
    const sessionsComplete = (!sessionsPending && !options.sessionError) || !!snapshot?.sessionsComplete;
    const report = buildReport(raw, timezone, today, Date.now(), sessions, {
      from: options.from, allDates: !options.from && history.allDates,
    });
    if (options.from) report.historyPending = true;
    if (sessionsPending) report.sessionsPending = true;
    report.sessionRefreshError = options.sessionError ?? null;
    report.usageRefreshedAt = options.refreshed ? report.generatedAt : snapshot?.report.usageRefreshedAt;
    version++;
    snapshot = { report, sessions, sessionsComplete };
    const olderSessions = sessionsComplete && sessions.length >= SESSION_PAGE_SIZE
      ? sessions.slice(SESSION_PAGE_SIZE) : undefined;
    await store.saveReport({ ...report, olderSessions });
  }

  async function refresh(mode: RefreshMode) {
    const scanPricingRevision = pricingRevision;
    activePricingRevision = scanPricingRevision;
    const today = localToday(timezone);
    const previousReads = history.dailyReads;
    startStage(mode === "prices" ? "totals" : "recentUsage");
    try {
      const prices = priceCatalog.read();
      const inputs = Promise.all([readAntigravity(timezone, signal, undefined, prices), prices]);
      const needsCalendar = !snapshot || !!snapshot.report.historyPending;
      const needsSessions = needsCalendar || (!!snapshot?.report.sessionsPending && (!rendered || mode === "manual"));
      const tomorrow = dayKey(keyMs(today) + DAY_MS);
      // A bounded session row can identify a pricing source, but only a joined lifetime row belongs in the session list.
      let recentSessions: RecentSessions | undefined;
      let recentPrices: ReportPrices | undefined;
      const days = history.readDays(today, needsSessions ? async (recent, since) => {
        const [antigravity, catalog] = await inputs;
        startStage("recentSessions");
        if (!snapshot) {
          const prices = await preparePrices([], timezone, catalog, signal, ["daily"]);
          await publish(today, structuredClone(recent), [], antigravity, prices, { from: since, sessionsKnownFrom: tomorrow });
        }
        recentSessions = await history.prepareSessions(today, mode);
        const window = recentSessions.window;
        recentPrices = await preparePrices(window?.recent ?? [], timezone, catalog, signal, ["daily"], trackCodexRead);
        if (needsCalendar) {
          await publish(today, structuredClone(recent), [], antigravity, recentPrices, {
            from: since, sessionsKnownFrom: window?.since ?? tomorrow, sessionError: recentSessions.error?.message,
          });
        }
      } : undefined, mode);
      const reads = [days, inputs] as const;
      const [daily, pricing] = await Promise.all(reads).finally(() => Promise.allSettled(reads));
      let [antigravity, catalog] = pricing;
      if (recentPrices) {
        const window = recentSessions?.window;
        await publish(today, structuredClone(daily), [], antigravity, recentPrices, {
          sessionsKnownFrom: window?.since ?? tomorrow, sessionError: recentSessions?.error?.message,
        });
      }
      const session = await history.readSessions(today, mode, recentSessions);
      if (pricesChanged) {
        pricesChanged = false;
        catalog = await priceCatalog.read();
        antigravity = await readAntigravity(timezone, signal, undefined, catalog);
      }
      const refreshed = history.dailyReads !== previousReads && !session.error;
      const unchanged = rendered?.history === history.revision && rendered.antigravity === antigravity
        && rendered.catalog === catalog && snapshot?.report.today === today;
      if (unchanged && snapshot && !session.error) {
        const generatedAt = Date.now();
        const usageRefreshedAt = refreshed ? generatedAt : snapshot.report.usageRefreshedAt;
        snapshot.report = { ...snapshot.report, generatedAt, usageRefreshedAt };
        await store.saveRefreshTime(usageRefreshedAt);
      } else {
        startStage("totals");
        const rows = session.rows;
        const incomplete = !!session.error && !rows.length;
        const source = incomplete ? session.pricingWindow?.recent ?? [] : rows;
        const prices = await preparePrices(source, timezone, catalog, signal, ["daily", "session"], trackCodexRead);
        await publish(today, daily, rows, antigravity, prices, {
          sessionError: session.error, refreshed,
          sessionsKnownFrom: incomplete ? session.pricingWindow?.since ?? tomorrow : undefined,
        });
        rendered = { history: history.revision, antigravity, catalog };
      }
      if (history.dailyReads !== previousReads) {
        refreshError = null;
        failures = 0;
        nextRefreshAt = Date.now() + AUTO_REFRESH_MS;
      }
    } catch (error) {
      if (!signal.aborted) {
        failures = Math.min(failures + 1, 5);
        const delay = Math.min(MAX_RETRY_DELAY_MS, AUTO_REFRESH_MS * 2 ** (failures - 1));
        nextRefreshAt = Date.now() + delay;
        refreshError = (error as Error).message;
        console.error(`[ccusage-stats] ${refreshError}`);
      }
    } finally {
      stage = undefined;
      running = false;
      if (scanPricingRevision !== pricingRevision) { pricesChanged = true; rendered = undefined; }
      if (pricesChanged) schedule();
    }
  }

  function schedule() {
    if (!restored || running || signal.aborted) return;
    const mode = manualRequested ? "manual" : pricesChanged ? "prices" : "auto";
    if (mode === "auto") {
      const now = Date.now();
      if (now < nextRefreshAt) return;
      const report = snapshot?.report;
      const lastChecked = report?.usageRefreshedAt;
      // Reuse a fresh, complete report even after the daemon restarts.
      const needsSessionIndex = browsingSessions && !snapshot?.sessionsComplete;
      if (!needsSessionIndex && report?.total && report.activity && !report.sessionsPending && !report.sessionRefreshError &&
        lastChecked !== undefined && lastChecked <= now && now - lastChecked < AUTO_REFRESH_MS) return;
    }
    running = true;
    manualRequested = false;
    pricesChanged = false;
    void refresh(mode);
  }

  async function current(refreshReport = true) {
    // Give a local cache hit one short read on the first request. Log scans never hold the RPC.
    if (refreshReport) refreshAfterRestore = true;
    startup ??= new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 100);
      void priceCatalog.read().then(() => store.readReport()).then((saved) => {
        if (!saved || signal.aborted) return;
        const { olderSessions, ...report } = saved;
        const sessions = report.recentSessions.concat(olderSessions ?? []);
        report.sessionAgents ??= sessionAgentIds(sessions);
        snapshot = {
          report,
          sessions,
          sessionsComplete: olderSessions !== undefined || (
            report.recentSessions.length < SESSION_PAGE_SIZE && !report.sessionsPending && !report.sessionRefreshError
          ),
        };
      }).finally(() => {
        clearTimeout(timer);
        restored = true;
        if (refreshAfterRestore) schedule();
        resolve();
      });
    });
    await startup;
    if (refreshReport) schedule();
  }

  function read(force?: boolean): Promise<ReportResponse>;
  function read(force: boolean | undefined, knownRevision: string | undefined): Promise<UsageRead>;
  async function read(force = false, knownRevision?: string): Promise<UsageRead> {
    if (force && !running) manualRequested = true;
    await current();
    const progress = stage && {
      stage: stage.name, elapsedSeconds: Math.max(0, Math.floor((Date.now() - stage.start) / 1000)),
      ...(stage.window ? { window: stage.window } : {}),
      ...(codexReads.size ? { codexSessions: [...codexReads] } : {}),
    };
    if (snapshot) {
      const revision = `${instance}:${version}`;
      const status = { revision, generatedAt: snapshot.report.generatedAt, usageRefreshedAt: snapshot.report.usageRefreshedAt, refreshing: running, refreshError, progress };
      return knownRevision === revision ? { status: "unchanged", ...status } : { ...snapshot.report, ...status };
    }
    if (refreshError && !running) throw new Error(refreshError);
    return { status: "loading", progress };
  }

  let requestMetadata: ReturnType<typeof latestRequestMeta> = new Map();
  let workerActivities: ReturnType<typeof readAntigravity.activities> = new Map();
  let perfObservations: { until: number; result: ReturnType<typeof readAntigravity.observations> } | undefined;
  function observations() {
    if (!perfObservations || perfObservations.until <= Date.now()) {
      const budget = pricingDeadline(signal, 55_000);
      const result = priceCatalog.read().then(prices => readAntigravity.observations(timezone, budget, prices));
      perfObservations = { until: Date.now() + 15_000, result };
      void result.then(rows => {
        if (perfObservations?.result === result) {
          requestMetadata = latestRequestMeta(rows, Date.now());
          workerActivities = readAntigravity.activities();
        }
      }).catch(() => { /* The next refresh retries after the cache interval. */ });
    }
    return perfObservations.result;
  }
  return {
    get pricingRevision() { return pricingRevision; },
    invalidatePrices() { pricingRevision++; pricesChanged = true; rendered = undefined; perfObservations = undefined; schedule(); },
    requestPrices: priceCatalog.read,
    read,
    updatePrices() {
      priceUpdate ??= (async () => {
        await priceCatalog.update();
        pricesChanged = true;
        return read();
      })().finally(() => { priceUpdate = null; });
      return priceUpdate;
    },
    async sessions(refreshReport) {
      await current(refreshReport);
      return snapshot?.sessions ?? [];
    },
    agyRoster() {
      void observations().catch(() => {});
      return { requests: requestMetadata, activities: workerActivities };
    },
    async agyPerformance(session, turn) {
      return agyRequestPerformance(await observations(), session, Date.now(), turn);
    },
    async refreshSession(sessionId) {
      const budget = pricingDeadline(signal, 10_000);
      const row = await readAntigravity.readSession(sessionId, timezone, budget, undefined, await priceCatalog.read());
      return row && sessionOf(row);
    },
    async listSessions(input, tree) {
      browsingSessions = true;
      await current();
      return sessionList(snapshot?.sessions ?? [], input, snapshot?.sessionsComplete ?? false, tree);
    },
    stop() { lifetime.abort(); },
  };
}
