import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, readFile, rm, stat, readdir, symlink, link, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createAgentTree, treeSessionKey } from "../plugins/ccusage-stats/server/agent-tree";
import { createAntigravityReport } from "../plugins/ccusage-stats/server/antigravity";
import { parentsOf } from "../plugins/ccusage-stats/server/antigravity-attribution";
import { AGY_SUBAGENT_ID_PREFIX, clearNativeSubagentCaches } from "../plugins/ccusage-stats/server/antigravity-subagents";
import { createReportCache } from "../plugins/ccusage-stats/server/report";
import { requestAttribution } from "../plugins/ccusage-stats/server/request-sources";
import { createSessionMatcher, findSession, sessionKeyMatches, sessionTarget } from "../plugins/ccusage-stats/server/sessions";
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

test("bounded detail refresh rotates over sixty children at 48 per call even when reads return no update", async () => {
  for (const returnsRow of [true, false]) {
    const dir = await scratch(), tree = createAgentTree(dir), agents = [agent("root"), ...Array.from({ length: 60 }, (_, i) => agent("live" + i, "antigravity", "root"))], { api } = host(agents);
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
        assert.equal(reads.slice(before).filter(id => id !== "root").length, 48);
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

/* ─────────────────────────── rev-22: AGY Native Subagent & Swarm Token Usage ─────────────────────────── */

function agyUuid(n: number): string {
  return `bb223344-5566-4777-8888-${String(n).padStart(12, "0")}`;
}

function encodeVarint(value: number): Buffer {
  const out: number[] = [];
  let v = BigInt(value);
  do {
    let b = Number(v & 127n);
    v >>= 7n;
    if (v) b |= 128;
    out.push(b);
  } while (v);
  return Buffer.from(out);
}
function pbNum(field: number, value: number): Buffer {
  return Buffer.concat([encodeVarint(field * 8), encodeVarint(value)]);
}
function pbMsg(field: number, payload: Buffer | string): Buffer {
  const buf = Buffer.from(payload);
  return Buffer.concat([encodeVarint(field * 8 + 2), encodeVarint(buf.length), buf]);
}
function makeAgyGenerationBlob(
  input: number,
  output: number,
  cache: number,
  tsSec: number,
  modelId = "gemini-pro-default",
  label = "Gemini 3.1 Pro (High)",
): Buffer {
  return pbMsg(
    1,
    Buffer.concat([
      pbMsg(4, Buffer.concat([pbNum(1, 1667), pbNum(2, input), pbNum(3, output), pbNum(5, cache)])),
      pbMsg(9, pbMsg(4, pbNum(1, tsSec))),
      pbMsg(19, modelId),
      pbMsg(21, label),
    ]),
  );
}

async function writeAgyDb(conversationsDir: string, id: string, rows: Array<{ input: number; output: number; cache?: number; tsSec?: number; modelId?: string; label?: string }>) {
  await mkdir(conversationsDir, { recursive: true });
  const file = join(conversationsDir, `${id}.db`);
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB); CREATE TABLE steps(idx INTEGER PRIMARY KEY, metadata BLOB);");
    const tsBase = Math.floor(Date.parse("2026-12-25T10:00:00Z") / 1000);
    rows.forEach((row, idx) => {
      db.prepare("INSERT INTO gen_metadata VALUES(?,?)").run(
        idx + 1,
        makeAgyGenerationBlob(row.input, row.output, row.cache ?? 0, row.tsSec ?? tsBase + idx, row.modelId, row.label),
      );
    });
  } finally {
    db.close();
  }
  return file;
}

async function writeLines(file: string, rows: unknown[]) {
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
}

test("rev-22: 13+ AGY swarm workers, invoke_subagent, and depth-2 helpers aggregate across pills, detail, session-list, requests, attribution, and roster with zero global double counting", async (t) => {
  const rootDir = await scratch();
  const prevGemini = process.env.GEMINI_DIR;
  const prevPaseoHome = process.env.PASEO_HOME;
  const geminiDir = join(rootDir, "gemini");
  const paseoHomeDir = join(rootDir, "paseo-home");
  process.env.GEMINI_DIR = geminiDir;
  process.env.PASEO_HOME = paseoHomeDir;
  clearNativeSubagentCaches();

  const treeDir = join(rootDir, "tree-cache");
  const reportCacheDir = join(rootDir, "report-cache");
  const reqIndexDir = join(rootDir, "req-cache");

  const tree = createAgentTree(treeDir);
  const reportCache = createReportCache(async () => [], reportCacheDir);
  t.after(async () => {
    reportCache.stop();
    await tree.stop();
    clearNativeSubagentCaches();
    if (prevGemini === undefined) delete process.env.GEMINI_DIR;
    else process.env.GEMINI_DIR = prevGemini;
    if (prevPaseoHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = prevPaseoHome;
    await rm(rootDir, { recursive: true, force: true });
  });

  const storeDir = join(geminiDir, "antigravity-cli");
  const convDir = join(storeDir, "conversations");
  const sharedBrain = join(rootDir, "shared-brain");
  await mkdir(storeDir, { recursive: true });
  await mkdir(sharedBrain, { recursive: true });
  // Top-level brain symlink (profile-shared brain) must be supported via realpath
  await symlink(sharedBrain, join(storeDir, "brain"));

  const rootConv = agyUuid(1);
  const swarmNames = [
    "lit-theory",
    "lit-appraisal",
    "lit-dynamics",
    "lit-empathy",
    "lit-mechinterp",
    "verifier-tech",
    "writer-v2",
    "verifier-v2",
    "monitor",
    "coder-alpha",
    "coder-beta",
    "reviewer-a",
    "reviewer-b",
  ] as const;
  const swarmIds = swarmNames.map((_, idx) => agyUuid(10 + idx));
  const invokedSubagentId = agyUuid(40);
  const nestedGrandchildId = agyUuid(41);
  const tamperedSymlinkChildId = agyUuid(90);
  const tamperedHardlinkChildId = agyUuid(91);
  const outsideSecretId = agyUuid(99);

  // Account attribution owned ONLY by rootConv; all descendants (including forked swarm workers) must inherit it!
  const acctPluginDir = join(paseoHomeDir, "plugin-data", "antigravity-accounts");
  await mkdir(acctPluginDir, { recursive: true });
  await writeFile(
    join(acctPluginDir, "kit-state.json"),
    JSON.stringify({ version: 1, accounts: [{ id: "acct-pro", label: "Research Pro" }] }),
    "utf8",
  );
  await writeFile(
    join(acctPluginDir, "kit-attribution.json"),
    JSON.stringify({ [rootConv]: [{ accountId: "acct-pro", since: 0 }] }),
    "utf8",
  );

  // Root swarm/members.json: includes coordinator (MUST be excluded!) + 13 named swarm workers across running/waiting/killed states
  const membersDict: Record<string, unknown> = {
    coordinator: { conversation_id: rootConv, role: "coordinator", phase: "working", model: "gemini-4-carbon-high" },
  };
  swarmNames.forEach((name, idx) => {
    const id = swarmIds[idx]!;
    const phase =
      name === "lit-theory" || name === "writer-v2"
        ? "working"
        : name === "monitor"
          ? "waiting"
          : name === "verifier-tech"
            ? "stopped"
            : "idle";
    membersDict[name] = {
      conversation_id: id,
      name,
      model: name === "verifier-tech" ? "gemini-4-carbon-high" : "gemini-4-neon",
      phase,
      desired_state: name === "monitor" ? "idle" : undefined,
      killed: name === "verifier-v2",
    };
  });
  await mkdir(join(sharedBrain, rootConv, ".system_generated", "swarm"), { recursive: true });
  await writeFile(
    join(sharedBrain, rootConv, ".system_generated", "swarm", "members.json"),
    JSON.stringify({ version: 1, members: membersDict }),
    "utf8",
  );

  // Root subagents/*.json: invoke_subagent child + tampered symlink/hardlink entries
  const subDir = join(sharedBrain, rootConv, ".system_generated", "subagents");
  await mkdir(subDir, { recursive: true });
  await writeFile(
    join(subDir, `${invokedSubagentId}.json`),
    JSON.stringify({
      conversationId: invokedSubagentId,
      state: "SUBAGENT_STATE_ALIVE",
      spawnStepIndex: 5,
      subagentDescriptor: { typeName: "research", role: "Citation Auditor 🚀", model: "inherit" },
    }),
    "utf8",
  );

  // Tampered symlink and hardlink metadata inside subagents/ must be ignored safely
  const outsideFile = join(rootDir, "outside-secret.json");
  await writeFile(
    outsideFile,
    JSON.stringify({
      conversationId: outsideSecretId,
      state: "SUBAGENT_STATE_ALIVE",
      subagentDescriptor: { typeName: "self", role: "SECRET_LEAK" },
    }),
    "utf8",
  );
  await symlink(outsideFile, join(subDir, `${tamperedSymlinkChildId}.json`));
  await link(outsideFile, join(subDir, `${tamperedHardlinkChildId}.json`));

  // Depth-2 helper spawned by lit-theory via transcript.jsonl
  await writeLines(join(sharedBrain, swarmIds[0]!, ".system_generated", "logs", "transcript.jsonl"), [
    // Fork-mode swarm worker: line 1 is inherited USER_INPUT (no SYSTEM_MESSAGE sender=!)
    { type: "USER_INPUT", step_index: 0, content: "<USER_REQUEST>Inherited parent task from fork</USER_REQUEST>" },
    {
      type: "PLANNER_RESPONSE",
      step_index: 1,
      status: "DONE",
      model: "gemini-4-carbon-high",
      tool_calls: [{ name: "invoke_subagent", args: { Role: '"Deep Lemma Helper"', TypeName: '"self"', Prompt: '"Check lemma"' } }],
    },
    { type: "GENERIC", content: `Created the following subagent:\n{\n  "conversationId": "${nestedGrandchildId}"\n}` },
    { type: "PLANNER_RESPONSE", step_index: 2, status: "IN_PROGRESS", model: "gemini-4-carbon-high", tool_calls: [{ name: "read_file", args: { Path: '"/paper.tex"' } }] },
  ]);

  // monitor parked in swarm_wait -> must resolve status: "idle" (NOT "running")
  await writeLines(join(sharedBrain, swarmIds[8]!, ".system_generated", "logs", "transcript.jsonl"), [
    { type: "USER_INPUT", step_index: 0, content: "Monitor swarm" },
    { type: "PLANNER_RESPONSE", step_index: 1, status: "DONE", model: "gemini-4-neon", tool_calls: [{ name: "swarm_wait", args: {} }] },
  ]);

  // verifier-tech stopped with long >64 KiB first line (tests parentsOf fallback on long line 1!)
  await writeLines(join(sharedBrain, swarmIds[5]!, ".system_generated", "logs", "transcript.jsonl"), [
    { type: "USER_INPUT", step_index: 0, content: "X".repeat(70_000) },
    { type: "PLANNER_RESPONSE", step_index: 1, status: "DONE", model: "gemini-4-carbon-high", tool_calls: [], content: "Done." },
  ]);

  // invokedSubagentId completed with its own model (overrides "inherit")
  await writeLines(join(sharedBrain, invokedSubagentId, ".system_generated", "logs", "transcript.jsonl"), [
    {
      type: "SYSTEM_MESSAGE",
      step_index: 0,
      content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-25T10:00:00Z sender=${rootConv} priority=HIGH content=Audit citations\n</SYSTEM_MESSAGE>`,
    },
    { type: "PLANNER_RESPONSE", step_index: 1, status: "DONE", model: "gemini-4-hydrogen", tool_calls: [], content: "Audit done." },
  ]);

  // Depth-2 helper completed
  await writeLines(join(sharedBrain, nestedGrandchildId, ".system_generated", "logs", "transcript.jsonl"), [
    {
      type: "SYSTEM_MESSAGE",
      step_index: 0,
      content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-25T10:01:00Z sender=${swarmIds[0]!} priority=HIGH content=Check lemma\n</SYSTEM_MESSAGE>`,
    },
    { type: "PLANNER_RESPONSE", step_index: 1, status: "DONE", model: "gemini-4-neon", tool_calls: [], content: "Lemma ok." },
  ]);

  // Write real SQLite .db files for root + all 13 swarm workers + invokedSubagentId + nestedGrandchildId (16 DBs total!)
  // Root: 1,000 tokens; each of the 15 descendants: 100 tokens -> exact tree total = 2,500 tokens!
  const rootDb = await writeAgyDb(convDir, rootConv, [{ input: 800, output: 200, modelId: "gemini-pro-default", label: "Gemini 3.1 Pro (High)" }]);
  const childDbFiles = new Map<string, string>();
  for (const id of [...swarmIds, invokedSubagentId, nestedGrandchildId]) {
    const f = await writeAgyDb(convDir, id, [{ input: 70, output: 30, modelId: "gemini-flash-default", label: "Gemini 3 Flash" }]);
    childDbFiles.set(id, f);
  }

  // Verify sessionTarget normalizes "antigravity/<model>" and plugin:{...} persistence handles
  const normalizedTarget = sessionTarget({
    provider: "antigravity/gemini-4-carbon-high",
    persistence: {
      provider: "antigravity/gemini-4-carbon-high",
      sessionId: `plugin:${JSON.stringify({ version: 1, data: { conversationId: rootConv } })}`,
    },
  });
  assert.equal(normalizedTarget.provider, "antigravity");
  assert.equal(normalizedTarget.sessionId, rootConv);

  // Paseo host has ONLY the single root Paseo agent (none of the 15 native children are Paseo agents!)
  const rootAgent = {
    id: "paseo-root-1",
    provider: "antigravity/gemini-4-carbon-high",
    title: "Survey LLM function",
    model: "gemini-4-carbon-high",
    status: "idle",
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    labels: {},
    persistence: {
      provider: "antigravity/gemini-4-carbon-high",
      sessionId: `plugin:${JSON.stringify({ version: 1, data: { conversationId: rootConv } })}`,
      metadata: { pluginProviderPersistence: { version: 1, data: { conversationId: rootConv } } },
    },
  };
  const { api } = host([rootAgent as unknown as A]);

  // Track refreshSession calls on reportCache (reportCache.sessions(false) is empty -> simulates 45-min global scan blind spot!)
  const refreshedIds: string[] = [];
  const origRefresh = reportCache.refreshSession.bind(reportCache);
  reportCache.refreshSession = async (id) => {
    refreshedIds.push(id);
    return origRefresh(id);
  };
  const matcher = createSessionMatcher(reportCache, tree);

  // 1. Composer pill resolve(): immediately warms root + all 15 native descendants on first call without 45-min scan
  const resolved = await matcher.resolve({ agentIds: ["paseo-root-1"] }, api);
  const pillMatch = resolved.sessions[0];
  assert.equal(pillMatch?.status, "matched");
  if (pillMatch?.status === "matched") {
    assert.equal(pillMatch.subagentCount, 15, "13 swarm + 1 invoke_subagent + 1 depth-2 helper (coordinator & tampered links excluded)");
    assert.equal(pillMatch.treeUsage?.totalTokens, 2_500);
    assert.ok((pillMatch.treeUsage?.cost ?? 0) > 0);
  }
  const readsAfterFirstResolve = refreshedIds.length;
  assert.equal(readsAfterFirstResolve, 16);

  // Second resolve() within 15s throttle window performs zero extra .db reads
  const resolvedAgain = await matcher.resolve({ agentIds: ["paseo-root-1"] }, api);
  assert.equal(refreshedIds.length, readsAfterFirstResolve, "throttled resolve must not re-read within 15s");
  assert.equal(resolvedAgain.sessions[0]?.status, "matched");

  // 2. Session Usage detail() without refresh=true returns full tree + SubagentBreakdown with real names, depths, models & statuses
  const detail = await matcher.detail({ agentId: "paseo-root-1" }, api);
  sessionTreeDetailSchema.parse(detail.tree);
  assert.equal(detail.match.status, "matched");
  assert.equal(detail.tree?.subagentCount, 15);
  assert.equal(detail.tree?.activeCount, 15, "under active parent, native children do not get mislabeled as Paseo-archived");
  assert.equal(detail.tree?.archivedCount, 0);
  assert.equal(detail.tree?.usage.totalTokens, 2_500);
  assert.ok(detail.tree!.children.every((c) => c.usage?.totalTokens === 100), "every child must have immediate non-null DB usage");
  assert.ok(!detail.tree!.children.some((c) => c.sessionId === rootConv || c.title === "coordinator"), "coordinator must be excluded");
  assert.ok(!detail.tree!.children.some((c) => c.sessionId === outsideSecretId || c.title === "SECRET_LEAK"), "tampered symlink/hardlink must be blocked");

  const byTitle = new Map(detail.tree!.children.map((c) => [c.title, c]));
  assert.equal(byTitle.get("lit-theory")?.status, "running");
  assert.equal(byTitle.get("lit-theory")?.depth, 1);
  assert.equal(byTitle.get("monitor")?.status, "idle");
  assert.equal(byTitle.get("verifier-tech")?.status, "closed");
  assert.equal(byTitle.get("verifier-v2")?.status, "closed");
  assert.equal(byTitle.get("Citation Auditor 🚀")?.model, "gemini-4-hydrogen", "real transcript model overrides inherit");
  assert.equal(byTitle.get("Deep Lemma Helper")?.depth, 2);
  assert.equal(byTitle.get("Deep Lemma Helper")?.parentAgentId, AGY_SUBAGENT_ID_PREFIX + swarmIds[0]!);

  // Verify persisted agent-tree-local-v1.json does NOT pollute disk with virtual agy-subagent:* nodes
  await tree.stop();
  const persistedTree = JSON.parse(await readFile(join(treeDir, "agent-tree-local-v1.json"), "utf8")) as { nodes: Array<{ id: string }> };
  assert.ok(persistedTree.nodes.every((n) => !n.id.startsWith(AGY_SUBAGENT_ID_PREFIX)));

  // Reopen tree to verify clean rebuild from disk & global antigravityReport zero double-counting
  const tree2 = createAgentTree(treeDir);
  t.after(() => tree2.stop());
  const snap = await tree2.sync(api, true);
  assert.equal(snap.descendantsOf("paseo-root-1").length, 15);

  const agyReport = createAntigravityReport();
  const globalRaw = await agyReport("UTC", undefined, geminiDir);
  assert.equal(globalRaw.daily.reduce((sum, r) => sum + r.totalTokens, 0), 2_500, "global daily report must count each .db exactly once (zero double counting)");

  // 3. SessionList: hierarchy="tree" folds all 15 children into parent row; "all"/"subagents" keep safe paseoAgentId (never agy-subagent:*)
  const allSessionRows: SessionUsage[] = [
    session(rootConv, "antigravity", "gemini-3.1-pro", 1_000, 1),
    ...[...swarmIds, invokedSubagentId, nestedGrandchildId].map((id) => session(id, "antigravity", "gemini-3-flash", 100, 0.1)),
  ];
  const sessionList = createSessionList("UTC");
  const folded = sessionList(allSessionRows, { hierarchy: "tree" }, true, snap);
  assert.equal(folded.total, 1, "all 15 native subagents must fold into the single parent session row");
  assert.equal(folded.sessions[0]!.id, rootConv);
  assert.equal(folded.sessions[0]!.paseoAgentId, "paseo-root-1");
  assert.equal(folded.sessions[0]!.subagentCount, 15);
  assert.equal(folded.sessions[0]!.treeUsage?.totalTokens, 2_500);
  assert.equal(sessionList(allSessionRows, { hierarchy: "tree", search: "verifier-tech" }, true, snap).total, 1);

  const subOnly = sessionList(allSessionRows, { hierarchy: "subagents" }, true, snap);
  assert.equal(subOnly.total, 15);
  for (const row of subOnly.sessions) {
    assert.equal(row.subagent, true);
    assert.equal(row.paseoAgentId, "paseo-root-1", "native subagent rows must never expose virtual agy-subagent:* to openAgent");
    assert.ok(row.title && !row.title.startsWith(AGY_SUBAGENT_ID_PREFIX));
  }

  // 4. RequestRecords & parentsOf: fork-mode swarm worker & long-line worker inherit parent account; treeAgentId covers all 16 DBs; virtual agentId is null
  assert.equal(await parentsOf({ conversation: swarmIds[0]!, file: childDbFiles.get(swarmIds[0]!)! }), rootConv, "fork-mode swarm worker must resolve parent via members.json");
  assert.equal(await parentsOf({ conversation: swarmIds[5]!, file: childDbFiles.get(swarmIds[5]!)! }), rootConv, "long first-line swarm worker must resolve parent via members.json");

  const attr = await requestAttribution();
  const forkRows = await attr(
    { file: childDbFiles.get(swarmIds[0]!)!, provider: "antigravity", signature: "1" },
    [record("antigravity", swarmIds[0]!, "req-fork-1", Date.now(), { model: "gemini-3-flash", modelBasis: "response", input: 70, cached: 0, cacheWrite: 0, output: 30 })],
  );
  assert.equal(forkRows[0]!.subagent, true);
  assert.equal(forkRows[0]!.account, "acct-pro");
  assert.equal(forkRows[0]!.accountLabel, "Research Pro");

  const grandchildRows = await attr(
    { file: childDbFiles.get(nestedGrandchildId)!, provider: "antigravity", signature: "1" },
    [record("antigravity", nestedGrandchildId, "req-gc-1", Date.now(), { model: "gemini-3-flash", modelBasis: "response", input: 70, cached: 0, cacheWrite: 0, output: 30 })],
  );
  assert.equal(grandchildRows[0]!.subagent, true);
  assert.equal(grandchildRows[0]!.account, "acct-pro");
  assert.equal(grandchildRows[0]!.accountLabel, "Research Pro");

  const treeCtx = await tree2.treeSessions(api, "paseo-root-1");
  assert.equal(treeCtx.sessions.length, 16);
  assert.equal(treeCtx.tree.subagentCount, 15);

  const reqIndex = createRequestIndex({
    directory: reqIndexDir,
    discover: async () => ({
      sources: [
        { file: rootDb, provider: "antigravity", signature: "r1" },
        ...[...childDbFiles.values()].map((file, idx) => ({ file, provider: "antigravity" as const, signature: `c${idx}` })),
      ],
      skipped: 0,
    }),
    read: async (source) => {
      const convId = source.file.slice(source.file.lastIndexOf("/") + 1, -3);
      return {
        rows: [record("antigravity", convId, `req-${convId}`, Date.now(), { model: "gemini-3-flash", modelBasis: "response", input: 70, cached: 0, cacheWrite: 0, output: 30 })],
        skipped: 0,
      };
    },
  });
  t.after(() => reqIndex.stop());
  await reqIndex.refresh();

  const reqPage = await reqIndex.query(requestFilters.parse({ range: "7d", treeAgentId: "paseo-root-1" }), snap.bindings, treeCtx);
  assert.equal(reqPage.total, 16);
  const litTheoryReq = reqPage.rows.find((r) => r.session === swarmIds[0]!);
  assert.equal(litTheoryReq?.title, "lit-theory");
  assert.equal(litTheoryReq?.subagent, true);
  assert.equal(litTheoryReq?.agentId, null, "virtual native subagent request rows must keep agentId=null for preview safety");
  assert.equal(litTheoryReq?.accountLabel, "Research Pro");
  const rootReq = reqPage.rows.find((r) => r.session === rootConv);
  assert.equal(rootReq?.agentId, "paseo-root-1");

  // 5. Agent Roster (scope: "session"): displays all 15 native subagents with real names, live SQLite phases, and ZERO "AGY · <hex8>" duplicates
  const activities = new Map<string, { parent: string; phase: "generating" | "tool" | "idle"; at: number; model: string }>([
    [swarmIds[0]!.toLowerCase(), { parent: rootConv, phase: "generating", at: Date.now(), model: "gemini-4-carbon-high" }],
    [swarmIds[6]!.toLowerCase(), { parent: rootConv, phase: "tool", at: Date.now(), model: "gemini-4-neon" }],
  ]);
  const roster = createAgentRoster(async () => undefined, undefined, () => ({ activities, requests: new Map() }), tree2);
  t.after(() => roster.stop());
  const rosterResult = await roster.read(api, "paseo-root-1", "session");
  assert.equal(rosterResult.members.length, 16, "root + 15 native subagents with zero AGY · <hex8> duplicates");
  assert.ok(!rosterResult.members.some((m) => m.title.startsWith("AGY · ")), "no raw AGY · <hex8> placeholders");
  assert.equal(rosterResult.members.find((m) => m.title === "lit-theory")?.phase, "generating");
  assert.equal(rosterResult.members.find((m) => m.title === "writer-v2")?.phase, "tool");
  assert.equal(rosterResult.members.find((m) => m.title === "monitor")?.phase, "idle");
  assert.equal(rosterResult.members.find((m) => m.title === "verifier-tech")?.phase, "idle");
  assert.equal(rosterResult.members.find((m) => m.title === "Deep Lemma Helper")?.parent, AGY_SUBAGENT_ID_PREFIX + swarmIds[0]!);

  // Verify archived root propagates archivedAt to virtual children (in both detail & roster) immediately on detail open
  const archivedRoot = { ...rootAgent, archivedAt: at };
  const { api: archivedApi } = host([archivedRoot as unknown as A]);
  const matcher2 = createSessionMatcher(reportCache, tree2);
  const archivedDetail = await matcher2.detail({ agentId: "paseo-root-1" }, archivedApi);
  assert.equal(archivedDetail.tree?.archivedCount, 15);
  assert.ok(tree2.snapshot().descendantsOf("paseo-root-1").every((c) => c.archivedAt === at));
  const archivedRoster = await roster.read(archivedApi, "paseo-root-1", "session");
  assert.equal(archivedRoster.members.filter((m) => m.phase === "archived").length, 15);

  // Verify stat-fingerprint invalidation picks up newly added swarm workers immediately on next force sync
  const extraWorkerId = agyUuid(55);
  membersDict["writer-v3"] = { conversation_id: extraWorkerId, name: "writer-v3", model: "gemini-4-neon", phase: "working" };
  await writeFile(
    join(sharedBrain, rootConv, ".system_generated", "swarm", "members.json"),
    JSON.stringify({ version: 1, members: membersDict }),
    "utf8",
  );
  const updatedSnap = await tree2.sync(archivedApi, true);
  assert.equal(updatedSnap.descendantsOf("paseo-root-1").length, 16);
  assert.ok(updatedSnap.descendantsOf("paseo-root-1").some((c) => c.title === "writer-v3"));
});
