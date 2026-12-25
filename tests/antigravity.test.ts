import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, mkdir, stat, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  antigravityReport,
  createAntigravityReport,
  readConversations,
  mergeAntigravity,
} from "../plugins/ccusage-stats/server/antigravity";
import {
  modelName,
  generationCost,
} from "../plugins/ccusage-stats/server/antigravity-prices";
import { parsePriceCatalog } from "../plugins/ccusage-stats/server/price-catalog";
import { createUsageStore } from "../plugins/ccusage-stats/server/usage-store";
import { createSessionMatcher } from "../plugins/ccusage-stats/server/sessions";
import { createReportCache } from "../plugins/ccusage-stats/server/report";
import { EMPTY_USAGE } from "../plugins/ccusage-stats/shared/usage";
function vi(value: number): Buffer {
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
function num(n: number, v: number) {
  return Buffer.concat([vi(n * 8), vi(v)]);
}
function msg(n: number, v: Buffer | string) {
  const b = Buffer.from(v);
  return Buffer.concat([vi(n * 8 + 2), vi(b.length), b]);
}
const seconds = Date.parse("2026-11-15T23:30:00Z") / 1000;

test("matches legacy and ACP Antigravity persistence to the composer pill's conversation", async () => {
  const conversationId = "b966b16a-caf4-448a-bb24-0e34956022b0";
  const persisted = { version: 1, data: { conversationId } };
  const agent = { provider: "antigravity", sessionId: `plugin:${JSON.stringify(persisted)}` };
  const acpPersistence = { version: 1, data: { sessionId: conversationId } };
  const acpAgent = { provider: "antigravity", sessionId: `plugin:${JSON.stringify(acpPersistence)}` };
  const session = {
    id: conversationId,
    agent: "antigravity",
    usage: { ...EMPTY_USAGE, inputTokens: 300, totalTokens: 300, cost: 0.00045 },
    models: [],
    lastActivity: null,
  };
  const codex = { ...session, agent: "codex", id: "2026/11/15/rollout-2026-11-15-thread" };
  const other = { ...session, agent: "claude" };
  const persistence = new Map([
    ["with-metadata", { ...agent, metadata: { pluginProviderPersistence: persisted } }],
    ["encoded-only", agent],
    ["acp-with-metadata", { ...acpAgent, sessionId: "plugin:{", metadata: { pluginProviderPersistence: acpPersistence } }],
    ["acp-encoded-only", acpAgent],
    ["native", { ...agent, nativeHandle: conversationId }],
    ["malformed", { ...agent, sessionId: "plugin:{" }],
    ["codex", { provider: "codex", sessionId: "thread" }],
  ]);
  const paseo = {
    agents: { ref: (id: string) => ({ refresh: async () => ({ agent: { persistence: persistence.get(id) } }) }) },
  } as Parameters<ReturnType<typeof createSessionMatcher>["resolve"]>[1];
  const matcher = createSessionMatcher({ sessions: async () => [other, codex, session] });

  const { sessions } = await matcher.resolve({ agentIds: [...persistence.keys()] }, paseo);
  const matches = new Map(sessions.map((match) => [match.agentId, match]));
  for (const agentId of ["with-metadata", "encoded-only", "acp-with-metadata", "acp-encoded-only", "native"]) {
    assert.deepEqual(matches.get(agentId), { status: "matched", agentId, providerSessionId: conversationId, session });
  }
  assert.deepEqual(matches.get("malformed"), { status: "unknown", agentId: "malformed" });
  assert.deepEqual(matches.get("codex"), { status: "matched", agentId: "codex", providerSessionId: "thread", session: codex });
});

function generation(
  input = 300,
  output = 10,
  cache = 50,
  ts = seconds,
  id = "gemini-pro-default",
  label = "Gemini 3.1 Pro (High)",
) {
  return msg(
    1,
    Buffer.concat([
      msg(
        4,
        Buffer.concat([
          num(1, 1667), // Model enum, excluded from input_tokens.
          num(2, input),
          num(3, output),
          num(5, cache),
        ]),
      ),
      ...(ts ? [msg(9, msg(4, num(1, ts)))] : []),
      msg(19, id),
      msg(21, label),
    ]),
  );
}
async function fixture(store = "antigravity-cli") {
  const root = await mkdtemp(path.join(os.tmpdir(), "paseo-ag-"));
  const dir = path.join(root, store, "conversations");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "session-one.db");
  const db = new DatabaseSync(file);
  db.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB); CREATE TABLE steps(idx INTEGER PRIMARY KEY, metadata BLOB);",
  );
  return {
    root,
    file,
    db,
    insert: (idx: number, b: Buffer) =>
      db.prepare("INSERT INTO gen_metadata VALUES(?,?)").run(idx, b),
    cleanup: async () => {
      db.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("reads live ACP usage from WAL without changing source files and refreshes after an append", async () => {
  const f = await fixture("antigravity-acp");
  try {
    f.insert(1, generation());
    const before = await stat(f.file);
    const walBefore = await stat(f.file + "-wal");
    const report = await antigravityReport("Asia/Tokyo", undefined, f.root);
    assert.equal(report.daily[0].period, "2026-11-16");
    assert.equal(report.weekly[0].period, "2026-11-16");
    assert.equal(report.session[0].inputTokens, 300);
    assert.equal(report.session[0].cacheReadTokens, 50);
    assert.equal(report.session[0].totalTokens, 360);
    assert.ok(Math.abs(report.daily[0].totalCost - 0.00073) < 1e-10);
    assert.equal((await stat(f.file)).mtimeMs, before.mtimeMs);
    assert.equal((await stat(f.file + "-wal")).mtimeMs, walBefore.mtimeMs);
    f.insert(2, generation());
    assert.equal(
      (await antigravityReport("Asia/Tokyo", undefined, f.root)).session[0]
        .totalTokens,
      720,
    );
    assert.equal(
      (await antigravityReport("UTC", undefined, f.root)).daily[0].period,
      "2026-11-15",
    );
  } finally {
    await f.cleanup();
  }
});

test("only refreshes the open Antigravity conversation and reuses unchanged SQLite and WAL data", async () => {
  const f = await fixture("antigravity-acp");
  const signal = new AbortController().signal;
  const reads: string[][] = [];
  const report = createAntigravityReport(undefined, (...args) => {
    reads.push(args[0]);
    return readConversations(...args);
  });
  try {
    await writeFile(path.join(path.dirname(f.file), "unrelated.db"), "invalid SQLite");
    f.insert(1, generation());
    const initial = await report.readSession("session-one", "UTC", signal, f.root);
    assert.equal(initial?.totalTokens, 360);
    assert.equal(initial?.cacheReadTokens, 50);
    assert.deepEqual(await report.readSession("session-one", "UTC", signal, f.root), initial);
    assert.deepEqual(reads, [[f.file]]);

    f.insert(2, generation(300, 10, 50, seconds + 10));
    const refreshed = await report.readSession("session-one", "UTC", signal, f.root);
    assert.equal(refreshed?.totalTokens, 720);
    assert.equal(refreshed?.cacheReadTokens, 100);
    assert.deepEqual(reads, [[f.file], [f.file]]);
  } finally {
    await f.cleanup();
  }
});

test("composer details use cached totals, read live context, and coalesce manual session refreshes", async (t) => {
  const f = await fixture("antigravity-acp");
  const original = process.env.GEMINI_DIR;
  process.env.GEMINI_DIR = f.root;
  t.after(async () => {
    if (original === undefined) delete process.env.GEMINI_DIR;
    else process.env.GEMINI_DIR = original;
    await f.cleanup();
  });
  let reportScans = 0;
  const cache = createReportCache(async () => {
    reportScans++;
    return [];
  }, path.join(f.root, "cache"));
  t.after(() => cache.stop());
  const manualReads: string[] = [];
  const read = cache.refreshSession;
  cache.refreshSession = async (id) => {
    manualReads.push(id);
    return read(id);
  };

  let used = 57_200;
  const paseo = {
    agents: {
      ref: () => ({
        refresh: async () => ({
          agent: {
            persistence: {
              provider: "antigravity",
              sessionId: 'plugin:{"version":1,"data":{"sessionId":"session-one"}}',
            },
            lastUsage: { contextWindowUsedTokens: used, contextWindowMaxTokens: 512_000 },
          },
        }),
      }),
    },
  } as Parameters<ReturnType<typeof createSessionMatcher>["detail"]>[1];
  const matcher = createSessionMatcher(cache);
  const input = { agentId: "paseo-agent" };
  f.insert(1, generation());

  const opened = await matcher.detail(input, paseo);
  assert.equal(opened.match.status, "matched");
  assert.equal(opened.match.session.usage.totalTokens, 360);
  assert.deepEqual(opened.context, { used: 57_200, limit: 512_000 });
  assert.deepEqual(manualReads, ["session-one"]);
  assert.equal(reportScans, 0);

  f.insert(2, generation(300, 10, 50, seconds + 10));
  used = 60_100;
  const manual = () => matcher.detail({ ...input, refresh: true }, paseo);
  const [first, concurrent] = await Promise.all([manual(), manual()]);
  assert.deepEqual(first.match, concurrent.match);
  assert.equal(first.match.status, "matched");
  assert.equal(first.match.session.usage.totalTokens, 720);
  assert.deepEqual(first.context, { used: 60_100, limit: 512_000 });
  assert.ok(first.usageCheckedAt);
  assert.deepEqual(manualReads, ["session-one", "session-one"]);
  const { sessions } = await matcher.resolve({ agentIds: [input.agentId] }, paseo);
  assert.deepEqual(sessions, [first.match]);
  assert.equal(manualReads.length, 2, "resolve within throttle window must not re-read");
  assert.equal(reportScans, 0);
});

test("a restored Antigravity index opens only databases whose contents or WAL changed", async () => {
  const f = await fixture();
  const zone = "Asia/Hong_Kong";
  const cache = path.join(f.root, "cache");
  const reads: string[][] = [];
  const openReport = () => createAntigravityReport(createUsageStore(zone, cache), (...args) => {
    reads.push(args[0]);
    return readConversations(...args);
  });
  try {
    f.insert(1, generation());
    const first = await openReport()(zone, undefined, f.root);
    assert.deepEqual(reads, [[f.file]]);
    const restarted = openReport();
    const warm = await restarted(zone, undefined, f.root);
    assert.deepEqual(warm, first);
    assert.equal(await restarted(zone, undefined, f.root), warm);
    assert.equal(reads.length, 1);
    f.insert(2, generation());
    const updated = await restarted(zone, undefined, f.root);
    assert.equal(updated.session[0].totalTokens, 720);
    assert.deepEqual(reads, [[f.file], [f.file]]);
  } finally {
    await f.cleanup();
  }
});

test("decodes step timestamps, skips corrupt and oversized protobuf rows, prices context tiers per call", async () => {
  const f = await fixture();
  try {
    f.insert(1, generation(300, 10, 50, 0));
    f.db
      .prepare("INSERT INTO steps VALUES(?,?)")
      .run(1, msg(1, num(1, seconds)));
    f.insert(2, generation(200101, 10, 0));
    f.insert(3, Buffer.from([0x80]));
    f.insert(4, Buffer.alloc(1048577));
    f.insert(5, generation(1, 1, 0, 0));
    const report = await antigravityReport("UTC", undefined, f.root);
    assert.equal(report.daily[0].totalTokens, 200471);
    assert.ok(
      Math.abs(
        report.daily[0].totalCost -
          (0.00073 + (200101 * 4) / 1e6 + (10 * 18) / 1e6),
      ) < 1e-10,
    );
    assert.equal(
      (await readConversations([f.file], "UTC"))[0].buckets.length,
      2,
    );
  } finally {
    await f.cleanup();
  }
});

test("prices Hydrogen for the base ID, Extra thinking, and the model label", async () => {
  const f = await fixture();
  try {
    const models = [
      { id: "gemini-4-hydrogen", label: "" },
      { id: "gemini-4-hydrogen-xhigh", label: "" },
      { id: "gemini-flash-default", label: "Gemini 4 Hydrogen (Extra)" },
    ];
    for (const [index, { id, label }] of models.entries()) {
      f.insert(
        index + 1,
        generation(100_000, 20_000, 50_000, seconds, id, label),
      );
    }

    const report = await antigravityReport("UTC", undefined, f.root);
    assert.equal(report.session[0].totalTokens, 510_000);
    assert.deepEqual(
      report.session[0].modelBreakdowns.map((model) => model.modelName),
      ["gemini-4-hydrogen"],
    );
    // 300k input, 60k output, and 150k cached tokens at the Standard rates.
    for (const rows of [
      report.daily,
      report.weekly,
      report.monthly,
      report.session,
    ]) {
      assert.ok(Math.abs(rows[0].totalCost - 0.91125) < 1e-10);
    }
  } finally {
    await f.cleanup();
  }
});

test("counts new Neon turns in an existing conversation on their own Hong Kong date", async () => {
  const f = await fixture();
  const beforeMidnight = Date.parse("2026-11-19T15:45:00Z") / 1000;
  const afterMidnight = Date.parse("2026-11-19T16:15:00Z") / 1000;
  try {
    f.insert(1, generation(100_000, 20_000, 50_000, beforeMidnight, "gemini-4-neon", ""));
    const before = await antigravityReport("Asia/Hong_Kong", undefined, f.root);
    assert.deepEqual(before.daily.map((row) => row.period), ["2026-11-19"]);

    const call = generation(100_000, 20_000, 50_000, 0, "gemini-4-neon-xhigh", "Gemini 4 Neon (Extra)");
    f.insert(2, Buffer.concat([call, num(2, 41)]));
    f.insert(3, Buffer.concat([call, msg(2, Buffer.concat([vi(50), vi(52)]))]));
    const step = f.db.prepare("INSERT INTO steps VALUES(?,?)");
    step.run(2, msg(1, num(1, beforeMidnight)));
    step.run(41, Buffer.concat([msg(1, num(1, beforeMidnight)), msg(8, num(1, afterMidnight))]));
    step.run(52, msg(8, num(1, afterMidnight + 60)));

    const after = await antigravityReport("Asia/Hong_Kong", undefined, f.root);
    const today = after.daily.find((row) => row.period === "2026-11-20");
    assert.equal(after.daily.find((row) => row.period === "2026-11-19")?.totalTokens, 170_000);
    assert.equal(today?.totalTokens, 340_000);
    assert.ok(today && Math.abs(today.totalCost - 1.215) < 1e-10);
    assert.deepEqual(today?.modelBreakdowns.map((model) => model.modelName), ["gemini-4-neon"]);
    assert.equal(after.session[0].period, before.session[0].period);
    assert.equal(after.session[0].totalTokens, 510_000);
    assert.equal(after.session[0].metadata?.lastActivity, "2026-11-19T16:16:00.000Z");
  } finally {
    await f.cleanup();
  }
});

test("prices a new Antigravity model when the catalog publishes it", async () => {
  const f = await fixture();
  try {
    const id = "gemini-9-fixture";
    f.insert(1, generation(100_000, 1_000, 30_000, seconds, id, ""));
    assert.equal((await antigravityReport("UTC", undefined, f.root)).daily[0].totalCost, 0);
    const catalog = parsePriceCatalog({
      google: { models: { [id]: { cost: {
        input: 2, output: 4, cache_read: 0.2,
        tiers: [{ input: 3, output: 7, cache_read: 0.3, tier: { type: "context", size: 128_000 } }],
      } } } },
    });
    const updated = await antigravityReport("UTC", undefined, f.root, catalog);
    assert.equal(updated.session[0].totalTokens, 131_000);
    assert.ok(Math.abs(updated.daily[0].totalCost - 0.316) < 1e-10);
  } finally {
    await f.cleanup();
  }
});

test("deduplicates mirrored surfaces, excludes backups and replaces native ccusage Antigravity totals", async () => {
  const f = await fixture();
  try {
    f.insert(1, generation());
    const backup = path.join(f.root, "antigravity-backup", "conversations");
    await mkdir(backup, { recursive: true });
    const backupDb = new DatabaseSync(path.join(backup, "extra.db"));
    backupDb.exec("CREATE TABLE gen_metadata(idx INTEGER, data BLOB)");
    backupDb
      .prepare("INSERT INTO gen_metadata VALUES(?,?)")
      .run(1, generation(999999));
    backupDb.close();
    const app = path.join(f.root, "antigravity", "conversations");
    await mkdir(app, { recursive: true });
    const mirror = new DatabaseSync(path.join(app, "session-one.db"));
    mirror.exec("CREATE TABLE gen_metadata(idx INTEGER, data BLOB)");
    mirror.prepare("INSERT INTO gen_metadata VALUES(?,?)").run(1, generation());
    mirror.close();
    const ag = await antigravityReport("UTC", undefined, f.root);
    assert.equal(ag.session.length, 1);
    const native = { ...ag.daily[0], agent: "antigravity", totalTokens: 999 };
    const claude = { ...ag.daily[0], agent: "claude" };
    const raw = {
      daily: [{ ...ag.daily[0], agents: [native, claude] }],
      weekly: [],
      monthly: [],
      session: [native],
    };
    const merged = mergeAntigravity(raw, ag);
    assert.equal(merged.daily[0].totalTokens, 720);
    assert.equal(merged.daily[0].agents?.length, 2);
    assert.equal(merged.session.length, 1);
  } finally {
    await f.cleanup();
  }
});

test("resolves served model labels and official price boundaries", () => {
  assert.equal(
    modelName("gemini-pro-default", "Gemini 3.1 Pro (High)"),
    "gemini-3.1-pro",
  );
  assert.equal(
    modelName("internal-model-a", "Claude Opus 4.6 (Thinking)"),
    "claude-opus-4-6",
  );
  assert.equal(
    modelName("claude-sonnet-4-5-20250929", ""),
    "claude-sonnet-4-5",
  );
  assert.equal(
    generationCost("claude-opus-4-6", 1e6, 1e6, 1e6, 0, "2026-11-17"),
    30.5,
  );
  assert.equal(
    generationCost("gemini-4-carbon", 1e6, 1e6, 1e6, 0, "2026-11-30"),
    12.1,
  );
  assert.equal(
    generationCost("gemini-4-carbon", 1e6, 1e6, 1e6, 0, "2026-12-01"),
    24.2,
  );
  assert.equal(
    generationCost("gemini-3.8-flash", 1e6, 1e6, 1e6, 0, "2026-12-31"),
    4.575,
  );
  assert.equal(
    generationCost("gemini-3.8-flash", 1e6, 1e6, 1e6, 0, "2027-01-01"),
    9.15,
  );
  assert.equal(
    generationCost("claude-haiku-5-5", 100001, 100, 0, 100001, "2026-11-17"),
    0.0502505,
  );
});

test("reads measured thinking spans and service tier once from linked AGY planner steps", async () => {
  const f = await fixture();
  try {
    f.db.exec("ALTER TABLE steps ADD COLUMN step_type INTEGER; ALTER TABLE steps ADD COLUMN status INTEGER;");
    const metadata = Buffer.concat([msg(1, num(1, seconds)), msg(7, num(1, seconds + 2)),
      msg(9, Buffer.concat([num(3, 100), num(9, 60), msg(13, "priority")]))]);
    f.db.prepare("INSERT INTO steps(idx,metadata,step_type,status) VALUES(?,?,15,3)").run(7, metadata);
    f.db.prepare("INSERT INTO steps(idx,metadata,step_type,status) VALUES(?,?,15,8)").run(8, metadata);
    const record = Buffer.concat([generation(), msg(2, Buffer.concat([vi(7), vi(8)]))]);
    f.insert(0, record);
    f.insert(1, record);
    const [db] = await readConversations([f.file], "UTC");
    const [sample] = db.buckets;
    assert.equal(sample.thinkingSamples, 1);
    assert.equal(sample.thinkingTokens, 60);
    assert.equal(sample.thinkingMs, 2000);
    assert.equal(sample.tier, "priority");
  } finally { await f.cleanup(); }
});

test("reads a provider-private child's phase before its first billing record and respects executor termination", async () => {
  const f = await fixture();
  try {
    f.db.exec("DROP TABLE gen_metadata; ALTER TABLE steps ADD COLUMN step_type INTEGER; ALTER TABLE steps ADD COLUMN status INTEGER; CREATE TABLE trajectory_metadata_blob(data BLOB); CREATE TABLE executor_metadata(idx INTEGER,data BLOB);");
    const parent = "70707070-1234-4321-beef-708090a0b0c0";
    f.db.prepare("INSERT INTO trajectory_metadata_blob VALUES(?)").run(msg(5, parent));
    f.db.prepare("INSERT INTO steps(idx,metadata,step_type,status) VALUES(?,?,21,2)").run(8, msg(1, num(1, seconds)));
    const read = async () => (await readConversations([f.file], "UTC"))[0].activity;
    assert.equal((await read())?.parent, parent);
    assert.equal((await read())?.phase, "tool");
    f.db.exec("UPDATE steps SET step_type=15");
    assert.equal((await read())?.phase, "generating");
    f.db.prepare("INSERT INTO executor_metadata VALUES(1,?)").run(Buffer.concat([num(1, 1), num(3, 8)]));
    assert.equal((await read())?.phase, "idle");
  } finally { await f.cleanup(); }
});

test("Orchestrator charges each response to its served planner or worker and retains model changes", async (t) => {
  const f = await fixture();
  const original = process.env.GEMINI_DIR;
  process.env.GEMINI_DIR = f.root;
  t.after(async () => {
    if (original === undefined) delete process.env.GEMINI_DIR;
    else process.env.GEMINI_DIR = original;
    await f.cleanup();
  });
  const variants = [
    ["gemini-pro-orchestrator-neon", "Orchestrator (Neon)", "gemini-4-neon"],
    ["gemini-flash-worker-agy", "Gemini 4 Hydrogen (Orchestrator)", "gemini-4-hydrogen"],
    ["model_placeholder_m668", "Orchestrator (Argon)", "gemini-4-argon"],
    ["claude-opus-4-6", "Orchestrator (Neon)", "claude-opus-4-6"],
  ];
  const at = Date.parse("2026-12-03T12:00:00Z") / 1000;
  for (const [index, [id, label]] of variants.entries()) {
    f.insert(index, generation(1000, 100, 200, at + index, id, label));
  }
  const source = createAntigravityReport();
  const raw = await source("UTC", undefined, f.root);
  const session = raw.session[0];
  assert.equal(session.inputTokens, 4000); // Model enum 1667 never enters this sum.
  assert.equal(session.totalTokens, 5200);
  assert.deepEqual(session.modelBreakdowns.map(m => m.modelName), variants.map(v => v[2]));
  assert.ok(Math.abs(session.totalCost - (0.00453 + 0.002265 + 0.00604 + 0.0076)) < 1e-10);
  const samples = await source.observations("UTC", new AbortController().signal, new Map());
  assert.deepEqual(samples.map(s => s.model), variants.map(v => v[2]));
  assert.deepEqual(samples.map(s => s.sourceModel), variants.map(v => v[2]));

  const cache = createReportCache(async () => [], path.join(f.root, "usage-cache"));
  t.after(() => cache.stop());
  const opened = await cache.refreshSession("session-one");
  assert.equal(opened?.usage.totalTokens, 5200);
  assert.deepEqual(new Set(opened?.models.map(m => m.model)), new Set(variants.map(v => v[2])));
});

test("large prompts preserve model and usage, and response IDs join nonmatching indexes exactly once", async () => {
  const f = await fixture();
  try {
    const at = seconds + 60;
    const chat = Buffer.concat([
      msg(1, Buffer.alloc(2 * 1024 * 1024, 120)),
      ...Array.from({ length: 600 }, () => msg(2, "(prior message omitted)")),
      msg(4, Buffer.concat([num(1, 1669), num(2, 2000), num(3, 300), num(5, 700), msg(11, "worker-response")])),
      msg(11, num(1, 2)), msg(12, num(1, 3)),
      msg(19, "gemini-flash-worker-agy"), msg(21, "Gemini 4 Hydrogen (Orchestrator)"),
    ]);
    // Modern AGY omits chat_start_metadata. The generation index is not a step index.
    const metadata = Buffer.concat([msg(1, num(1, at)), msg(9, msg(11, "worker-response"))]);
    f.db.prepare("INSERT INTO steps VALUES(?,?)").run(42, metadata);
    const data = msg(1, chat);
    f.insert(7, data);
    f.insert(8, data);
    const source = createAntigravityReport();
    const raw = await source("UTC", undefined, f.root);
    assert.equal(raw.session[0].totalTokens, 3000);
    assert.equal(raw.session[0].metadata?.lastActivity, new Date(at * 1000).toISOString());
    assert.equal(raw.session[0].modelBreakdowns[0].modelName, "gemini-4-hydrogen");
    const [read] = await readConversations([f.file], "UTC");
    assert.equal(read.buckets[0].requests, 1);
    assert.equal(read.buckets[0].firstSeconds, 2);
    assert.equal(read.buckets[0].decodeSeconds, 3);

    // A later generation can link by generation index instead of a response ID.
    f.db.prepare("INSERT INTO steps VALUES(?,?)").run(70, Buffer.concat([
      msg(1, num(1, at + 1)), msg(20, num(3, 9)),
    ]));
    f.insert(9, generation(1000, 100, 200, 0, "gemini-pro-orchestrator", "Orchestrator (Carbon)"));
    const updated = await source("UTC", undefined, f.root);
    assert.equal(updated.session[0].totalTokens, 4300);
    assert.deepEqual(updated.session[0].modelBreakdowns.map(m => m.modelName), ["gemini-4-hydrogen", "gemini-4-carbon"]);
  } finally { await f.cleanup(); }
});

test("unresolved routing records retain measured tokens with an unknown price", async (t) => {
  const f = await fixture();
  const original = process.env.GEMINI_DIR;
  process.env.GEMINI_DIR = f.root;
  t.after(async () => {
    if (original === undefined) delete process.env.GEMINI_DIR;
    else process.env.GEMINI_DIR = original;
    await f.cleanup();
  });
  f.insert(0, generation(1234, 12, 34, seconds, "gemini-default", "Orchestrator"));
  const cache = createReportCache(async () => [], path.join(f.root, "usage-cache"));
  t.after(() => cache.stop());
  const session = await cache.refreshSession("session-one");
  assert.equal(session?.usage.totalTokens, 1280);
  assert.equal(session?.usage.cost, null);
  assert.equal(session?.models[0].usage.cost, null);
  assert.equal(modelName("gemini-5-future", "Gemini 4 Neon"), "gemini-4-neon");
  assert.equal(modelName("", "Orchestrator (Carbon)"), "gemini-4-carbon");
});

test("model normalization repeatedly strips permuted modifiers and recognizes Hydrogen labels", async () => {
  const { normalizeModel } = await import("../plugins/ccusage-stats/server/model-normalize");
  const { modelName } = await import("../plugins/ccusage-stats/server/antigravity-prices");
  for (const suffix of ["-trial", "-exp", "-exp-1205", "-preview-12-05-high-trial-fast-20261205", "-beta-build-latest-exp-12-05"]) {
    assert.equal(normalizeModel("google/gemini-4-argon" + suffix), "gemini-4-argon");
    assert.equal(modelName("google/gemini-4-argon" + suffix, ""), "gemini-4-argon");
  }
  assert.equal(modelName("gemini-unpriced-trial", "Orchestrator (Hydrogen)"), "gemini-4-hydrogen");
});
