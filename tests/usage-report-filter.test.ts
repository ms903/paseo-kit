import assert from "node:assert/strict";
import { test } from "node:test";
import { agentSeriesKey, foldAgents } from "../plugins/ccusage-stats/client/data";
import { filterUsageReport, reportAgentOptions } from "../plugins/ccusage-stats/client/report-filter";
import { EMPTY_USAGE, isCostPartial, type AgentUsage, type Usage, type UsagePeriod, type UsageReport } from "../plugins/ccusage-stats/shared/usage";

function usage(n: number, cost: number | null = n): Usage {
  return {
    inputTokens: n, outputTokens: 2 * n, cacheCreationTokens: 3 * n,
    cacheReadTokens: 4 * n, totalTokens: 10 * n, cost,
    ...(cost === null ? { unpricedTokens: 10 * n } : {}),
  };
}

function source(agent: string, n: number, cost: number | null = n): AgentUsage {
  return { agent, usage: usage(n, cost), models: [{ model: "shared-model", usage: usage(n, cost) }] };
}

function bucket(period: string, ...agents: AgentUsage[]): UsagePeriod {
  return { period, usage: usage(10000, null), agents };
}

function fixture(): UsageReport {
  const codex = source("codex", 60, null);
  return {
    generatedAt: 123, revision: "test:2", refreshing: false, refreshError: null,
    today: "2026-11-01", timezone: "America/Los_Angeles",
    agents: ["codex", "claude", "gemini", "pi", "opencode"],
    daily: [
      bucket("2026-10-30", codex, source("opencode", 3)),
      bucket("2026-10-31", codex),
      bucket("2026-11-01", codex, source("opencode", 2)),
    ],
    weekly: [bucket("2026-10-19", codex), bucket("2026-10-26", codex, source("opencode", 15))],
    monthly: [bucket("2026-10", codex, source("opencode", 50)), bucket("2026-11", codex, source("opencode", 2))],
    total: bucket("total", codex, source("opencode", 900), source("archived-days", 10)),
    recentSessions: ["codex", "opencode"].map(agent => ({
      id: "shared-session-id", agent, usage: usage(3), models: [], lastActivity: null,
    })),
    sessionAgents: ["codex", "opencode", "archived-sessions"],
  };
}

test("selects exact agent totals, costs, model usage and sessions across independent report periods", () => {
  const raw = fixture();
  const original = structuredClone(raw);
  assert.equal(filterUsageReport(raw, null), raw);
  assert.equal(filterUsageReport(raw, undefined), raw);
  const selected = filterUsageReport(raw, "opencode");
  assert.deepEqual(selected.agents, ["opencode"]);
  assert.deepEqual(selected.daily.map(day => day.usage), [usage(3), EMPTY_USAGE, usage(2)]);
  assert.deepEqual(selected.weekly.map(week => week.usage), [EMPTY_USAGE, usage(15)]);
  assert.deepEqual(selected.monthly.map(month => month.usage), [usage(50), usage(2)]);
  assert.deepEqual(selected.total?.usage, usage(900));
  assert.deepEqual(selected.daily.map(day => day.period), raw.daily.map(day => day.period));
  assert.deepEqual(selected.daily[1].agents, []);
  for (const period of [...selected.daily, ...selected.weekly, ...selected.monthly, selected.total!]) {
    if (period.usage.totalTokens === 0) continue;
    assert.deepEqual(period.agents, [{
      agent: "opencode", usage: period.usage, models: [{ model: "shared-model", usage: period.usage }],
    }]);
  }
  assert.deepEqual(selected.recentSessions, [raw.recentSessions[1]]);
  assert.equal(selected.timezone, raw.timezone);
  assert.equal(selected.today, raw.today);
  assert.equal(selected.revision, raw.revision);
  assert.deepEqual(filterUsageReport(raw, "codex").total?.usage, usage(60, null));
  assert.deepEqual(raw, original);
});

test("offers exact source identities including hidden chart series and older sessions, without inventing Other", () => {
  const report = fixture();
  report.weekly.push(bucket("2026-10-12", source("Pi", 4)));
  assert.deepEqual(reportAgentOptions(report), [
    "codex", "claude", "gemini", "pi", "opencode", "Pi", "archived-days", "archived-sessions",
  ]);
  const actualOther = source("other", 17);
  report.daily[2].agents.push(actualOther);
  assert.ok(reportAgentOptions(report, ["extra-index", "extra-index"]).includes("other"));
  assert.deepEqual(filterUsageReport(report, "other").daily.at(-1)?.agents, [actualOther]);
  assert.deepEqual(filterUsageReport(report, "Pi").weekly.at(-1)?.usage, usage(4));
  assert.deepEqual(filterUsageReport(report, "pi").weekly.at(-1)?.usage, EMPTY_USAGE);
  assert.deepEqual(filterUsageReport(report, "archived-days").total?.usage, usage(10));
});

test("preserves partial and legacy report state; an absent provider gets empty dated buckets", () => {
  const report = fixture();
  delete report.total;
  delete report.sessionAgents;
  report.historyPending = true;
  report.sessionsPending = true;
  const selected = filterUsageReport(report, "pending-agent");
  assert.equal(selected.total, undefined);
  assert.equal(selected.historyPending, true);
  assert.equal(selected.sessionsPending, true);
  for (const kind of ["daily", "weekly", "monthly"] as const) {
    assert.deepEqual(selected[kind], report[kind].map(({period}) => ({period, usage: EMPTY_USAGE, agents: []})));
  }
  assert.deepEqual(selected.recentSessions, []);
  report.recentSessions[0] = { ...report.recentSessions[0], agent: "legacy-sessions" };
  assert.ok(reportAgentOptions(report).includes("legacy-sessions"));
});

test("combines repeated source rows preserving known partial costs, all-unknown nulls, and costPending", () => {
  const raw = fixture();
  const first = source("opencode", 1);
  const second = source("opencode", 2, null);
  second.usage.totalTokens = 30;
  second.usage.unpricedTokens = 30;
  second.models.push({ model: "small", usage: usage(1) });
  raw.daily = [bucket(raw.today, first, source("codex", 100), second)];
  const period = filterUsageReport(raw, "opencode").daily[0];
  assert.deepEqual(period.usage, {
    inputTokens: 3, outputTokens: 6, cacheCreationTokens: 9, cacheReadTokens: 12,
    totalTokens: 40, cost: 1, unpricedTokens: 30,
  });
  assert.equal(isCostPartial(period.usage), true);
  assert.deepEqual(period.agents, [{
    agent: "opencode",
    usage: period.usage,
    models: [
      { model: "shared-model", usage: { inputTokens: 3, outputTokens: 6, cacheCreationTokens: 9, cacheReadTokens: 12, totalTokens: 30, cost: 1, unpricedTokens: 20 } },
      { model: "small", usage: usage(1) },
    ],
  }]);

  // All-unknown repeated rows remain cost: null.
  raw.daily = [bucket(raw.today, source("codex", 2, null), source("codex", 3, null))];
  assert.deepEqual(filterUsageReport(raw, "codex").daily[0].usage, usage(5, null));

  // Any costPending row keeps parent cost: null, costPending: true.
  const pendingRow: AgentUsage = {
    agent: "codex",
    usage: { ...usage(2, null), unpricedTokens: undefined, costPending: true },
    models: [],
  };
  raw.daily = [bucket(raw.today, source("codex", 1, 5), pendingRow)];
  const pendingPeriod = filterUsageReport(raw, "codex").daily[0];
  assert.equal(pendingPeriod.usage.cost, null);
  assert.equal(pendingPeriod.usage.costPending, true);
});

test("keeps a source actually named Other distinct and preserves known cost when folding pending small agents", () => {
  const actualOther = source("other", 12);
  const names = ["other", "codex", "claude", "gemini", "opencode", "pi"];
  const rows = [actualOther, ...names.slice(1).map(name => source(name, 1))];
  const folded = foldAgents(rows, names);
  assert.deepEqual(folded.map(row => row.agent), ["other", "codex", "claude", "gemini", null]);
  assert.equal(folded[0], actualOther);
  assert.deepEqual(folded.at(-1)?.usage, usage(2));
  assert.equal(new Set(folded.map(row => agentSeriesKey(row.agent))).size, folded.length);
  assert.deepEqual(foldAgents([actualOther], ["other"]), [actualOther]);

  // A costPending overflow agent must not wipe out a priced overflow agent in "Other agents".
  const pricedOverflow = source("opencode", 2, 5);
  const pendingOverflow: AgentUsage = {
    agent: "pi",
    usage: { ...usage(3, null), unpricedTokens: undefined, costPending: true },
    models: [],
  };
  for (const pair of [[pricedOverflow, pendingOverflow], [pendingOverflow, pricedOverflow]] as const) {
    const withPending = foldAgents([...rows.slice(0, 4), ...pair], names);
    const otherBucket = withPending.at(-1)!;
    assert.equal(otherBucket.agent, null);
    assert.equal(otherBucket.usage.cost, 5);
    assert.equal(otherBucket.usage.unpricedTokens, undefined);
    assert.equal(otherBucket.usage.costPending, undefined);
    assert.equal(isCostPartial(otherBucket.usage), false);
  }

  // When every overflow agent is costPending, "Other agents" stays cost: null with costPending: true.
  const onlyPending = foldAgents([...rows.slice(0, 4), pendingOverflow], names);
  assert.equal(onlyPending.at(-1)?.usage.cost, null);
  assert.equal(onlyPending.at(-1)?.usage.costPending, true);
  assert.equal(onlyPending.at(-1)?.usage.unpricedTokens, undefined);
});
