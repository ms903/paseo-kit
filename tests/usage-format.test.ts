import assert from "node:assert/strict";
import { test } from "node:test";
import {
  agentLabel,
  formatAgo,
  formatCost,
  formatPeriodLong,
  formatPeriodRange,
  formatPeriodShort,
  formatScanProgress,
  formatTokens,
  formatUsageCost,
  periodDateBounds,
  reportTimeFormatter,
} from "../plugins/ccusage-stats/client/format";
import { usageMessages } from "../plugins/ccusage-stats/client/messages";
import { requestRecordsTitle } from "../plugins/ccusage-stats/client/request-messages";
import { EMPTY_USAGE } from "../plugins/ccusage-stats/shared/usage";

test("abbreviates token counts and displays exact, partial ~, and unknown USD amounts", () => {
  assert.equal(formatTokens(0), "0");
  assert.equal(formatTokens(265_741), "266K");
  assert.equal(formatTokens(999_500), "1.00M");
  assert.equal(formatTokens(555_855_928), "556M");
  assert.equal(formatTokens(2_773_484_011), "2.77B");
  assert.equal(formatCost(1_238.47), "$1,238.47");
  assert.equal(formatCost(118.26), "$118.26");
  assert.equal(formatCost(0), "$0.00");
  assert.equal(formatCost(null), "—");
  assert.equal(formatCost(0.001), "<$0.01");

  assert.equal(formatUsageCost({ ...EMPTY_USAGE, totalTokens: 10_000_000, cost: 2251.42 }), "$2,251.42");
  assert.equal(
    formatUsageCost({
      ...EMPTY_USAGE,
      totalTokens: 13_990_000,
      cost: 2251.42,
      unpricedTokens: 3_990_000,
      unpricedModels: ["gemini-4-argon-trial"],
    }),
    "~$2,251.42",
  );
  assert.equal(formatUsageCost({ ...EMPTY_USAGE, totalTokens: 200, cost: 0, unpricedTokens: 100 }), "~$0.00");
  assert.equal(formatUsageCost({ ...EMPTY_USAGE, totalTokens: 3_990_000, cost: null, unpricedTokens: 3_990_000 }), "—");
  assert.equal(formatUsageCost({ ...EMPTY_USAGE, totalTokens: 500_000, cost: null, costPending: true }), "—");
});

test("shows the report's exact calendar dates and inclusive date ranges in en-US and zh-CN", () => {
  assert.equal(formatPeriodLong("daily", "2026-11-18"), "November 18, 2026");
  assert.equal(formatPeriodLong("monthly", "2026-11"), "November 2026");
  assert.equal(formatPeriodShort("monthly", "2025-12"), "Dec ’25");
  assert.equal(formatPeriodRange("monthly", "2026-11", "2026-11-18"), "Nov 1–18, 2026");
  assert.equal(formatPeriodRange("monthly", "2026-10", "2026-11-18"), "Oct 1–31, 2026");
  assert.equal(formatPeriodRange("monthly", "2024-02"), "Feb 1–29, 2024");
  assert.deepEqual(periodDateBounds("monthly", "2024-02"), { since: "2024-02-01", until: "2024-02-29" });
  assert.deepEqual(periodDateBounds("weekly", "2026-11-16", "2026-11-18"), { since: "2026-11-16", until: "2026-11-18" });
  assert.equal(formatPeriodLong("weekly", "2026-11-16", "2026-11-18"), "Nov 16–18, 2026");
  assert.equal(
    formatPeriodLong("weekly", "2026-12-28"),
    "December 28, 2026 – January 3, 2027",
  );
  assert.equal(reportTimeFormatter("Asia/Hong_Kong", true).format(Date.UTC(2026, 10, 19, 20, 50, 39)), "Nov 20, 2026, 04:50:39");
  const utc = Date.UTC(2026, 10, 18, 16, 17);
  assert.equal(reportTimeFormatter("Asia/Hong_Kong").format(utc), "Nov 19, 2026, 00:17");

  // zh-CN localized calendar formatting
  assert.equal(formatPeriodLong("daily", "2026-11-18", undefined, "zh-CN"), "2026年11月18日");
  assert.equal(formatPeriodLong("monthly", "2026-11", undefined, "zh-CN"), "2026年11月");
  assert.equal(formatPeriodShort("monthly", "2025-12", "zh-CN"), "25年12月");
  assert.equal(formatPeriodShort("daily", "2026-11-18", "zh-CN"), "11月18日");
  assert.equal(formatPeriodRange("monthly", "2026-11", "2026-11-18", "zh-CN"), "2026年11月1日–18日");
  assert.equal(formatPeriodLong("total", "total", undefined, "zh-CN"), "全部时间");
  assert.equal(formatAgo(1000, 5000, "zh-CN"), "刚刚");
  assert.equal(formatAgo(1000, 25000, "zh-CN"), "24 秒前");
  assert.equal(agentLabel("", "zh-CN"), "未知 Agent");
  assert.ok(usageMessages !== null);
  assert.ok(requestRecordsTitle !== null);
});

test("describes the active usage scan and its elapsed time", () => {
  assert.equal(formatScanProgress({ stage: "recentUsage", elapsedSeconds: 12 }), "Reading recent usage · 12s");
  assert.equal(formatScanProgress({ stage: "totals", elapsedSeconds: 2 }), "Calculating usage totals…");
  assert.equal(formatScanProgress({ stage: "recentSessions", elapsedSeconds: 2 }), "Reading recent sessions…");
  assert.equal(formatScanProgress({ stage: "dailyHistory", elapsedSeconds: 19 }), "Reading daily history · 19s");
  assert.equal(formatScanProgress({ stage: "sessionHistory", elapsedSeconds: 71 }), "Reading session history · 1m 11s");
  assert.equal(formatScanProgress({ stage: "recentUsage", elapsedSeconds: 12 }, "zh-CN"), "正在读取近期用量 · 12秒");
});

test("names the all-time view and describes the current scan source", () => {
  assert.equal(formatPeriodLong("total", "total"), "All time");
  assert.equal(formatScanProgress({ stage: "recentSessions", elapsedSeconds: 12, window: { since: "2026-11-19" } }),
    "Reading recent sessions · ccusage from November 19, 2026 · 12s");
  assert.equal(formatScanProgress({ stage: "totals", elapsedSeconds: 13, codexSessions: ["1234abcd", "abcd1234"] }),
    "Reading Codex sessions · 1234abcd, abcd1234 · 13s");
  assert.equal(formatScanProgress({ stage: "totals", elapsedSeconds: 13, codexSessions: ["1234abcd", "abcd1234"] }, "zh-CN"),
    "正在读取 Codex 会话 · 1234abcd, abcd1234 · 13秒");
});
