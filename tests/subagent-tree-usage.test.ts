import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, stat, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createAgentTree, treeSessionKey } from "../plugins/ccusage-stats/server/agent-tree";
import { createSessionMatcher, findSession, sessionKeyMatches } from "../plugins/ccusage-stats/server/sessions";
import { createSessionList } from "../plugins/ccusage-stats/server/session-list";
import { createAgentRoster } from "../plugins/ccusage-stats/server/agent-roster";
import { createRequestIndex } from "../plugins/ccusage-stats/server/requests";
import { record } from "../plugins/ccusage-stats/server/request-record";
import { requestFilters } from "../plugins/ccusage-stats/shared/requests";
import { EMPTY_USAGE, isCostPartial, mergeModelUsages, sessionTreeDetailSchema, type SessionUsage } from "../plugins/ccusage-stats/shared/usage";

type Api = Parameters<ReturnType<typeof createAgentTree>["sync"]>[0];
const at = new Date().toISOString();
function agent(id: string, provider = "antigravity", parent: string | null = null, archived = false, session = id) {
  return { id, provider, title: "Title " + id, model: null, status: "idle", createdAt: at, updatedAt: at,
    archivedAt: archived ? at : null, labels: parent ? { "paseo.parent-agent-id": parent, "paseo.parent-server-id": "host" } : {},
    persistence: { provider, sessionId: session, nativeHandle: session } };
}
type A = ReturnType<typeof agent>;
function host(agents: A[]) {
  const calls = { lists: 0, refresh: [] as string[], timeline: [] as string[] };
  const api = { agents: {
    list: async (input: any) => { calls.lists++; return { entries: agents.filter(a => input?.filter?.includeArchived || !a.archivedAt).map(agent => ({ agent })), pageInfo: {} }; },
    ref: (id: string) => ({ address: { serverId: "host" }, refresh: async () => { calls.refresh.push(id); const a = agents.find(a => a.id === id); return a && { agent: a }; },
      timeline: { refetch: async () => { calls.timeline.push(id); return { entries: [] }; } } }),
  } } as unknown as Api;
  return { api, calls };
}
function session(id: string, provider: string, model: string, tokens: number, cost: number | null = 1): SessionUsage {
  const usage = { ...EMPTY_USAGE, inputTokens: tokens, totalTokens: tokens, cost };
  return { id, agent: provider, usage, models: [{ model, usage }], lastActivity: at };
}
const fixture = () => {
  const agents = [agent("root"), agent("opus", "antigravity", "root", true), agent("sol", "codex", "root"), agent("grok", "grok", "sol")];
  const sessions = [session("root", "antigravity", "gemini-4-carbon", 10), session("opus", "antigravity", "claude-opus-5-5", 20),
    session("sol", "codex", "gpt-6.1-sol", 30), session("grok", "grok", "grok-4.7", 40, null)];
  return { agents, sessions };
};
async function scratch() { return mkdtemp(join(tmpdir(), "rev6-tree-")); }

test("heterogeneous multi-level tree includes archived usage and preserves partially priced totals", async () => {
  const dir = await scratch(), tree = createAgentTree(dir), { agents, sessions } = fixture(), { api } = host(agents);
  try {
    const matcher = createSessionMatcher({ sessions: async () => sessions }, tree);
    const batch = await matcher.resolve({ agentIds: ["root"] }, api);
    const result = batch.sessions[0]; assert.equal(result.status, "matched");
    if (result.status !== "matched") return;
    assert.equal(result.treeUsage?.totalTokens, 100); assert.equal(result.treeUsage.cost, 3); assert.ok(isCostPartial(result.treeUsage));
    const detail = await matcher.detail({ agentId: "root" }, api);
    sessionTreeDetailSchema.parse(detail.tree);
    assert.deepEqual(detail.tree?.models.map(m => m.model), ["grok-4.7", "gpt-6.1-sol", "claude-opus-5-5", "gemini-4-carbon"]);
    assert.equal(detail.tree?.children.find(n => n.agentId === "grok")?.depth, 2);
    assert.equal(detail.tree?.archivedCount, 1);
  } finally { await tree.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("shared native sessions deduplicate while cycles, depth and width stay bounded", async () => {
  const dir = await scratch(), tree = createAgentTree(dir);
  const agents = [agent("root"), agent("duplicate", "antigravity", "root", true, "root")];
  for (let i = 0; i < 30; i++) agents.push(agent("deep" + i, "antigravity", i ? "deep" + (i - 1) : "root"));
  agents[0].labels = { "paseo.parent-agent-id": "deep5", "paseo.parent-server-id": "host" };
  const { api } = host(agents);
  try {
    const matcher = createSessionMatcher({ sessions: async () => [session("root", "antigravity", "m", 100)] }, tree);
    const result = await matcher.detail({ agentId: "root" }, api);
    assert.equal(result.tree?.usage.totalTokens, 100); assert.equal(result.tree?.usage.cost, 1);
    assert.ok(result.tree!.children.every(n => n.depth <= 16 && n.agentId !== "root"));
    for (let i = 0; i < 300; i++) tree.onTurnStarted(api, agent("wide" + i, "antigravity", "root") as never);
    assert.equal(tree.descendantsOf("root").length, 256);
  } finally { await tree.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("restart restores archived bindings; detail refresh skips indexed archived logs", async () => {
  const dir = await scratch(); let tree = createAgentTree(dir);
  const { agents, sessions } = fixture(), { api } = host(agents);
  const reads: string[] = [];
  try {
    await tree.sync(api); await tree.stop(); tree = createAgentTree(dir);
    assert.equal(tree.snapshot().bindings.get(treeSessionKey("antigravity", "opus"))?.title, "Title opus");
    assert.equal((await stat(join(dir, "agent-tree-local-v1.json"))).mode & 0o777, 0o600);
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
    agents.push(agent("live", "antigravity", "root"));
    const matcher = createSessionMatcher({ sessions: async () => sessions, refreshSession: async id => { reads.push(id); return session(id, "antigravity", "m", 5); } }, tree);
    const result = await matcher.detail({ agentId: "root", refresh: true }, api);
    assert.ok(result.tree?.children.some(n => n.agentId === "opus" && n.archived));
    assert.ok(reads.includes("root") && reads.includes("live")); assert.ok(!reads.includes("opus"));
  } finally { await tree.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("200 capsules and 2200 tree nodes over 2500 sessions resolve in under 50ms without reads", async () => {
  const dir = await scratch(), tree = createAgentTree(dir), agents: A[] = [], sessions: SessionUsage[] = [], ids: string[] = [];
  for (let i = 0; i < 200; i++) {
    const id = "parent" + i; ids.push(id); agents.push(agent(id)); sessions.push(session(id, "antigravity", "m", 1));
    for (let j = 0; j < 10; j++) { const child = id + "child" + j; agents.push(agent(child, "antigravity", id, true)); sessions.push(session(child, "antigravity", "m", 1)); }
  }
  while (sessions.length < 2500) sessions.push(session("history" + sessions.length, "codex", "m", 1));
  const { api, calls } = host(agents);
  try {
    await tree.sync(api);
    let reads = 0;
    const matcher = createSessionMatcher({ sessions: async () => sessions, refreshSession: async () => { reads++; return undefined; } }, tree);
    const before = performance.now(); const result = await matcher.resolve({ agentIds: ids }, api); const elapsed = performance.now() - before;
    console.log(`rev6 benchmark: 2500 sessions / 200 capsules / 2200 nodes: ${elapsed.toFixed(3)}ms`);
    assert.ok(elapsed < 50, `resolve took ${elapsed}ms`); assert.equal(reads, 0); assert.equal(calls.refresh.length, 0);
    assert.equal(result.sessions.length, 200);
    for (const m of result.sessions) { assert.equal(m.status, "matched"); if (m.status === "matched") assert.equal(m.treeUsage?.totalTokens, 11); }
  } finally { await tree.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("lookup preserves first-match provider and suffix semantics", () => {
  const rows = [session("dir/rollout-abc-def", "codex", "m", 1), session("abc-def", "antigravity", "m", 2), session("abc-def", "grok", "m", 3)];
  for (const provider of [undefined, "antigravity", "codex", "grok", "other"]) for (const id of ["def", "abc-def", "rollout-abc-def", "missing", "dir/rollout-abc-def"]) {
    const expected = rows.find(r => provider === "antigravity" ? r.agent === provider && r.id === id : (provider !== "codex" || r.agent === provider) && sessionKeyMatches(r.id, id));
    assert.equal(findSession(rows, provider, id), expected);
  }
  assert.equal(mergeModelUsages([[rows[0].models[0]], [rows[0].models[0]]])[0].usage.totalTokens, 2);
});

test("list hierarchy folds children, keeps orphans, searches child models, and sorts tree tokens", async () => {
  const dir = await scratch(), tree = createAgentTree(dir), { agents, sessions } = fixture();
  agents.push(agent("orphan", "antigravity", "missing")); sessions.push(session("orphan", "antigravity", "orphan-model", 1));
  agents.push(agent("other")); sessions.push(session("other", "antigravity", "other", 80));
  const { api } = host(agents);
  try {
    const snapshot = await tree.sync(api), list = createSessionList("UTC");
    assert.equal(list(sessions, { hierarchy: "all" }, true, snapshot).total, 6);
    assert.equal(list(sessions, { hierarchy: "subagents" }, true, snapshot).total, 4);
    const folded = list(sessions, { hierarchy: "tree", sort: "tokens" }, true, snapshot);
    assert.equal(folded.total, 3); assert.equal(folded.sessions[0].id, "root"); assert.ok(folded.sessions.some(s => s.id === "orphan"));
    assert.equal(list(sessions, { hierarchy: "tree", search: "claude-opus-5-5" }, true, snapshot).sessions[0].id, "root");
    assert.equal(list(sessions, {}, true).sessions[0].title, undefined);
  } finally { await tree.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("tree request query spans providers, retains archived titles and uses request_session index", async () => {
  const dir = await scratch(), tree = createAgentTree(dir), { agents } = fixture(), { api } = host(agents);
  const rows = agents.map(a => record(a.provider as never, a.id, a.id, Date.now(), { model: "m", modelBasis: "response", input: 10, cached: 0, cacheWrite: 0, output: 1 }));
  rows.push(record("grok", "outside", "outside", Date.now(), { model: "outside" }));
  const index = createRequestIndex({ directory: dir, discover: async () => ({ sources: [{ file: "fixture", provider: "grok", signature: "1" }], skipped: 0 }), read: async () => ({ rows, skipped: 0 }) });
  try {
    await index.refresh(); const snapshot = await tree.sync(api), context = await tree.treeSessions(api, "root");
    const filters = requestFilters.parse({ range: "7d", treeAgentId: "root" });
    const page = await index.query(filters, snapshot.bindings, context);
    assert.equal(page.total, 4); assert.equal(page.tree?.subagentCount, 3);
    assert.equal(page.rows.find(r => r.session === "opus")?.title, "Title opus"); assert.equal(page.rows.find(r => r.session === "opus")?.subagent, true);
    assert.deepEqual(page.providers, ["antigravity", "codex", "grok"]);
    assert.equal((await index.query({ ...filters, provider: "codex" }, snapshot.bindings, context)).total, 1);
    assert.equal((await index.query(filters, snapshot.bindings, { ...context, sessions: [] })).total, 0);
    const file = (await readdir(dir)).find(f => f.endsWith(".sqlite"))!;
    const db = new DatabaseSync(join(dir, file));
    try {
      const sql = "EXPLAIN QUERY PLAN SELECT data FROM requests WHERE at>=? AND at<=? AND (" + context.sessions.map(() => "(provider=? AND session=?)").join(" OR ") + ")";
      const plan = db.prepare(sql).all(0, Date.now() + 60000, ...context.sessions.flatMap(s => [s.provider, s.session]));
      const detail = plan.map(r => r.detail).join("\n"); assert.match(detail, /request_session/); assert.doesNotMatch(detail, /SCAN requests/);
    } finally { db.close(); }
  } finally { await index.stop(); await tree.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("session roster adds archived children without archived timeline or wire requests", async () => {
  const dir = await scratch(), tree = createAgentTree(dir), { agents } = fixture(), { api, calls } = host(agents), wireCalls: string[] = [];
  const wire = { close: async () => {}, getConnectionState: () => ({ status: "connected" }), listProviderSubagents: async (id: string) => { wireCalls.push(id); return { subagents: [] }; } };
  const roster = createAgentRoster(async () => wire as never, undefined, undefined, tree);
  try {
    const session = await roster.read(api, "root", "session");
    assert.equal(session.members.find(m => m.id === "opus")?.phase, "archived");
    assert.ok(!calls.timeline.includes("opus") && !wireCalls.includes("opus"));
    assert.ok(!(await roster.read(api, "root", "active")).members.some(m => m.id === "opus"));
  } finally { await roster.stop(); await tree.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("active reconciliation and turn hooks capture newly archived nodes without full history polling", async () => {
  const dir = await scratch(), tree = createAgentTree(dir), agents = [agent("root"), agent("child", "antigravity", "root")], { api, calls } = host(agents);
  try {
    await Promise.all([tree.sync(api), tree.sync(api)]); assert.equal(calls.lists, 1);
    agents[1] = { ...agents[1], archivedAt: at, title: "Final title" };
    tree.onTurnEnded(api, agents[0] as never);
    await tree.sync(api);
    assert.equal(calls.lists, 2); assert.deepEqual(calls.refresh, ["child"]);
    assert.equal(tree.snapshot().nodes.get("child")?.archivedAt, at);
    assert.equal(tree.snapshot().nodes.get("child")?.title, "Final title");
  } finally { await tree.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("turn events read current memory and do not refresh an established session", async () => {
  const dir = await scratch(), tree = createAgentTree(dir), agents = [agent("root"), agent("child", "codex", "root")], { api, calls } = host(agents);
  const ref = api.agents.ref.bind(api.agents);
  api.agents.ref = ((id: string) => ({ ...ref(id), current: () => agents.find(a => a.id === id) })) as never;
  try {
    tree.onTurnStarted(api, { id: "child", provider: "codex", title: "Event title" });
    assert.equal(tree.snapshot().nodes.get("child")?.parentId, "root");
    assert.equal(tree.snapshot().nodes.get("child")?.sessionId, "child");
    tree.onTurnEnded(api, { id: "child", provider: "codex" });
    await tree.stop(); assert.deepEqual(calls.refresh, []);
  } finally { await tree.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("new and previously sessionless agents resolve during the active tree TTL", async () => {
  const dir = await scratch(), tree = createAgentTree(dir), pending = agent("pending");
  const agents = [agent("root"), { ...pending, persistence: { ...pending.persistence, sessionId: "", nativeHandle: "" } }], { api, calls } = host(agents);
  try {
    await tree.sync(api);
    agents[1] = agent("pending", "antigravity", null, false, "established");
    agents.push(agent("new", "antigravity", null, false, "new-session"));
    const sessions = [session("established", "antigravity", "m", 10), session("new-session", "antigravity", "m", 20)];
    const matcher = createSessionMatcher({ sessions: async () => sessions }, tree);
    const result = await matcher.resolve({ agentIds: ["pending", "new"] }, api);
    assert.deepEqual(result.sessions.map(m => m.status), ["matched", "matched"]);
    assert.deepEqual(calls.refresh, ["pending", "new"]);
    assert.equal(calls.lists, 1, "fallback must not force a full tree sync");
    await matcher.resolve({ agentIds: ["pending", "new"] }, api);
    assert.equal(calls.refresh.length, 2, "provider targets remain cached");
  } finally { await tree.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("tree folding retains children whose ancestors fail provider or date filters", async () => {
  const dir = await scratch(), tree = createAgentTree(dir), agents = [agent("root"), agent("child", "codex", "root", true)], { api } = host(agents);
  const sessions = [
    { ...session("root", "antigravity", "m", 10), lastActivity: "2026-12-01T12:00:00Z" },
    { ...session("child", "codex", "m", 20), lastActivity: "2026-12-07T12:00:00Z" },
  ];
  try {
    const snapshot = await tree.sync(api), list = createSessionList("UTC");
    for (const filters of [{ agent: "codex" }, { since: "2026-12-07" }, { until: "2026-12-03" }]) {
      const expected = "until" in filters ? "root" : "child";
      const result = list(sessions, { hierarchy: "tree", ...filters }, true, snapshot);
      assert.deepEqual(result.sessions.map(s => s.id), [expected]);
      assert.equal(result.total, 1);
    }
    assert.deepEqual(list(sessions, { hierarchy: "tree" }, true, snapshot).sessions.map(s => s.id), ["root"]);
  } finally { await tree.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("opening an archived Antigravity child skips indexed and already refreshed logs", async () => {
  const dir = await scratch(), tree = createAgentTree(dir), agents = [agent("root"), agent("archived", "antigravity", "root", true)], { api } = host(agents);
  const rows = [session("archived", "antigravity", "m", 10)], reads: string[] = [];
  try {
    const indexed = createSessionMatcher({ sessions: async () => rows, refreshSession: async id => { reads.push(id); return rows[0]; } }, tree);
    await indexed.detail({ agentId: "archived", refresh: true }, api);
    await indexed.detail({ agentId: "archived", refresh: true }, api);
    assert.deepEqual(reads, []);
    // Even without a report row, a post-archive refresh is immutable on the next call.
    const unindexed = createSessionMatcher({ sessions: async () => [], refreshSession: async id => { reads.push(id); return rows[0]; } }, tree);
    await unindexed.detail({ agentId: "archived", refresh: true }, api);
    await unindexed.detail({ agentId: "archived", refresh: true }, api);
    assert.deepEqual(reads, ["archived"]);
    agents.push(agent("live", "antigravity", "root"));
    await indexed.detail({ agentId: "live", refresh: true }, api);
    assert.deepEqual(reads, ["archived", "live"], "active targets still refresh normally");
  } finally { await tree.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("opening an indexed archived Codex child never enumerates disk", async () => {
  const fs = await import("node:fs"), { syncBuiltinESMExports } = await import("node:module");
  const dir = await scratch(), tree = createAgentTree(dir), uuid = "7824d94b-9e84-49d6-8249-8f1fdfe856ed";
  const agents = [agent("root"), agent("archived", "codex", "root", true, uuid)], { api } = host(agents);
  const sessions = [session("2026/12/06/rollout-2026-12-06T00-00-00-" + uuid, "codex", "m", 10)];
  const original = fs.promises.opendir; let enumerations = 0;
  try {
    await tree.sync(api);
    fs.promises.opendir = ((...args: Parameters<typeof original>) => { enumerations++; return original(...args); }) as typeof original;
    syncBuiltinESMExports();
    const matcher = createSessionMatcher({ sessions: async () => sessions }, tree);
    await matcher.detail({ agentId: "archived" }, api);
    await matcher.detail({ agentId: "archived", refresh: true }, api);
    assert.equal(enumerations, 0);
  } finally {
    fs.promises.opendir = original; syncBuiltinESMExports();
    await tree.stop(); await rm(dir, { recursive: true, force: true });
  }
});

test("bounded detail refresh rotates over all twenty children even when reads return no update", async () => {
  for (const returnsRow of [true, false]) {
    const dir = await scratch(), tree = createAgentTree(dir), agents = [agent("root"), ...Array.from({ length: 20 }, (_, i) => agent("live" + i, "antigravity", "root"))], { api } = host(agents);
    const sessions = agents.map(a => session(a.id, "antigravity", "m", 10)), reads: string[] = [];
    let active = 0, max = 0;
    try {
      const matcher = createSessionMatcher({ sessions: async () => sessions, refreshSession: async id => {
        reads.push(id); active++; max = Math.max(max, active);
        await new Promise<void>(resolve => setImmediate(resolve)); active--;
        return returnsRow ? sessions.find(s => s.id === id) : undefined;
      } }, tree);
      for (let call = 0; call < 3; call++) {
        const before = reads.length;
        await matcher.detail({ agentId: "root", refresh: true }, api);
        assert.equal(reads.slice(before).filter(id => id !== "root").length, 16);
      }
      assert.ok(max <= 4);
      assert.deepEqual(agents.slice(1).filter(a => !reads.includes(a.id)).map(a => a.id), []);
    } finally { await tree.stop(); await rm(dir, { recursive: true, force: true }); }
  }
});

test("session roster inspects active grandchildren below archived intermediate nodes", async () => {
  const dir = await scratch(), tree = createAgentTree(dir), agents = [agent("root"), agent("archived-parent", "codex", "root", true), { ...agent("live-grandchild", "codex", "archived-parent"), status: "running" }], { api, calls } = host(agents);
  const wireCalls: string[] = [];
  const wire = { close: async () => {}, getConnectionState: () => ({ status: "connected" }), listProviderSubagents: async (id: string) => { wireCalls.push(id); return { subagents: [] }; } };
  const roster = createAgentRoster(async () => wire as never, undefined, undefined, tree);
  try {
    const result = await roster.read(api, "root", "session");
    assert.equal(result.members.find(m => m.id === "archived-parent")?.phase, "archived");
    assert.equal(result.members.find(m => m.id === "live-grandchild")?.parent, "archived-parent");
    assert.ok(wireCalls.includes("live-grandchild"), "the active grandchild must be inspected");
    assert.ok(!wireCalls.includes("archived-parent") && !calls.timeline.includes("archived-parent"));
    assert.ok(!(await roster.read(api, "root", "active")).members.some(m => m.id === "archived-parent"));
  } finally { await roster.stop(); await tree.stop(); await rm(dir, { recursive: true, force: true }); }
});
