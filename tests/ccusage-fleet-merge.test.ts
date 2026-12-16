import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import {
  createPeerStore,
  createSidebarScopeStore,
  fleetCoverage,
  fleetTargets,
  resolveFleetScope,
} from "../plugins/ccusage-stats/client/host-peers";
import { mergeUsageReports, mergeRequestPages, mergeSessionLists } from "../plugins/ccusage-stats/client/fleet-merge";
import { readRequestWindow, readSessionWindow } from "../plugins/ccusage-stats/client/fleet-pages";
import { formatFleetError } from "../plugins/ccusage-stats/client/messages";
import {
  EMPTY_USAGE, SESSION_PAGE_SIZE, isCostPartial, usageReportSchema,
  type UsageReport, type Usage, type SessionUsage,
} from "../plugins/ccusage-stats/shared/usage";
import { requestPage, type RequestPage, type RequestRow, type RequestFilters } from "../plugins/ccusage-stats/shared/requests";

const a = { hostId: "a", hostLabel: "Alpha" }, b = { hostId: "b", hostLabel: "Beta" };
const current = { id: "a", label: "Alpha" };
const today = "2026-12-16";
const usage = (tokens: number, cost: number | null = tokens): Usage =>
  ({ ...EMPTY_USAGE, totalTokens: tokens, inputTokens: tokens, cost });
const period = (period: string, usage: Usage, agent = "codex") =>
  ({ period, usage, agents: [{ agent, usage, models: [{ model: "m", usage }] }] });
const session = (id: string, tokens: number, lastActivity: string | null = today): SessionUsage =>
  ({ id, agent: "codex", lastActivity, usage: usage(tokens), models: [] });
function report(value: Usage): UsageReport {
  return {
    today, timezone: "UTC", generatedAt: 100, agents: ["codex"], knownModels: ["m"], sessionAgents: ["codex"],
    daily: [period(today, value)], weekly: [period("2026-12-14", value)], monthly: [period("2026-12", value)],
    total: period("all", value), activity: [{ day: today, sources: [{ agent: "codex", tokens: value.totalTokens }] }],
    refreshError: null, recentSessions: [session("same", value.totalTokens)],
  };
}

test("aligns ISO buckets, merges agent/model prices, orders sources and tags recent sessions", () => {
  const left = report(usage(10, 2));
  left.daily.unshift(period("2026-12-14", usage(50), "grok"));
  left.agents.push("grok");
  const right = report({ ...usage(30, null), unpricedModels: ["m"] });
  right.daily.unshift(period("2026-12-15", usage(5)));
  right.weekly.unshift(period("2026-12-07", usage(7)));
  right.monthly.unshift(period("2026-11", usage(9)));
  right.unpricedModels = ["m"];
  right.knownModels = ["x", "m"];
  right.sessionAgents = ["claude"];
  right.recentSessions[0].lastActivity = today + "T01:00:00Z";
  right.sessionRefreshError = "session scan";
  right.refreshError = "scan failed";
  const result = mergeUsageReports([{ ...a, report: left }, { ...b, report: right }], { view: "weekly", period: "2026-12-07" });
  const r = result.report!;
  usageReportSchema.parse(r);
  assert.deepEqual(r.daily.map(d => d.usage.totalTokens), [50, 5, 40]);
  assert.deepEqual(r.weekly.map(d => d.usage.totalTokens), [7, 40]);
  assert.deepEqual(r.monthly.map(d => d.usage.totalTokens), [9, 40]);
  for (const bucket of [r.daily.at(-1)!, r.weekly.at(-1)!, r.monthly.at(-1)!, r.total!]) {
    assert.equal(bucket.usage.totalTokens, 40);
    assert.equal(bucket.usage.cost, 2);
    assert.equal(isCostPartial(bucket.usage), true);
    assert.equal(bucket.usage.unpricedTokens, 30);
    assert.deepEqual(bucket.usage.unpricedModels, ["m"]);
    assert.equal(bucket.agents.length, 1);
    assert.deepEqual(bucket.agents[0].models, [{ model: "m", usage: bucket.usage }]);
  }
  assert.deepEqual(r.agents, ["grok", "codex"]);
  assert.deepEqual(r.knownModels, ["m", "x"]);
  assert.deepEqual(r.unpricedModels, ["m"]);
  assert.deepEqual(r.sessionAgents, ["claude", "codex"]);
  assert.deepEqual(r.recentSessions.map(s => s.hostId), ["b", "a"]);
  assert.deepEqual(r.activity, [{ day: today, sources: [{ agent: "codex", tokens: 40 }] }]);
  assert.equal(r.refreshError, "Beta: scan failed");
  assert.equal(r.sessionRefreshError, "Beta: session scan");
  assert.deepEqual(result.byHost.map(h => h.selected?.totalTokens), [undefined, 7]);
  assert.deepEqual(result.byHost.map(h => h.today?.totalTokens), [10, 30]);
  assert.equal(left.daily[1].usage.totalTokens, 10);
});

test("pending prices, incomplete history, calendar cutoff and mixed previews stay separate", () => {
  const left = report({ ...usage(20, null), costPending: true });
  left.activity = Array.from({ length: 370 }, (_, i) => ({
    day: new Date(Date.parse(today) - i * 86_400_000).toISOString().slice(0, 10), sources: [],
  }));
  const right = report({ ...usage(10, null), unpricedTokens: 10 });
  const combined = mergeUsageReports([
    { ...a, report: left }, { ...b, report: right },
    { hostId: "c", hostLabel: "Third", report: { status: "today", totalTokens: 42, today, refreshError: null } },
    { hostId: "d", hostLabel: "Fourth", report: { status: "loading" } },
    { hostId: "e", hostLabel: "Fifth", error: new Error("timeout") },
  ]);
  const r = combined.report!;
  usageReportSchema.parse(r);
  assert.equal(r.activity?.length, 366);
  assert.equal(r.activity?.at(-1)?.day, today);
  assert.equal(r.total?.usage.costPending, true);
  assert.equal(r.total?.usage.cost, null);
  assert.equal(r.total?.usage.unpricedTokens, 10);
  assert.equal(r.daily[0].usage.totalTokens, 30);
  assert.equal(combined.preview?.totalTokens, 72);
  assert.equal(combined.todayTokens, 72);
  assert.equal(r.refreshError, "Fifth: timeout");
  assert.ok(r.historyPending && r.sessionsPending && r.refreshing);
  assert.equal(mergeUsageReports([{ ...a, report: { status: "loading" } }]).report, undefined);
  assert.equal(mergeUsageReports([]).todayTokens, 0);
});

function client(serverId: string, wait = Promise.resolve()) {
  const self = { serverId, label: serverId.toUpperCase() };
  return {
    rpc: async () => serverId,
    paseo: { hosts: { async list() { await wait; return { self }; } } },
  } as unknown as Parameters<ReturnType<typeof createPeerStore>["register"]>[0];
}
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

test("peer generations reject stale discovery and cleanup, including after the new owner leaves", async () => {
  const store = createPeerStore();
  let changes = 0;
  const unsubscribe = store.subscribe(() => changes++);
  let release!: () => void;
  const slow = new Promise<void>(resolve => { release = resolve; });
  const stopSlow = store.register(client("a", slow));
  const cancelled = store.register(client("b", slow));
  cancelled();
  const old = store.register(client("a"));
  await flush();
  const snapshot = store.getSnapshot();
  const newer = store.register(client("a"));
  await flush();
  old(); old();
  assert.ok(store.getSnapshot().get("a")!.owner > snapshot.get("a")!.owner);
  assert.equal(changes, 2);
  newer(); newer();
  release();
  await flush();
  stopSlow();
  assert.equal(changes, 3);
  assert.equal(store.getSnapshot().size, 0);
  unsubscribe();
  const cleanup = store.register(client("a"));
  await flush();
  cleanup();
  assert.equal(changes, 3);
});

test("ready scopes exclude offline peers and unregistered hosts even with an old snapshot", async () => {
  const store = createPeerStore();
  const stop = store.register(client("b"));
  await flush();
  const configured = [
    { serverId: "a", label: "Alpha", status: "online" },
    { serverId: "b", label: "Beta", status: "offline" },
    { serverId: "c", label: "Third", status: "online" },
    ...(["connecting", "idle", "error"] as const).map(status => ({ serverId: status, label: status, status })),
  ] as const;
  const fleet = fleetCoverage(current, configured, store.getSnapshot());
  assert.deepEqual([fleet.readyCount, fleet.totalCount, fleet.offlineCount, fleet.unreadyCount], [1, 6, 4, 1]);
  assert.deepEqual(fleetTargets(fleet, "b"), []);
  const cached = new Map([["a", report(usage(8))], ["b", report(usage(999))]]);
  assert.equal(mergeUsageReports(fleetTargets(fleet, "all").map(h => ({
    hostId: h.serverId, hostLabel: h.label, report: cached.get(h.serverId),
  }))).todayTokens, 8);
  assert.equal(fleetCoverage(current, undefined, store.getSnapshot()).totalCount, 1);
  const online = [{ ...configured[1], status: "online" as const }];
  assert.equal(fleetTargets(fleetCoverage(current, online, store.getSnapshot()), "b").length, 1);
  stop();
  assert.equal(fleetCoverage(current, online, store.getSnapshot()).unreadyCount, 1);
});

function list(sessions: SessionUsage[], offset = 0) {
  return { sessions: sessions.slice(offset, offset + SESSION_PAGE_SIZE), offset, agents: ["codex"], total: sessions.length, complete: true };
}
test("session ranking uses tree tokens only when folded, preserves host identity and partial errors", () => {
  const parts = [
    { ...a, page: list([{ ...session("same", 1, null), treeUsage: usage(100) }]) },
    { ...b, page: list([session("same", 50, "2026-12-01"), session("new", 5)]) },
  ];
  const tree = mergeSessionLists(parts, { sort: "tokens", hierarchy: "tree" });
  assert.equal(tree.sessions[0].hostLabel, "Alpha");
  assert.equal(tree.total, 3);
  assert.equal(tree.complete, true);
  assert.equal(mergeSessionLists(parts, { sort: "tokens", hierarchy: "all" }).sessions[0].hostId, "b");
  assert.deepEqual(mergeSessionLists(parts).sessions.map(s => s.id), ["new", "same", "same"]);
  const failed = mergeSessionLists([parts[0], { ...b, error: new Error("lost") }]);
  assert.equal(failed.partialError, "Beta: lost");
  assert.equal(failed.sessions.length, 1);
  assert.equal(failed.complete, false);
});

test("global second session page uses prefixes, not local second pages", async () => {
  const rows = Array.from({ length: 30 }, (_, i) => session(String(i), 100 - i));
  const offsets: number[] = [];
  const filters = { offset: 12, sort: "tokens" as const, search: "test" };
  const read = async ({ offset = 0, search }: { offset?: number; search?: string }) => {
    offsets.push(offset);
    assert.equal(search, "test");
    return list(rows, offset);
  };
  const first = await readSessionWindow(read, filters, true);
  const result = mergeSessionLists([{ ...a, page: first }, { ...b, page: list([session("big", 120)]) }], filters);
  assert.equal(result.total, 31);
  assert.deepEqual(result.sessions.map(s => s.id), rows.slice(11, 23).map(s => s.id));
  assert.equal((await readSessionWindow(read, filters, false)).offset, 12);
  assert.deepEqual(offsets, [0, 12, 12]);
});

function row(id: string, at: number, cacheHit: number | null, speed: number | null, ttftMs: number | null): RequestRow {
  return {
    id, at, cacheHit, speed, ttftMs, provider: "codex", session: "s", model: "m", effort: null, tier: null,
    modelBasis: "response", account: "acct", accountLabel: "Primary", kind: "request", status: "success",
    input: 10, cached: 5, cacheWrite: 5, output: 10, decodeMs: null, durationMs: null, timing: "provider",
    recordedCost: null, error: null, agentId: null, title: null, cost: null, costKind: "unknown", speedBasis: null, anomaly: null,
  };
}
function page(rows: RequestRow[], offset = 0, pageSize = 2): RequestPage {
  function mean(values: (number | null)[]) {
    const known = values.filter(v => v !== null);
    return known.length ? known.reduce((n, v) => n + v, 0) / known.length : null;
  }
  const requests = rows.length;
  const metrics = {
    requests, totalTokens: requests * 30, cost: requests ? null : 0, unpricedRequests: requests,
    avgSpeed: mean(rows.map(r => r.speed)), avgTtftMs: mean(rows.map(r => r.ttftMs)),
  };
  return {
    rows: rows.slice(offset, offset + pageSize), total: requests, offset, pageSize,
    summary: {
      totals: { ...metrics, inputTokens: 10 * requests, cachedTokens: 5 * requests, cacheWriteTokens: 5 * requests,
        outputTokens: 10 * requests, cacheHitRate: requests ? 0.25 : null },
      byAccount: [{ id: "acct", label: "Primary", ...metrics }],
    },
    accounts: [{ id: "acct", label: "Primary" }], providers: ["codex"], models: ["m"],
    sessions: [{ provider: "codex", id: "s", label: "Shared" }],
    indexing: false, scanned: 1, sources: 2, skipped: 1, updatedAt: 100,
  };
}
const filters: RequestFilters = { offset: 2, range: "7d", result: "all", order: "newest", account: "acct", refresh: true };

test("request order follows server time, cache ascending with nulls last, and stable ties", () => {
  const parts = [
    { ...a, page: page([row("x", 5, 50, null, null), row("z", 1, null, null, null)]) },
    { ...b, page: page([row("x", 2, 5, null, null), row("k", 4, 50, null, null)]) },
  ];
  const ids = (order: RequestFilters["order"], offset = 0) =>
    mergeRequestPages(parts, { order, offset }).rows.map(r => r.hostId + r.id);
  assert.deepEqual(ids("newest"), ["ax", "bk"]);
  assert.deepEqual(ids("oldest"), ["az", "bx"]);
  assert.deepEqual(ids("cache"), ["bx", "ax"]);
  assert.deepEqual(ids("cache", 2), ["bk", "az"]);
  const partial = mergeRequestPages([parts[0], { ...b, error: "gone" }]);
  assert.equal(partial.partialError, "Beta: gone");
  assert.equal(partial.total, 2);
  assert.equal(partial.summary.totals.cost, null);
});

test("timed requests never fetch beyond the visible prefix, including legacy hosts", async () => {
  for (const legacy of [true, false]) {
    for (const offset of [0, 80]) {
      const calls: number[] = [];
      const result = await readRequestWindow(async input => {
        calls.push(input.offset);
        assert.ok(input.offset <= offset, "unexpected timing-only RPC");
        const data = page(Array.from({ length: 40 }, (_, i) => row(String(input.offset + i), i + 1, 50, 25, 10)), 0, 40);
        data.offset = input.offset;
        data.total = 10_000;
        for (const summary of [data.summary.totals, ...data.summary.byAccount]) {
          summary.requests = data.total;
          if (!legacy) Object.assign(summary, { speedSamples: 500, ttftSamples: 3000 });
        }
        return requestPage.parse(data);
      }, { ...filters, range: "90d", offset }, true);
      assert.deepEqual(calls, offset === 0 ? [0] : [0, 40, 80]);
      assert.equal(result.rows.length, offset + 40);
    }
  }
});

test("legacy timing weights use local counts only for a complete response", () => {
  const rows = [row("1", 8, 50, 10, null), row("2", 7, null, null, 0), row("3", 6, 50, null, 100)];
  const other = page([row("4", 9, null, 50, 200)]);
  for (const size of [2, 3]) {
    const left = requestPage.parse(page(rows, 0, size));
    const { summary } = mergeRequestPages([{ ...a, page: left }, { ...b, page: other }]);
    for (const metrics of [summary.totals, summary.byAccount[0]]) {
      assert.equal(metrics.avgSpeed, size === 3 ? 30 : 20);
      assert.equal(metrics.avgTtftMs, size === 3 ? 100 : 87.5);
      assert.equal(metrics.speedSamples, size === 3 ? 2 : undefined);
      assert.equal(metrics.ttftSamples, size === 3 ? 3 : undefined);
    }
  }
});

test("request windows weight timing by server counts and retain raw account filters", async () => {
  const rows = [row("1", 8, 50, 10, null), row("2", 7, null, null, 50), row("3", 6, 50, null, 100),
    row("4", 5, 60, null, 100), row("5", 4, 60, 20, null)];
  const calls: RequestFilters[] = [];
  const left = await readRequestWindow(async input => {
    calls.push(input);
    const data = page(rows, input.offset);
    for (const metrics of [data.summary.totals, ...data.summary.byAccount]) {
      metrics.speedSamples = 2;
      metrics.ttftSamples = 3;
    }
    return requestPage.parse(data);
  }, filters, true);
  assert.deepEqual(calls.map(c => [c.offset, c.refresh, c.account]), [[0, true, "acct"], [2, false, "acct"]]);
  assert.equal(left.rows.length, 4);
  const right = page([row("1", 10, 50, 60, 150)]);
  Object.assign(right.summary.totals, { cachedTokens: 15, inputTokens: 0, cost: 3, unpricedRequests: 0, cacheHitRate: 0.75 });
  Object.assign(right.summary.byAccount[0], { cost: 3, unpricedRequests: 0 });
  Object.assign(right, { indexing: true, updatedAt: 200, models: ["m", "x"], providers: ["grok"] });
  const result = mergeRequestPages([{ ...a, page: left }, { ...b, page: right }], filters);
  requestPage.parse(result);
  assert.deepEqual(result.rows.map(r => r.at), [7, 6]);
  assert.deepEqual(result.summary.totals, {
    requests: 6, inputTokens: 50, cachedTokens: 40, cacheWriteTokens: 30, outputTokens: 60, totalTokens: 180,
    cost: 3, unpricedRequests: 5, avgSpeed: 30, avgTtftMs: 100, speedSamples: 3, ttftSamples: 4, cacheHitRate: 1 / 3,
  });
  assert.deepEqual(result.summary.byAccount, [{ id: "acct", label: "Primary", requests: 6, totalTokens: 180,
    cost: 3, unpricedRequests: 5, avgSpeed: 30, avgTtftMs: 100, speedSamples: 3, ttftSamples: 4 }]);
  assert.deepEqual(result.accounts, right.accounts);
  assert.deepEqual(result.sessions, right.sessions);
  assert.deepEqual(result.models, ["m", "x"]);
  assert.deepEqual(result.providers, ["codex", "grok"]);
  assert.deepEqual([result.indexing, result.scanned, result.sources, result.skipped, result.updatedAt], [true, 2, 4, 2, 200]);
  const single = await readRequestWindow(async input => page(rows, input.offset), filters, false);
  assert.deepEqual(mergeRequestPages([{ ...a, page: single }], filters).rows.map(r => r.at), [6, 5]);
});

test("fleet hooks isolate owner caches, route only ready RPCs and invalidate the requested scope", async () => {
  const pluginRequire = createRequire(new URL("../plugins/ccusage-stats/package.json", import.meta.url));
  const bundle = await build({
    stdin: { contents: 'export * from "./fleet-data"; export * from "./host-peers";',
      resolveDir: fileURLToPath(new URL("../plugins/ccusage-stats/client", import.meta.url)) },
    platform: "node", format: "cjs", bundle: true, packages: "external", write: false,
  });
  const calls: string[] = [], invalidated: string[] = [];
  const local = async (contract: { name: string }) => {
    calls.push("local " + contract.name);
    return report(usage(3));
  };
  const configured = [{ serverId: "b", label: "Beta", status: "online" }];
  type Query = { queryKey: unknown[]; queryFn(): Promise<unknown> };
  let pending: Query[] = [];
  const cache = new Map<string, unknown>();
  function load(legacy = false) {
    const module = { exports: {} };
    runInNewContext(bundle.outputFiles[0].text, {
      module, exports: module.exports, clearTimeout, setTimeout, Error,
      require(id: string) {
        if (id === "react") return { useSyncExternalStore: (_: unknown, get: () => unknown) => get(), useCallback: (fn: unknown) => fn };
        if (id === "@getpaseo/plugin/client") return {
          useHosts: legacy ? undefined : () => configured, useRpc: (contract: { name: string }) => () => local(contract),
        };
        if (id === "@tanstack/react-query") return {
          useMutation: ({ mutationFn }: { mutationFn: unknown }) => ({ mutateAsync: mutationFn }),
          useQueries: ({ queries }: { queries: Query[] }) => {
            pending = queries;
            return queries.map(q => ({ data: cache.get(JSON.stringify(q.queryKey)) }));
          },
          useQueryClient: () => ({
            getQueryData: (key: unknown) => cache.get(JSON.stringify(key)),
            invalidateQueries: ({ queryKey }: { queryKey: string[] }) => invalidated.push(queryKey.join("/")),
          }),
        };
        return pluginRequire(id);
      },
    });
    return module.exports as typeof import("../plugins/ccusage-stats/client/fleet-data") &
      typeof import("../plugins/ccusage-stats/client/host-peers");
  }
  const api = load();
  const { usageReportRpc } = await import("../plugins/ccusage-stats/shared/usage");
  const remote = client("b");
  Object.assign(remote, { rpc: async (contract: { name: string }) => {
    calls.push("remote " + contract.name);
    return report(usage(7));
  } });
  const stop = api.registerHostPeer(remote);
  await flush();
  assert.equal(api.useFleetHosts(current).readyCount, 2);
  const read = api.usePeerRpc(current, "b", usageReportRpc);
  await read({});
  await api.usePeerRpc(current, "a", usageReportRpc)({});
  assert.deepEqual(calls, ["remote usage.report", "local usage.report"]);
  api.useFleetUsageReport(current);
  await Promise.all(pending.map(async q => cache.set(JSON.stringify(q.queryKey), await q.queryFn())));
  assert.equal(api.useFleetUsageReport(current).todayTokens, 10);
  const actions = api.useFleetActions(current);
  await actions.updateFleetPrices("b");
  assert.equal(calls.at(-1), "remote usage.prices.update");
  assert.ok(invalidated.includes("usage-report/b") && invalidated.every(key => key.endsWith("/b")));
  await actions.refreshFleetUsage();
  assert.deepEqual(calls.slice(-2).sort(), ["local usage.report", "remote usage.report"]);
  assert.ok(invalidated.includes("usage-session-list/a"));
  configured[0].status = "offline";
  assert.equal(api.useFleetUsageReport(current).todayTokens, 3);
  await assert.rejects(api.usePeerRpc(current, "b", usageReportRpc)({}), /unavailable/);
  configured[0].status = "online";
  stop();
  const reconnect = api.registerHostPeer(remote);
  await flush();
  await assert.rejects(read({}), /reconnected/);
  assert.equal(api.useFleetUsageReport(current).todayTokens, 3);
  reconnect();
  const legacy = load(true);
  const cleanup = legacy.registerHostPeer(remote);
  await flush();
  assert.equal(legacy.useFleetHosts(current).totalCount, 1);
  await assert.rejects(legacy.usePeerRpc(current, "b", usageReportRpc)({}), /unavailable/);
  cleanup();
});

test("cross-timezone local todayPeriod combines each host's own today while selected period never falls back to today", () => {
  const shanghai: UsageReport = {
    ...report(usage(10_000, 0.1)),
    today: "2026-12-16",
    timezone: "Asia/Shanghai",
    agents: ["codex"],
    daily: [period("2026-12-16", usage(10_000, 0.1), "codex")],
  };
  const losAngeles: UsageReport = {
    ...report(usage(30_000, 0.3)),
    today: "2026-12-15",
    timezone: "America/Los_Angeles",
    agents: ["antigravity"],
    daily: [period("2026-12-15", usage(30_000, 0.3), "antigravity")],
  };

  const merged = mergeUsageReports(
    [
      { hostId: "sh", hostLabel: "Shanghai", report: shanghai },
      { hostId: "la", hostLabel: "Los Angeles", report: losAngeles },
    ],
    { view: "daily", period: "2026-12-16" },
  );

  assert.equal(merged.todayTokens, 40_000);
  assert.ok(merged.todayPeriod);
  assert.equal(merged.todayPeriod.period, "2026-12-16");
  assert.equal(merged.todayPeriod.usage.totalTokens, 40_000);
  assert.equal(Math.round((merged.todayPeriod.usage.cost ?? 0) * 100), 40);
  assert.deepEqual(
    merged.todayPeriod.agents.map(entry => [entry.agent, entry.usage.totalTokens]),
    [["antigravity", 30_000], ["codex", 10_000]],
  );

  // Selected period 2026-12-16 only exists on Shanghai; LA must NOT leak its 2026-12-15 today into selected.
  assert.equal(merged.byHost[0]!.selected?.totalTokens, 10_000);
  assert.equal(merged.byHost[0]!.selectedAvailable, true);
  assert.equal(merged.byHost[1]!.selected, undefined);
  assert.equal(merged.byHost[1]!.selectedAvailable, true);
  assert.equal(merged.byHost[1]!.today?.totalTokens, 30_000);
});

test("mergeUsageReports filters byHost selected usage by the active agent filter", () => {
  const hostA: UsageReport = {
    ...report(usage(10_000, 0.1)),
    agents: ["codex"],
    daily: [period(today, usage(10_000, 0.1), "codex")],
  };
  const hostB: UsageReport = {
    ...report(usage(30_000, 0.3)),
    agents: ["antigravity"],
    daily: [period(today, usage(30_000, 0.3), "antigravity")],
  };

  const filtered = mergeUsageReports(
    [{ ...a, report: hostA }, { ...b, report: hostB }],
    { view: "daily", period: today, agent: "codex" },
  );
  assert.equal(filtered.byHost[0]!.selected?.totalTokens, 10_000);
  assert.equal(filtered.byHost[0]!.selected?.cost, 0.1);
  assert.equal(filtered.byHost[1]!.selected?.totalTokens, 0);
  assert.equal(filtered.byHost[1]!.selected?.cost, 0);
});

test("sidebarScopeStore shares scope across subscribers and resolveFleetScope falls back when host is removed", () => {
  const store = createSidebarScopeStore();
  const seen: string[] = [];
  const unsub = store.subscribe(() => seen.push(store.getSnapshot()));
  assert.equal(store.getSnapshot(), "all");
  store.setScope("b");
  store.setScope("b");
  assert.deepEqual(seen, ["b"]);
  assert.equal(resolveFleetScope(store.getSnapshot(), [{ serverId: "a" }, { serverId: "b" }]), "b");
  assert.equal(resolveFleetScope(store.getSnapshot(), [{ serverId: "a" }]), "all");
  unsub();
});

test("formatFleetError localizes peer transport errors and real @getpaseo/client DaemonConnectionError / DaemonRpcError families in en and zh-CN", () => {
  const pluginRequire = createRequire(new URL("../plugins/ccusage-stats/package.json", import.meta.url));
  const { DaemonConnectionError, DaemonRpcError } = pluginRequire("@getpaseo/client/internal/daemon-client-core");

  const lostErr = new DaemonConnectionError("Transport not connected", "DAEMON_CONNECTION_LOST");
  const lostCustomReason = new DaemonConnectionError("Relay upstream socket dropped", "DAEMON_CONNECTION_LOST");
  const timeoutErr = new DaemonConnectionError(
    "No response to plugin.rpc.invoke.request after 30000ms",
    "DAEMON_REQUEST_TIMEOUT",
  );
  const pluginNotRunningErr = new DaemonRpcError({
    requestId: "req-1",
    error: "Plugin ccusage-stats is not running",
    requestType: "plugin.rpc.invoke.request",
    code: "plugin_not_running",
  });

  // Verify mergeUsageReports + mergeRequestPages + mergeSessionLists preserve SDK codes/names for downstream formatFleetError
  const mergedReport = mergeUsageReports([
    { ...a, report: report(usage(10_000, 0.1)) },
    { ...b, error: lostCustomReason },
  ]);
  assert.equal(
    formatFleetError(mergedReport.refreshError, "zh-CN"),
    "Beta：主机连接已断开，请稍后重试",
  );
  const mergedReqs = mergeRequestPages([{ ...b, error: timeoutErr }]);
  assert.equal(
    formatFleetError(mergedReqs.partialError, "zh-CN"),
    "Beta：主机连接响应超时，请重试",
  );
  const mergedSess = mergeSessionLists([{ ...b, error: pluginNotRunningErr }]);
  assert.equal(
    formatFleetError(mergedSess.partialError, "zh-CN"),
    "Beta：该主机上的 Token 用量插件尚未就绪",
  );

  const samples: unknown[] = [
    lostErr,
    lostCustomReason,
    timeoutErr,
    pluginNotRunningErr,
    "Beta: Host reconnected",
    "Alpha: Host unavailable\nBeta: Host reconnected",
    "No ready hosts",
    "Beta: Transport not connected",
    "Beta: Transport not connected (status: connecting)",
    "Beta: Connection lost before message could be sent",
    "Beta: WebSocket not open (readyState=3)",
    "Beta: WebSocket closed while draining",
    "Beta: Timed out waiting for connection to send message",
    "Beta: Timeout waiting for message (30000ms)",
    "Beta: No response to plugin.rpc.invoke.request after 30000ms",
    "Beta: Plugin ccusage-stats not found requestType=plugin.rpc.invoke.request code=plugin_not_found",
    "Beta: Request failed: Host unavailable requestType=plugin.rpc.invoke.request code=handler_error",
    "Gamma: Usage report revision mismatch",
    "Delta: Session read cancelled",
    "Epsilon: Request read cancelled",
  ];
  for (const sample of samples) {
    const zh = formatFleetError(sample, "zh-CN");
    assert.ok(zh.length > 0);
    assert.doesNotMatch(
      zh,
      /Host reconnected|Host unavailable|No ready hosts|Transport not connected|Connection lost|WebSocket|Timed out|Timeout waiting|No response to|not running|not found|revision mismatch|read cancelled|Request failed|requestType=|code=|errorName=/i,
      `Chinese error leaked raw English phrase: ${zh}`,
    );
  }
  assert.equal(formatFleetError("Beta: Transport not connected (status: connecting)", "zh-CN"), "Beta：主机连接已断开，请稍后重试");
  assert.equal(formatFleetError("Beta: No response to plugin.rpc.invoke.request after 30000ms", "zh-CN"), "Beta：主机连接响应超时，请重试");
  assert.equal(formatFleetError("Beta: Host reconnected", "zh-CN"), "Beta：主机连接已重置，请重试");
  assert.equal(formatFleetError("Beta: Host unavailable", "zh-CN"), "Beta：主机暂不可用");
  assert.equal(formatFleetError(new Error("No ready hosts"), "zh-CN"), "当前没有就绪主机");
  assert.equal(formatFleetError("Beta: Transport not connected", "en-US"), "Beta: Host disconnected, please retry");
  assert.equal(formatFleetError("Beta: Timed out waiting for connection to send message", "en-US"), "Beta: Host request timed out, please retry");
  assert.equal(formatFleetError("Beta: Host reconnected", "en-US"), "Beta: Host connection reset, please retry");
  assert.equal(formatFleetError("NAS Host: SSH tunnel timeout", "en-US"), "NAS Host: SSH tunnel timeout");
});
