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
  assert.equal(formatFleetError(r.refreshError), "Beta: scan failed");
  assert.equal(formatFleetError(r.sessionRefreshError), "Beta: session scan");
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
  assert.equal(formatFleetError(r.refreshError), "Fifth: Host request timed out, please retry");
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
  assert.equal(formatFleetError(failed.partialError), "Beta: lost");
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
  assert.equal(formatFleetError(partial.partialError), "Beta: gone");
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
  const failures = new Map<unknown, Error>();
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
            return queries.map(q => {
              const error = failures.get(q.queryKey[1]);
              return { data: error ? undefined : cache.get(JSON.stringify(q.queryKey)), isError: !!error, error };
            });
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
  let remoteFailure: Error | undefined;
  const remote = client("b");
  Object.assign(remote, { rpc: async (contract: { name: string }) => {
    calls.push("remote " + contract.name);
    if (remoteFailure) throw remoteFailure;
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
  const { DaemonConnectionError } = pluginRequire("@getpaseo/client/internal/daemon-client-core");
  configured[0].label = "Dev: Box";
  const scopedActions = api.useFleetActions(current);
  const closed = new Error("Daemon client closed");
  const gateway = new DaemonConnectionError("Unexpected server response: 502", "DAEMON_CONNECTION_LOST");
  failures.set("a", gateway);
  failures.set("b", closed);
  for (const query of [
    (scope: string) => api.useFleetUsageReport(current, scope),
    (scope: string) => api.useFleetSessionList(current, scope, {}),
    (scope: string) => api.useFleetRequests(current, scope, filters),
  ]) {
    assert.equal(query("a").error, gateway);
    assert.equal(query("b").error, closed);
    assert.equal(formatFleetError(query("all").error, "zh-CN"),
      "Dev: Box：主机连接已断开，请稍后重试；Alpha：主机连接已断开，请稍后重试");
  }
  failures.clear();
  for (const error of [closed, gateway]) {
    remoteFailure = error;
    for (const act of [scopedActions.refreshFleetUsage, scopedActions.updateFleetPrices]) {
      for (const scope of ["b", "all"]) {
        const { errors, results } = await act(scope);
        assert.equal(results.length, scope === "b" ? 1 : 2);
        assert.equal(errors.length, 1);
        const expectZh = scope === "all"
          ? "Dev: Box：主机连接已断开，请稍后重试"
          : "主机连接已断开，请稍后重试";
        const expectEn = scope === "all"
          ? "Dev: Box: Host disconnected, please retry"
          : "Host disconnected, please retry";
        assert.equal(formatFleetError(errors.join("\n"), "zh-CN"), expectZh);
        assert.equal(formatFleetError(errors.join("\n"), "en-US"), expectEn);
      }
    }
  }
  remoteFailure = undefined;
  configured[0].status = "offline";
  assert.equal(api.useFleetUsageReport(current).todayTokens, 3);
  // Multi-host "all" scope with only 1 ready host still preserves failing host attribution,
  // while explicitly selecting that single host omits the redundant host prefix.
  failures.set("a", gateway);
  for (const query of [
    (scope: string) => api.useFleetUsageReport(current, scope),
    (scope: string) => api.useFleetSessionList(current, scope, {}),
    (scope: string) => api.useFleetRequests(current, scope, filters),
  ]) {
    assert.equal(formatFleetError(query("all").error, "zh-CN"), "Alpha：主机连接已断开，请稍后重试");
    assert.equal(formatFleetError(query("all").error, "en-US"), "Alpha: Host disconnected, please retry");
    assert.equal(query("a").error, gateway);
    assert.equal(formatFleetError(query("a").error, "zh-CN"), "主机连接已断开，请稍后重试");
  }
  failures.clear();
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
  // Single-host environment ("all" with totalCount === 1) never prefixes errors with host labels.
  failures.set("a", gateway);
  assert.equal(legacy.useFleetUsageReport(current, "all").error, gateway);
  assert.equal(formatFleetError(legacy.useFleetUsageReport(current, "all").refreshError, "zh-CN"), "主机连接已断开，请稍后重试");
  failures.clear();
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

test("sidebarScopeStore shares scope across subscribers, tracks monotonic epoch, and resolveFleetScope falls back when host is removed", () => {
  const store = createSidebarScopeStore();
  const seen: Array<[string, number]> = [];
  const unsub = store.subscribe(() => seen.push([store.getSnapshot(), store.getEpoch()]));
  assert.equal(store.getSnapshot(), "all");
  assert.equal(store.getEpoch(), 0);
  store.setScope("b");
  store.setScope("b");
  assert.equal(store.getSnapshot(), "b");
  assert.equal(store.getEpoch(), 1);
  assert.deepEqual(seen, [["b", 1]]);
  // Synchronous roundtrip increments epoch even when start/end scope strings match.
  store.setScope("a");
  store.setScope("b");
  assert.equal(store.getSnapshot(), "b");
  assert.equal(store.getEpoch(), 3);
  assert.deepEqual(seen, [["b", 1], ["a", 2], ["b", 3]]);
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

  const atHost = (hostLabel: string, error: unknown) =>
    mergeRequestPages([{ ...b, hostLabel, error }]).partialError;
  const samples: unknown[] = [
    lostErr,
    lostCustomReason,
    timeoutErr,
    pluginNotRunningErr,
    atHost("Beta", "Host reconnected"),
    [atHost("Alpha", "Host unavailable"), atHost("Beta", "Host reconnected")].join("\n"),
    "No ready hosts",
    atHost("Beta", "Transport not connected"),
    atHost("Beta", "Transport not connected (status: connecting)"),
    atHost("Beta", "Connection lost before message could be sent"),
    atHost("Beta", "WebSocket not open (readyState=3)"),
    atHost("Beta", "WebSocket closed while draining"),
    atHost("Beta", "Timed out waiting for connection to send message"),
    atHost("Beta", "Timeout waiting for message (30000ms)"),
    atHost("Beta", "No response to plugin.rpc.invoke.request after 30000ms"),
    atHost("Beta", "Plugin ccusage-stats not found requestType=plugin.rpc.invoke.request code=plugin_not_found"),
    atHost("Beta", "Request failed: Host unavailable requestType=plugin.rpc.invoke.request code=handler_error"),
    atHost("Gamma", "Usage report revision mismatch"),
    atHost("Delta", "Session read cancelled"),
    atHost("Epsilon", "Request read cancelled"),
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
  assert.equal(formatFleetError(atHost("Beta", "Transport not connected (status: connecting)"), "zh-CN"), "Beta：主机连接已断开，请稍后重试");
  assert.equal(formatFleetError(atHost("Beta", "No response to plugin.rpc.invoke.request after 30000ms"), "zh-CN"), "Beta：主机连接响应超时，请重试");
  assert.equal(formatFleetError(atHost("Beta", "Host reconnected"), "zh-CN"), "Beta：主机连接已重置，请重试");
  assert.equal(formatFleetError(atHost("Beta", "Host unavailable"), "zh-CN"), "Beta：主机暂不可用");
  assert.equal(formatFleetError(new Error("No ready hosts"), "zh-CN"), "当前没有就绪主机");
  assert.equal(formatFleetError(atHost("Beta", "Transport not connected"), "en-US"), "Beta: Host disconnected, please retry");
  assert.equal(formatFleetError(atHost("Beta", "Timed out waiting for connection to send message"), "en-US"), "Beta: Host request timed out, please retry");
  assert.equal(formatFleetError(atHost("Beta", "Host reconnected"), "en-US"), "Beta: Host connection reset, please retry");
  assert.equal(formatFleetError("NAS Host: SSH tunnel timeout", "en-US"), "NAS Host: SSH tunnel timeout");
});

test("only explicit fleet attribution adds a label, even with colons in the host and the failure", () => {
  const pluginRequire = createRequire(new URL("../plugins/ccusage-stats/package.json", import.meta.url));
  const { DaemonConnectionError } = pluginRequire("@getpaseo/client/internal/daemon-client-core");
  const gateway = new DaemonConnectionError("Unexpected server response: 502", "DAEMON_CONNECTION_LOST");
  const closed = new Error("Daemon client closed");
  const failures = [
    { ...a, hostLabel: "10.0.0.2:6767", error: gateway },
    { ...b, hostLabel: "Dev: Box", error: closed },
  ];
  for (const [locale, message, separator, between] of [
    ["zh-CN", "主机连接已断开，请稍后重试", "：", "；"],
    ["en-US", "Host disconnected, please retry", ": ", "\n"],
  ]) {
    for (const raw of [gateway, gateway.message, closed, closed.message, String(gateway)]) {
      assert.equal(formatFleetError(raw, locale), message);
    }
    for (const merged of [
      mergeUsageReports(failures).refreshError,
      mergeSessionLists(failures).partialError,
      mergeRequestPages(failures).partialError,
    ]) {
      assert.equal(formatFleetError(merged, locale), failures.map(f => f.hostLabel + separator + message).join(between));
    }
  }
  assert.equal(formatFleetError("scan: file: missing", "zh-CN"), "scan: file: missing");
  const multiline = mergeSessionLists([{ ...a, hostLabel: 'Dev: "Box"', error: "scan: file\nmissing" }]);
  assert.equal(formatFleetError(multiline.partialError, "zh-CN"), 'Dev: "Box"：scan: file missing');
});

test("fleet errors localize SDK lifecycle, transport, timeout and RPC wrappers in both languages", () => {
  const groups: [string, string, unknown[]][] = [
    ["主机连接已断开，请稍后重试", "Host disconnected, please retry", [
      "Daemon client is closed", "Daemon client is disposed", "Client closed", "Paseo API is disposed",
      "Session closed", "Daemon session is closed", "ACP session is closed", "ACP provider connection closed",
      "ACP transport is closed", "Transport closed (code 1006)", "Transport error", "Transport send failed",
      "Transport disconnected before connect", "Transport unavailable before hello", "Transport not connected (status: connecting)",
      "Failed to send hello message", "Connection changed during file upload", "Connection lost before message could be sent",
      "Connection reset by peer", "Connection interrupted", "Socket hang up", "read ECONNRESET", "connect ECONNREFUSED",
      "WebSocket not open (readyState=3)", "WebSocket closed while draining", "WebSocket is not available in this runtime",
      "WebSocket was closed before the connection was established", "Unexpected server response: 403",
      "Connection refused (connection_refused)", "Transport closed", "ECONNREFUSED localhost",
      "Subscription released", "Subscription request failed", "Subscription release failed",
      "Plugin catalog requires a connected host", "Heartbeat superseded by foreground check",
      "ACP transport closed unexpectedly", "ACP process exited during session open",
      "Host transport is unavailable", "Host transport failed", "Host handshake failed", "Host route failed",
      "Encrypted channel not ready", "Failed to connect", "Stale connection attempt", "Reconnecting",
      "Request failed: Daemon client closed requestType=plugin.rpc.invoke.request code=handler_error",
      "DaemonRpcError: Request failed: Transport not connected code=handler_error",
      { message: "reset", code: "ECONNRESET" }, { message: "lost", code: "session_closed" },
    ]],
    ["主机连接响应超时，请重试", "Host request timed out, please retry", [
      "Timeout waiting for message (30000ms)", "Timed out waiting for connection to send message",
      "No response to plugin.rpc.invoke.request after 30000ms", "Ping timed out (5000ms)",
      "Connection timed out", "Liveness check timed out (1000ms)", "Latency measurement timed out (1000ms)",
      "ACP provider beta did not initialize", "ACP session s1 did not close", "Opening handshake has timed out", "WebSocket handshake timeout", "connect ETIMEDOUT", "RPC timeout",
      { message: "expired", name: "PingTimeoutError" }, { message: "expired", code: "DAEMON_REQUEST_TIMEOUT" },
    ]],
    ["该主机上的 Token 用量插件尚未就绪", "Token Usage plugin is not ready on this host", [
      "Plugin ccusage-stats is not running", "Plugin ccusage-stats is not ready", "Unknown plugin ccusage-stats",
      "Unknown RPC method: usage.report", "No handler for usage.report", "RPC method usage.report not found",
      "Method usage.report is not running", "Update the host to use plugin subscriptions and binary plugin RPC",
      { message: "missing", code: "plugin_not_ready" }, { message: "missing", code: "method_not_found" },
    ]],
    ["主机暂不可用", "Host is unavailable", ["Host beta is offline", "The managing daemon is offline", "code=host_offline"]],
    ["主机身份验证失败，请检查连接设置", "Host authentication failed. Check the connection settings.", [
      "Incorrect password", "Password required", "code=authentication_failed",
    ]],
    ["无法建立安全连接，请检查主机设置", "Could not establish a secure connection. Check the host settings.", [
      "Endpoint security handshake failed: protected mode unavailable", "E2EE handshake failed", "Relay credentials require E2EE",
    ]],
    ["主机返回的数据无效，请检查版本兼容性", "Invalid host response. Check version compatibility.", [
      "Response validation failed for plugin.rpc.invoke.response", "Invalid frame transport", "Invalid host routing frame",
      "Invalid Upgrade header", "Invalid Sec-WebSocket-Accept header", "Invalid Sec-WebSocket-Extensions header",
      "Server sent an invalid subprotocol", "Server sent no subprotocol", "Maximum redirects exceeded",
      "Server indicated an extension that was not requested", "Update the destination daemon",
      "Incompatible protocol version", { message: "bad", code: "invalid_response" },
    ]],
    ["已达到主机传输上限，请减小请求大小后重试", "Host transfer limit reached. Try a smaller request.", [
      "Message is too large to send (42 MiB)", "Host socket buffer limit reached", "Connected host buffer limit reached",
    ]],
    ["请求已取消", "Request cancelled", ["The operation was aborted", { name: "AbortError", message: "aborted" }]],
    ["主机未能完成请求，请稍后重试", "The host could not complete the request. Please retry.", [
      "Request failed", "Request failed: code=handler_error requestType=plugin.rpc.invoke.request",
      "DaemonRpcError: DAEMON_UNKNOWN code=handler_error", "errorName=DaemonRpcError",
    ]],
  ];
  for (const [zh, en, samples] of groups) {
    for (const error of samples) {
      const merged = mergeRequestPages([{ ...b, error }]);
      for (const [locale, expected, sep] of [["zh-CN", zh, "："], ["en-US", en, ": "]]) {
        assert.equal(formatFleetError(error, locale), expected, JSON.stringify(error));
        assert.equal(formatFleetError(merged.partialError, locale), "Beta" + sep + expected, JSON.stringify(error));
      }
    }
  }
});

test("merge helpers omit host prefixes when attributeHosts is false while keeping default attribution", () => {
  const errReport: UsageReport = {
    ...report(usage(10, 1)),
    refreshError: "Daemon client closed",
    sessionRefreshError: "Daemon client closed",
  };
  const unattributedReport = mergeUsageReports([{ ...b, report: errReport }], { view: "daily" }, { attributeHosts: false });
  assert.equal(formatFleetError(unattributedReport.refreshError, "zh-CN"), "主机连接已断开，请稍后重试");
  assert.equal(formatFleetError(unattributedReport.sessionRefreshError, "zh-CN"), "主机连接已断开，请稍后重试");
  assert.equal(formatFleetError(unattributedReport.report?.refreshError, "en-US"), "Host disconnected, please retry");
  assert.equal(formatFleetError(unattributedReport.report?.sessionRefreshError, "en-US"), "Host disconnected, please retry");

  const unattributedSessions = mergeSessionLists([{ ...b, error: new Error("Daemon client closed") }], {}, { attributeHosts: false });
  assert.equal(formatFleetError(unattributedSessions.partialError, "zh-CN"), "主机连接已断开，请稍后重试");

  const unattributedRequests = mergeRequestPages([{ ...b, error: new Error("Daemon client closed") }], {}, { attributeHosts: false });
  assert.equal(formatFleetError(unattributedRequests.partialError, "en-US"), "Host disconnected, please retry");

  const attributedDefault = mergeUsageReports([{ ...b, report: errReport }], { view: "daily" });
  assert.equal(formatFleetError(attributedDefault.refreshError, "zh-CN"), "Beta：主机连接已断开，请稍后重试");
});

test("mergeUsageReports falls back to the latest merged period when selection.period ages out after refresh", () => {
  const hostA: UsageReport = {
    ...report(usage(120, 3)),
    today: "2026-12-16",
    agents: ["codex", "claude"],
    daily: [
      { period: "2026-12-15", usage: usage(120, 3), agents: [
        { agent: "codex", usage: usage(100, 2), models: [{ model: "m", usage: usage(100, 2) }] },
        { agent: "claude", usage: usage(20, 1), models: [{ model: "c", usage: usage(20, 1) }] },
      ] },
      { period: "2026-12-16", usage: usage(40, 1), agents: [
        { agent: "codex", usage: usage(30, 0.75), models: [{ model: "m", usage: usage(30, 0.75) }] },
        { agent: "claude", usage: usage(10, 0.25), models: [{ model: "c", usage: usage(10, 0.25) }] },
      ] },
    ],
  };
  const hostB: UsageReport = {
    ...report(usage(280, 7)),
    today: "2026-12-17",
    agents: ["codex", "claude"],
    daily: [
      { period: "2026-12-15", usage: usage(100, 3), agents: [
        { agent: "codex", usage: usage(35, 1), models: [{ model: "m", usage: usage(35, 1) }] },
        { agent: "claude", usage: usage(65, 2), models: [{ model: "c", usage: usage(65, 2) }] },
      ] },
      { period: "2026-12-17", usage: usage(280, 7), agents: [
        { agent: "codex", usage: usage(80, 4), models: [{ model: "m", usage: usage(80, 4) }] },
        { agent: "claude", usage: usage(200, 3), models: [{ model: "c", usage: usage(200, 3) }] },
      ] },
    ],
  };

  // 2026-12-14 aged out of both reports; merged daily ends at 2026-12-17 (codex = 80 on hostB, 0 on hostA).
  const merged = mergeUsageReports(
    [{ ...a, report: hostA }, { ...b, report: hostB }],
    { view: "daily", period: "2026-12-14", agent: "codex" },
  );
  const latestMergedCodex = merged.report!.daily.at(-1)!.agents.find(entry => entry.agent === "codex")!.usage.totalTokens;
  const hostSelectedSum = merged.byHost.reduce((total, entry) => total + (entry.selected?.totalTokens ?? 0), 0);
  assert.equal(merged.report!.daily.at(-1)!.period, "2026-12-17");
  assert.equal(latestMergedCodex, 80);
  assert.equal(merged.byHost[0]!.selected, undefined);
  assert.equal(merged.byHost[1]!.selected?.totalTokens, 80);
  assert.equal(hostSelectedSum, latestMergedCodex);
});

test("mergeUsageReports respects visiblePeriods window slice per effective view without truncating full report series", () => {
  const dayKey = (offset: number) => new Date(Date.UTC(2026, 11, 16 + offset)).toISOString().slice(0, 10);
  const weekKey = (offset: number) => new Date(Date.UTC(2026, 11, 14 + offset * 7)).toISOString().slice(0, 10);
  const monthKey = (offset: number) => new Date(Date.UTC(2026, 11 + offset, 1)).toISOString().slice(0, 7);

  const buildReport = (base: number, shift: number): UsageReport => {
    const daily = Array.from({ length: 30 }, (_, i) => {
      const idx = i + shift - 29;
      return period(dayKey(idx), usage(base + idx + 100, (base + idx + 100) / 100));
    });
    const weekly = Array.from({ length: 12 }, (_, i) => {
      const idx = i + shift - 11;
      return period(weekKey(idx), usage(base + idx + 200, (base + idx + 200) / 100));
    });
    const monthly = Array.from({ length: 12 }, (_, i) => {
      const idx = i + shift - 11;
      return period(monthKey(idx), usage(base + idx + 300, (base + idx + 300) / 100));
    });
    return {
      ...report(usage(base + 100)),
      today: dayKey(shift),
      daily,
      weekly,
      monthly,
    };
  };

  const popoverLimits = { daily: 14, weekly: 8, monthly: 6 } as const;
  const shiftedInputs = [
    { ...a, report: buildReport(100, 1) },
    { ...b, report: buildReport(200, 1) },
  ];

  // 2026-12-03 was the earliest visible day before shift=1; after shift=1 it is still in the 30-day report
  // but slid out of the 14-day visible popover window (2026-12-04..2026-12-17).
  const slidOutDay = dayKey(-13);
  assert.ok(shiftedInputs[0]!.report.daily.some(row => row.period === slidOutDay));

  const popoverDaily = mergeUsageReports(shiftedInputs, {
    view: "daily",
    period: slidOutDay,
    visiblePeriods: popoverLimits,
  });
  assert.equal(popoverDaily.report!.daily.length, 30, "full merged daily history must not be truncated");
  const latestDailyTotal = popoverDaily.report!.daily.at(-1)!.usage.totalTokens;
  assert.deepEqual(popoverDaily.byHost.map(h => h.selected?.totalTokens), [201, 301]);
  assert.equal(popoverDaily.byHost.reduce((acc, h) => acc + (h.selected?.totalTokens ?? 0), 0), latestDailyTotal);

  // Without visiblePeriods (UsageScreen), the full 30-day series still resolves the older period.
  const fullDaily = mergeUsageReports(shiftedInputs, { view: "daily", period: slidOutDay });
  assert.deepEqual(fullDaily.byHost.map(h => h.selected?.totalTokens), [187, 287]);

  // Inside the 14-day visible window, selection.period is still honored.
  const earliestVisibleDay = dayKey(-12);
  const inWindowDaily = mergeUsageReports(shiftedInputs, {
    view: "daily",
    period: earliestVisibleDay,
    visiblePeriods: popoverLimits,
  });
  assert.deepEqual(inWindowDaily.byHost.map(h => h.selected?.totalTokens), [188, 288]);

  // Weekly (8-week visible window) and monthly (6-month visible window) also fall back on slide-out.
  const slidOutWeek = weekKey(-7);
  const popoverWeekly = mergeUsageReports(shiftedInputs, {
    view: "weekly",
    period: slidOutWeek,
    visiblePeriods: popoverLimits,
  });
  assert.equal(
    popoverWeekly.byHost.reduce((acc, h) => acc + (h.selected?.totalTokens ?? 0), 0),
    popoverWeekly.report!.weekly.at(-1)!.usage.totalTokens,
  );

  const slidOutMonth = monthKey(-5);
  const popoverMonthly = mergeUsageReports(shiftedInputs, {
    view: "monthly",
    period: slidOutMonth,
    visiblePeriods: popoverLimits,
  });
  assert.equal(
    popoverMonthly.byHost.reduce((acc, h) => acc + (h.selected?.totalTokens ?? 0), 0),
    popoverMonthly.report!.monthly.at(-1)!.usage.totalTokens,
  );

  // When requested view ("weekly") has no data and falls back to "daily", visiblePeriods must resolve "daily" (14), not "weekly" (8).
  const noWeeklyInputs = shiftedInputs.map(item => ({
    ...item,
    report: { ...item.report, weekly: [] },
  }));
  const dayInsideDailyOutsideWeekly = dayKey(-9); // 11th from end: inside 14-day window, outside 8-item window
  const fallbackInWindow = mergeUsageReports(noWeeklyInputs, {
    view: "weekly",
    period: dayInsideDailyOutsideWeekly,
    visiblePeriods: popoverLimits,
  });
  assert.deepEqual(fallbackInWindow.byHost.map(h => h.selected?.totalTokens), [191, 291]);

  const fallbackSlidOut = mergeUsageReports(noWeeklyInputs, {
    view: "weekly",
    period: slidOutDay,
    visiblePeriods: popoverLimits,
  });
  assert.deepEqual(fallbackSlidOut.byHost.map(h => h.selected?.totalTokens), [201, 301]);

  // Numeric visiblePeriods applies directly as the slice count.
  const numericWindow = mergeUsageReports(shiftedInputs, {
    view: "daily",
    period: slidOutDay,
    visiblePeriods: 14,
  });
  assert.deepEqual(numericWindow.byHost.map(h => h.selected?.totalTokens), [201, 301]);
});
