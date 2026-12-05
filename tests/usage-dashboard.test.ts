import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activityWeeks,
  cardHistory,
  formatHistoryReading,
  metricValue,
  modelShare,
  modelUsage,
  periodMetricValue,
} from "../plugins/ccusage-stats/client/dashboard-data";
import { formatUsageCost } from "../plugins/ccusage-stats/client/format";
import { filterUsageReport } from "../plugins/ccusage-stats/client/report-filter";
import { createSessionList } from "../plugins/ccusage-stats/server/session-list";
import { addUsage, EMPTY_USAGE, usageReportSchema, isCostPartial, type SessionUsage, type UsageReport } from "../plugins/ccusage-stats/shared/usage";
import { sidebarMeter } from "../plugins/ccusage-stats/client/data";

test("sidebar keeps the token bar when prices are pending or all-unknown, but retains cost meter for partial days", () => {
  const day = (period: string, cost: number | null, costPending?: true) => ({
    period,
    usage: {
      ...EMPTY_USAGE,
      totalTokens: 162_000_000,
      cost,
      ...(cost === null && !costPending ? { unpricedTokens: 162_000_000 } : {}),
      ...(costPending ? { costPending: true as const } : {}),
    },
    agents: [{
      agent: "antigravity",
      usage: {
        ...EMPTY_USAGE,
        totalTokens: 162_000_000,
        cost,
        ...(cost === null && !costPending ? { unpricedTokens: 162_000_000 } : {}),
        ...(costPending ? { costPending: true as const } : {}),
      },
      models: [],
    }],
  });
  const report = { daily: [day("2026-12-01", 12), day("2026-12-02", null), day("2026-12-03", 7.67)] };
  assert.deepEqual(sidebarMeter(report), { measure: "totalTokens", typical: null });
  const priced = { daily: report.daily.map(row => row.usage.cost === null ? day(row.period, 8) : row) };
  assert.equal(sidebarMeter(priced).measure, "cost");
  assert.equal(sidebarMeter(priced).typical?.cost, 10);
  assert.deepEqual(sidebarMeter({ ...priced, historyPending: true }), { measure: "totalTokens", typical: null });
  assert.deepEqual(sidebarMeter({ daily: [...priced.daily.slice(0, 2), day("2026-12-03", null)] }), { measure: "totalTokens", typical: null });
  assert.deepEqual(sidebarMeter({ daily: [...priced.daily.slice(0, 2), day("2026-12-03", null, true)] }), { measure: "totalTokens", typical: null });
  assert.deepEqual(sidebarMeter({ daily: [day("2026-12-01", 12), day("2026-12-02", null, true), day("2026-12-03", 7.67)] }), { measure: "totalTokens", typical: null });
  assert.deepEqual(sidebarMeter({ daily: [day("2026-12-03", 7.67)] }), { measure: "totalTokens", typical: null });
  assert.deepEqual(sidebarMeter({ daily: [...priced.daily.slice(0, 2), day("2026-12-03", 0)] }), { measure: "totalTokens", typical: null });
  assert.deepEqual(sidebarMeter({ daily: [] }), { measure: "totalTokens", typical: null });

  // Partial unpriced agent on today or historical days no longer degrades the cost meter.
  const partialToday = {
    period: "2026-12-03",
    usage: { ...EMPTY_USAGE, totalTokens: 200_000_000, cost: 7.67, unpricedTokens: 38_000_000, unpricedModels: ["gemini-4-argon-trial"] },
    agents: [
      { agent: "claude", usage: { ...EMPTY_USAGE, totalTokens: 162_000_000, cost: 7.67 }, models: [] },
      { agent: "antigravity", usage: { ...EMPTY_USAGE, totalTokens: 38_000_000, cost: null, unpricedTokens: 38_000_000 }, models: [] },
    ],
  };
  const partialReport = { daily: [day("2026-12-01", 12), day("2026-12-02", 8), partialToday] };
  assert.equal(sidebarMeter(partialReport).measure, "cost");
  assert.equal(sidebarMeter(partialReport).typical?.cost, 10);
});

test("activity follows the agent filter and distinguishes an idle date from the edge of the scan", () => {
  const report: UsageReport = {
    generatedAt: 0, today: "2026-11-02", timezone: "America/Los_Angeles", agents: ["codex", "antigravity"],
    daily: [], weekly: [], monthly: [], recentSessions: [], refreshError: null,
    activity: [
      { day: "2026-10-31", sources: [{ agent: "codex", tokens: 100 }, { agent: "antigravity", tokens: 250 }] },
      { day: "2026-11-01", sources: [{ agent: "codex", tokens: 150 }] },
      { day: "2026-11-02", sources: [] },
    ],
  };
  assert.deepEqual(activityWeeks(report)[0].map(({ tokens }) => tokens), [null, null, null, null, null, 350, 150]);
  const selected = activityWeeks(filterUsageReport(report, "antigravity"));
  assert.deepEqual(selected[0].slice(-2).map(({ tokens }) => tokens), [250, 0]);
  assert.deepEqual(selected[1][0], { day: "2026-11-02", tokens: 0 });
  assert.equal(selected[1][1].tokens, null);

  const legacy = { daily: [{ period: "2026-11-02", usage: { ...EMPTY_USAGE, totalTokens: 19 }, agents: [] }] };
  assert.equal(activityWeeks(legacy)[0][0].tokens, 19);
});

test("model rows combine priced and unknown rows into partial known cost while keeping all-unknown and costPending null", () => {
  const a = { ...EMPTY_USAGE, totalTokens: 150, inputTokens: 90, cacheReadTokens: 50, outputTokens: 10, cost: null, unpricedTokens: 150, unpricedModels: ["shared-model"] };
  const b = { ...EMPTY_USAGE, totalTokens: 50, cacheReadTokens: 40, outputTokens: 10, cost: 0.1 };
  const models = modelUsage({ period: "total", usage: EMPTY_USAGE, agents: [
    { agent: "codex", usage: a, models: [{ model: "shared-model", usage: a }] },
    { agent: "opencode", usage: b, models: [{ model: "shared-model", usage: b }] },
  ] });
  assert.equal(models.length, 1);
  assert.equal(metricValue(models[0].usage, "cost"), 0.1);
  assert.equal(models[0].usage.unpricedTokens, 150);
  assert.equal(isCostPartial(models[0].usage), true);
  assert.equal(formatUsageCost(models[0].usage), "~$0.10");
  assert.equal(metricValue(models[0].usage, "output"), 20);
  assert.equal(metricValue(models[0].usage, "cache"), 0.5);
  assert.equal(metricValue(EMPTY_USAGE, "cache"), null);

  const allUnknown = addUsage(a, { ...a, totalTokens: 50, unpricedTokens: 50 });
  assert.equal(allUnknown.cost, null);
  assert.equal(allUnknown.unpricedTokens, 200);
  assert.equal(formatUsageCost(allUnknown), "—");

  const pending = addUsage(b, { ...EMPTY_USAGE, totalTokens: 80, cost: null, costPending: true });
  assert.equal(pending.cost, null);
  assert.equal(pending.costPending, true);
  assert.equal(formatUsageCost(pending), "—");
});

test("periodMetricValue preserves known agent costs even when another agent has costPending", () => {
  const partialPeriod = {
    period: "2026-11",
    usage: { ...EMPTY_USAGE, totalTokens: 100_000_000, cost: 2251.42, unpricedTokens: 3_990_000 },
    agents: [],
  };
  assert.deepEqual(periodMetricValue(partialPeriod, "cost"), { value: 2251.42, partial: true });

  const pendingPeriod = {
    period: "2026-11",
    usage: { ...EMPTY_USAGE, totalTokens: 100_000_000, cost: null, costPending: true as const },
    agents: [
      { agent: "codex", usage: { ...EMPTY_USAGE, totalTokens: 40_000_000, cost: null, costPending: true as const }, models: [] },
      { agent: "antigravity", usage: { ...EMPTY_USAGE, totalTokens: 30_000_000, cost: 340.08 }, models: [] },
      { agent: "claude", usage: { ...EMPTY_USAGE, totalTokens: 30_000_000, cost: 120 }, models: [] },
    ],
  };
  assert.deepEqual(periodMetricValue(pendingPeriod, "cost"), { value: 460.08, partial: true });

  const fullyPending = {
    period: "2026-11",
    usage: { ...EMPTY_USAGE, totalTokens: 40_000_000, cost: null, costPending: true as const },
    agents: [
      { agent: "codex", usage: { ...EMPTY_USAGE, totalTokens: 40_000_000, cost: null, costPending: true as const }, models: [] },
    ],
  };
  assert.deepEqual(periodMetricValue(fullyPending, "cost"), { value: null, partial: false });
});

test("lifetime session ranking covers earlier pages and keeps activity sorting as the default", () => {
  const rows: SessionUsage[] = Array.from({ length: 13 }, (_, index) => ({
    id: `codex-session-${index}`, agent: "codex", models: [], lastActivity: "2026-11-02T12:00:00Z",
    usage: { ...EMPTY_USAGE, totalTokens: index },
  }));
  rows.push({ ...rows[0], id: "agy", agent: "antigravity", usage: { ...EMPTY_USAGE, totalTokens: 500 } });
  const list = createSessionList("Asia/Hong_Kong");
  assert.equal(list(rows, {}, true).sessions[0].id, rows[0].id);
  assert.equal(list(rows, { sort: "tokens" }, true).sessions[0].id, "agy");
  assert.equal(list(rows, { sort: "tokens", agent: "codex" }, true).sessions[0].id, rows[12].id);
  const page = list(rows, { sort: "tokens", agent: "codex", offset: 12 }, true);
  assert.equal(page.sessions[0].id, rows[0].id);
  assert.equal(page.total, 13);
});

test("past KPI windows end at the inspected period and the all-time window ends at the latest", () => {
  const days = Array.from({ length: 20 }, (_, i) => ({ period: String(i + 1), usage: EMPTY_USAGE, agents: [] }));
  assert.deepEqual(cardHistory(days, "daily", "13"), days.slice(1, 13));
  assert.deepEqual(cardHistory(days, "daily", "1"), days.slice(0, 1));
  assert.deepEqual(cardHistory(days, "total", "all"), days.slice(-12));
});

test("model percentages and history readouts follow the chosen metric and support partial ~ prefixes", () => {
  const model = { ...EMPTY_USAGE, totalTokens: 100, cost: 4 };
  const period = { ...EMPTY_USAGE, totalTokens: 1000, cost: 5, unpricedTokens: 200 };
  assert.equal(modelShare(model, period, "tokens"), 0.1);
  assert.equal(modelShare(model, period, "cost"), 0.8);
  assert.equal(modelShare(model, { ...period, cost: null }, "cost"), null);
  assert.equal(modelShare({ ...model, cost: null, unpricedTokens: 100 }, period, "cost"), null);
  assert.equal(modelShare({ ...model, cost: 0 }, period, "cost"), 0);
  assert.equal(modelShare(model, { ...period, cost: 0 }, "cost"), null);
  assert.equal(formatHistoryReading(123456, "output"), "123,456 tokens");
  assert.equal(formatHistoryReading(null, "cost"), "—");
  assert.equal(formatHistoryReading(0, "cost"), "$0.00");
  assert.equal(formatHistoryReading(2251.42, "cost", { partial: true }), "~$2,251.42");
  assert.equal(formatHistoryReading(0.00245, "cost"), "$0.00245");
  assert.equal(formatHistoryReading(0.0000001, "cost"), "<$0.000001");
  assert.equal(formatHistoryReading(0.14324, "cache"), "14.32%");
});


test("Chinese history token readings omit English tokens while English remains compatible", () => {
  for (const locale of ["zh-CN", "zh", "ZH-TW"]) {
    const reading = formatHistoryReading(3990000, "tokens", { locale });
    assert.equal(reading, "3,990,000 Token");
    assert.doesNotMatch(reading, /tokens/i);
  }
  assert.equal(formatHistoryReading(123456, "tokens"), "123,456 tokens");
});

test("usage report schema rejects twenty-one unpriced model names and accepts twenty", () => {
  const models = Array.from({ length: 21 }, (_, i) => `unknown-${i}`);
  const report = (count: number) => ({ generatedAt: 1, today: "2026-12-06", timezone: "UTC", agents: [],
    daily: [{ period: "2026-12-06", agents: [], usage: { ...EMPTY_USAGE, totalTokens: 21, cost: null, unpricedTokens: 21, unpricedModels: models.slice(0, count) } }],
    weekly: [], monthly: [], recentSessions: [], refreshError: null });
  assert.equal(usageReportSchema.safeParse(report(21)).success, false);
  assert.equal(usageReportSchema.safeParse(report(20)).success, true);
  const merged = addUsage(report(20).daily[0].usage, { ...EMPTY_USAGE, totalTokens: 1, cost: null, unpricedTokens: 1, unpricedModels: [models[20]] });
  assert.deepEqual(merged.unpricedModels, [...models].sort().slice(0, 20));
});
