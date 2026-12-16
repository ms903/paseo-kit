import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, rename, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readCodexRequests } from "../plugins/ccusage-stats/server/request-codex";
import { readGrokRequests } from "../plugins/ccusage-stats/server/request-grok";
import { readAgyRequests, discoverRequestSources } from "../plugins/ccusage-stats/server/request-sources";
import { bindingKey, createRequestIndex, requestCost } from "../plugins/ccusage-stats/server/requests";
import { record } from "../plugins/ccusage-stats/server/request-record";
import { annotateCacheAnomalies, cacheHit, requestSpeed } from "../plugins/ccusage-stats/shared/request-metrics";
import { requestFilters, requestPage } from "../plugins/ccusage-stats/shared/requests";
import { parsePriceCatalog, EMPTY_CATALOG } from "../plugins/ccusage-stats/server/price-catalog";

const now = Date.now(), session = "10000000-0000-4000-8000-000000000001";
const signal = () => new AbortController().signal;
const jsonl = (rows: unknown[]) => rows.map(row => JSON.stringify(row)).join("\n") + "\n";
async function scratch() { return mkdtemp(join(tmpdir(), "kit-request-records-")); }
const tokens = (input: number, cached: number, output: number) => ({ input_tokens: input, cached_input_tokens: cached, output_tokens: output });

test("Codex requests use per-call counters, deduplicate response mirrors, and preserve model and service changes", async () => {
  const root = await scratch(), file = join(root, `rollout-test-${session}.jsonl`);
  const at = (offset: number) => new Date(now + offset).toISOString();
  try {
    await writeFile(file, jsonl([
      { type: "session_meta", timestamp: at(-10000), payload: { id: session } },
      { type: "turn_context", payload: { model: "gpt-6.2-astra", effort: "high" } },
      { type: "event_msg", payload: { type: "thread_settings_applied", thread_settings: { service_tier: "fast" } } },
      { type: "token_usage_record", timestamp: at(-8000), payload: { response_id: "r1", model: "gpt-6.2-astra", usage: tokens(1000, 800, 100),
        timings: { ttft_ms: 2000, streaming_ms: 5000, duration_ms: 7000 } } },
      { type: "event_msg", timestamp: at(-7990), payload: { type: "token_count", info: { last_token_usage: tokens(1000, 800, 100), total_token_usage: tokens(1000, 800, 100) } } },
      // A genuinely separate request can have exactly the same token counts.
      { type: "event_msg", timestamp: at(-7000), payload: { type: "token_count", info: { last_token_usage: tokens(1000, 800, 100), total_token_usage: tokens(2000, 1600, 200) } } },
      { type: "event_msg", timestamp: at(-7000), payload: { type: "token_count", info: { last_token_usage: tokens(1000, 800, 100), total_token_usage: tokens(2000, 1600, 200) } } },
      { type: "turn_context", payload: { model: "gpt-6.2-sol", effort: "low" } },
      { type: "token_usage_record", timestamp: at(-6000), payload: { response_id: "compact-1", usage: tokens(2000, 100, 50) } },
      { type: "compacted", timestamp: at(-5990), payload: { compaction_response_id: "compact-1" } },
      { type: "event_msg", timestamp: at(-5000), payload: { type: "error", message: "HTTP 429 api_key?token=secret Bearer opaque-token" } },
    ]));
    const { rows } = await readCodexRequests(file, now - 20000, signal());
    const calls = rows.filter(row => row.kind === "request" && row.status !== "error");
    assert.equal(calls.length, 2);
    assert.equal(calls[0].session, session);
    assert.equal(calls[0].model, "gpt-6.2-astra");
    assert.equal(calls[0].tier, "fast");
    assert.deepEqual(calls.map(row => [row.input, row.cached, row.output]), [[200, 800, 100], [200, 800, 100]]);
    assert.equal(calls[0].ttftMs, 2000);
    assert.equal(calls[0].at, now - 8000);
    assert.equal(calls[0].modelBasis, "response");
    assert.equal(requestSpeed(calls[0]).speed, 20);
    assert.equal(calls[1].ttftMs, null);
    assert.equal(requestSpeed(calls[1]).speed, null);
    assert.equal(rows.filter(row => row.kind === "compaction").length, 1);
    assert.equal(rows.find(row => row.kind === "compaction")?.model, "gpt-6.2-sol");
    assert.doesNotMatch(rows.find(row => row.status === "error")!.error!, /secret|opaque-token/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Codex forks exclude inherited history and oversized prompt lines do not hide later usage", async () => {
  const root = await scratch(), file = join(root, "rollout-fork.jsonl");
  try {
    const old = { type: "event_msg", timestamp: new Date(now - 2000).toISOString(), payload: { type: "token_count", info: { total_token_usage: tokens(5000, 4000, 200) } } };
    const next = { type: "event_msg", timestamp: new Date(now + 1000).toISOString(), payload: { type: "token_count", info: { total_token_usage: tokens(5100, 4050, 220) } } };
    await writeFile(file, jsonl([{ type: "session_meta", timestamp: new Date(now).toISOString(), payload: { id: session, forked_from_id: "parent" } },
      { type: "turn_context", payload: { model: "gpt-6.2-sol" } }, old]) + JSON.stringify({ prompt: "x".repeat(1024 * 1024 + 1) }) + "\n" + jsonl([next]));
    const result = await readCodexRequests(file, now - 5000, signal());
    assert.equal(result.skipped, 1);
    assert.equal(result.rows.length, 1);
    assert.deepEqual([result.rows[0].input, result.rows[0].cached, result.rows[0].output], [50, 50, 20]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Grok rows retain per-model turn granularity, invoice ticks, observed timings and input/cache splitting", async () => {
  const root = await scratch(), file = join(root, "updates.jsonl");
  const event = (name: string, at: number, body = {}, id = name) => ({ timestamp: at / 1000, params: { sessionId: session,
    update: { sessionUpdate: name, ...body }, _meta: { agentTimestampMs: at, eventId: id } } });
  try {
    const complete = event("turn_completed", now, { usage: { inputTokens: 999999, modelUsage: {
      "grok-4.5-build": { inputTokens: 1000, cachedReadTokens: 600, cacheCreationTokens: 100, outputTokens: 200, reasoningTokens: 100, costUsdTicks: "2500000000" },
      "grok-4.5-fast": { inputTokens: 20, cachedReadTokens: 999, outputTokens: 30 },
    } } });
    await writeFile(file, jsonl([event("turn_started", now - 10000), event("agent_message_chunk", now - 8000, { content: { text: "private reply" } }),
      complete, complete, event("turn_error", now + 1000, { error: { message: "network timeout" } })]));
    const { rows } = await readGrokRequests(file, now - 20000, signal());
    assert.equal(rows.length, 3);
    const row = rows.find(row => row.model === "grok-4.5-build")!;
    assert.deepEqual([row.input, row.cached, row.cacheWrite, row.output], [300, 600, 100, 200]);
    assert.equal(row.recordedCost, 0.25);
    assert.equal(row.kind, "turn");
    assert.equal(row.ttftMs, 2000);
    assert.equal(row.decodeMs, null);
    assert.deepEqual(requestSpeed(row), { speed: 20, speedBasis: "turn" });
    assert.equal(cacheHit(row), 60);
    assert.doesNotMatch(JSON.stringify(rows), /private reply|999999/);
    assert.equal(rows.find(row => row.model === "grok-4.5-fast")?.input, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("cache alerts respect cold starts, model/account boundaries, compaction, gaps, and context shrinkage", () => {
  const sample = (id: string, at: number, input: number, cached: number, patch = {}) => record("codex", session, id, at,
    { model: "gpt-6.2-sol", modelBasis: "response", input, cached, cacheWrite: 0, output: 100, ...patch });
  const warm = sample("warm", now, 10000, 90000), clear = sample("clear", now + 1000, 100000, 0);
  const missed = sample("missed", now + 2000, 100000, 0);
  assert.deepEqual([...annotateCacheAnomalies([warm, clear, missed]).values()].map(value => value.kind), ["cleared", "missed"]);
  assert.equal(annotateCacheAnomalies([sample("cold", now - 2000, 100000, 0), sample("cold2", now - 1000, 100000, 0), warm]).size, 0);
  for (const patch of [{ account: "other" }, { model: "other" }, { effort: "xhigh" }, { provider: "grok" }, { session: "other" },
    { at: now + 180001 }, { input: 20000 }]) {
    assert.equal(annotateCacheAnomalies([warm, { ...clear, ...patch }]).size, 0);
  }
  assert.equal(annotateCacheAnomalies([warm, record("codex", session, "compact", now + 500, { kind: "compaction" }), clear, missed]).size, 0);
  assert.equal(annotateCacheAnomalies([warm, { ...clear, input: null, cached: null }]).size, 0);
  assert.equal(annotateCacheAnomalies([warm, { ...clear, status: "error" }]).size, 0);
  assert.equal(annotateCacheAnomalies([{ ...warm, model: null }, { ...clear, model: null }]).size, 0);
  assert.equal(requestSpeed({ ...warm, output: 1000, decodeMs: 100, ttftMs: 19900, durationMs: 20000 }).speedBasis, "whole");
  assert.equal(requestSpeed({ ...warm, output: 1000, decodeMs: 10000, ttftMs: 10000, durationMs: 20000 }).speed, 100);
});

function vi(v: number) { const bytes: number[] = []; do { bytes.push((v % 128) | (v >= 128 ? 128 : 0)); v = Math.floor(v / 128); } while (v); return Buffer.from(bytes); }
const num = (tag: number, v: number) => Buffer.concat([vi(tag * 8), vi(v)]);
const msg = (tag: number, value: Buffer | string) => { const data = Buffer.from(value); return Buffer.concat([vi(tag * 8 + 2), vi(data.length), data]); };

test("Antigravity request reads preserve response models and WAL, include native errors, and distinguish title checkpoints", async () => {
  const root = await scratch(), file = join(root, session + ".db");
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY,data BLOB); CREATE TABLE steps(idx INTEGER PRIMARY KEY,step_type INTEGER,status INTEGER,metadata BLOB,step_payload BLOB)");
  try {
    const stamp = msg(9, msg(4, num(1, Math.floor(now / 1000))));
    const generation = Buffer.concat([msg(1, Buffer.concat([stamp, msg(4, Buffer.concat([num(2, 200), num(3, 1000), num(5, 8000), msg(11, "r1")])),
      msg(11, num(1, 2)), msg(12, num(1, 5)), msg(19, "gemini-flash-worker-agy"), msg(21, "Gemini 4 Hydrogen (High)")]))]);
    db.prepare("INSERT INTO gen_metadata VALUES(?,?)").run(0, generation);
    db.prepare("INSERT INTO gen_metadata VALUES(?,?)").run(1, generation);
    db.prepare("INSERT INTO gen_metadata VALUES(?,?)").run(2, Buffer.concat([msg(1, Buffer.concat([stamp, msg(19, "gemini-4-neon")])), msg(5, "rate limited")]));
    const metadata = msg(1, num(1, Math.floor(now / 1000) - 1));
    db.prepare("INSERT INTO steps VALUES(?,?,?,?,?)").run(3, 23, 3, metadata, msg(30, msg(4, "title")));
    db.prepare("INSERT INTO steps VALUES(?,?,?,?,?)").run(4, 23, 3, metadata, msg(30, msg(5, "private summary")));
    const before = await readFile(file);
    const result = await readAgyRequests(file, now - 10000, signal());
    const call = result.rows.find(row => row.kind === "request" && row.status === "success")!;
    assert.equal(result.rows.length, 3);
    assert.equal(call.model, "gemini-4-hydrogen");
    assert.deepEqual([call.input, call.cached, call.output, call.ttftMs, call.decodeMs], [200, 8000, 1000, 2000, 5000]);
    assert.equal(result.rows.filter(row => row.kind === "compaction").length, 1);
    assert.equal(result.rows.find(row => row.status === "error")?.input, null);
    assert.deepEqual(await readFile(file), before);
    assert.doesNotMatch(JSON.stringify(result.rows), /private summary|title/);
  } finally { db.close(); await rm(root, { recursive: true, force: true }); }
});

test("the persisted request index paginates and filters after anomaly detection, reuses fingerprints, and reprices rows", async () => {
  const root = await scratch();
  const source = { file: join(root, "rollout.jsonl"), provider: "codex" as const, signature: "one" };
  let reads = 0;
  const rows = Array.from({ length: 82 }, (_, index) => record("codex", session, String(index), now - (82 - index) * 1000,
    { model: "gpt-6.2-sol", modelBasis: "response", input: index === 42 ? 100000 : 10000, cached: index === 42 ? 0 : 90000, cacheWrite: 0, output: 100 }));
  const options = { directory: root, now: () => now, discover: async () => ({ sources: [source], skipped: 0 }),
    read: async () => { reads++; return { rows, skipped: 0 }; } };
  let index = createRequestIndex(options);
  const filters = requestFilters.parse({ range: "7d", provider: "codex" });
  try {
    await index.refresh();
    const page = await index.query(filters);
    requestPage.parse(page);
    assert.equal(page.total, 82);
    assert.equal(page.rows.length, 40);
    assert.equal((await index.query({ ...filters, offset: 40 })).rows.length, 40);
    const anomalies = await index.query({ ...filters, result: "cache" });
    assert.equal(anomalies.rows.length, 1);
    assert.equal(anomalies.rows[0].anomaly?.kind, "cleared");
    assert.equal((await index.query({ ...filters, provider: "grok" })).total, 0);
    const bindings = new Map([[bindingKey("codex", session), { id: "paseo-agent", title: "Important project" }]]);
    const searched = await index.query({ ...filters, search: "Important" }, bindings);
    assert.equal(searched.total, 82);
    assert.equal(searched.rows[0].agentId, "paseo-agent");
    assert.equal(searched.rows[0].costKind, "estimated");
    await index.refresh();
    assert.equal(reads, 1);
    await index.stop();
    index = createRequestIndex(options);
    await index.refresh();
    assert.equal(reads, 1);
    assert.equal((await index.query(filters)).total, 82);
    const grok = record("grok", "grok", "g1", now, { recordedCost: 0.25 });
    assert.deepEqual(requestCost(grok, EMPTY_CATALOG, {}), { cost: 0.25, costKind: "recorded" });
    const catalog = parsePriceCatalog({ xai: { models: { "grok-4.5": { cost: { input: 1, output: 2 } } } } });
    const estimated = requestCost({ ...grok, model: "grok-4.5-build", input: 1000, cached: 0, cacheWrite: 0, output: 100, recordedCost: null }, catalog, {});
    assert.equal(estimated.cost, 0.0012);
  } finally { await index.stop(); await rm(root, { recursive: true, force: true }); }
});

test("a cold query never reports a finished empty snapshot after indexing completes during price loading", async () => {
  const root = await scratch();
  const index = createRequestIndex({ directory: root, now: () => now,
    catalog: async () => { await new Promise(resolve => setTimeout(resolve, 50)); return EMPTY_CATALOG; },
    discover: async () => ({ sources: [{ file: "cold", signature: "one", provider: "codex" }], skipped: 0 }),
    read: async () => ({ rows: [record("codex", session, "one", now)], skipped: 0 }),
  });
  try {
    const first = await index.query(requestFilters.parse({ range: "24h" }));
    assert.ok(first.indexing || first.total === 1);
    await index.refresh();
    assert.equal((await index.query(requestFilters.parse({ range: "24h" }))).total, 1);
  } finally { await index.stop(); await rm(root, { recursive: true, force: true }); }
});

test("request records survive mirror removal, incomplete scans and reopening without retaining removed mirror-only rows", async () => {
  const root = await scratch(), shared = record("grok", session, "shared", now),
    own = record("grok", session, "own", now - 1000), mirrorOnly = record("grok", session, "mirror-only", now - 2000);
  const primary = { file: "primary", provider: "grok" as const, signature: "one" },
    mirror = { file: "mirror", provider: "grok" as const, signature: "one" };
  let sources = [primary, mirror], incomplete = false;
  const options = { directory: root, now: () => now, discover: async () => ({ sources, skipped: 0 }),
    read: async (source: typeof primary) => incomplete ? { rows: [], skipped: 1 } :
      { rows: source.file === "primary" ? [shared, own] : [shared, mirrorOnly], skipped: 0 } };
  let index = createRequestIndex(options);
  const filters = requestFilters.parse({ range: "24h" });
  try {
    await index.refresh(); assert.equal((await index.query(filters)).total, 3);
    sources = [primary];
    await index.refresh(); assert.equal((await index.query(filters)).total, 2);
    await index.stop(); index = createRequestIndex(options);
    await index.refresh(); assert.equal((await index.query(filters)).total, 2);
    incomplete = true; primary.signature = "two";
    await index.refresh();
    const stale = await index.query(filters);
    assert.equal(stale.total, 2); assert.equal(stale.skipped, 1);
    incomplete = false; sources = [];
    await index.refresh(); assert.equal((await index.query(filters)).total, 0);
  } finally { await index.stop(); await rm(root, { recursive: true, force: true }); }
});

test("native discovery indexes all three providers, deduplicates Grok mirrors, and preserves account-switch boundaries", async () => {
  const root = await scratch();
  const previous = Object.fromEntries(["CODEX_HOME", "GROK_HOME", "GEMINI_DIR", "PASEO_HOME"].map(key => [key, process.env[key]]));
  Object.assign(process.env, { CODEX_HOME: join(root, "codex"), GROK_HOME: join(root, "grok"), GEMINI_DIR: join(root, "gemini"), PASEO_HOME: join(root, "daemon") });
  const codex = join(root, "codex", "sessions", "2026", "12", "05", `rollout-test-${session}.jsonl`);
  const grok = join(root, "grok", "sessions", "project", session, "updates.jsonl");
  const agy = join(root, "gemini", "antigravity-cli", "conversations", session + ".db");
  const data = join(root, "daemon", "plugin-data", "antigravity-accounts");
  for (const file of [codex, grok, agy, join(data, "kit-state.json")]) await mkdir(dirname(file), { recursive: true });
  const db = new DatabaseSync(agy);
  db.exec("CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY,data BLOB)");
  const generation = (at: number, input: number, cache: number, response: string) => msg(1, Buffer.concat([
    msg(9, msg(4, num(1, Math.floor(at / 1000)))), msg(4, Buffer.concat([num(2, input), num(3, 100), num(5, cache), msg(11, response)])),
    msg(19, "gemini-4-carbon"), msg(21, "Gemini 4 Carbon (High)"),
  ]));
  const index = createRequestIndex({ directory: join(root, "index"), now: () => now });
  try {
    await writeFile(codex, jsonl([{ type: "session_meta", payload: { id: session } }, { type: "turn_context", payload: { model: "gpt-6.2-sol" } },
      { type: "event_msg", timestamp: new Date(now - 1000).toISOString(), payload: { type: "token_count", info: { last_token_usage: tokens(1000, 800, 100) } } }]));
    const event = { timestamp: now / 1000, params: { sessionId: session, _meta: { eventId: "g1", agentTimestampMs: now },
      update: { sessionUpdate: "turn_completed", usage: { modelUsage: { "grok-4.5-build": { inputTokens: 1000, outputTokens: 100, cachedReadTokens: 900, costUsdTicks: 500000000 } } } } } };
    await writeFile(grok, jsonl([event]));
    const mirror = join(root, "grok", "sessions", "mirror", session, "updates.jsonl");
    await mkdir(dirname(mirror), { recursive: true }); await writeFile(mirror, jsonl([event]));
    await symlink(join(root, "grok"), join(root, "codex", "sessions", "outside"));
    db.prepare("INSERT INTO gen_metadata VALUES(?,?)").run(0, generation(now - 10000, 10000, 90000, "a1"));
    db.prepare("INSERT INTO gen_metadata VALUES(?,?)").run(1, generation(now - 1000, 100000, 0, "a2"));
    await writeFile(join(data, "kit-attribution.json"), JSON.stringify({ [session]: [
      { accountId: "a01234567", since: 0 }, { accountId: "a12345678", since: now - 5000 },
    ] }));
    await writeFile(join(data, "kit-state.json"), JSON.stringify({ accounts: [{ id: "a01234567", label: "Primary" }, { id: "a12345678", label: "Backup" }] }));
    const discovery = await discoverRequestSources(now, signal());
    assert.equal(discovery.sources.length, 4);
    await index.refresh();
    const filters = requestFilters.parse({ range: "24h" });
    const all = await index.query(filters);
    assert.deepEqual(all.providers, ["antigravity", "codex", "grok"]);
    assert.equal(all.sessions.length, 3);
    assert.equal(all.total, 4);
    assert.equal((await index.query({ ...filters, provider: "grok" })).rows[0].recordedCost, 0.05);
    const agyRows = (await index.query({ ...filters, provider: "antigravity" })).rows;
    assert.deepEqual(agyRows.map(row => row.accountLabel), ["Backup", "Primary"]);
    assert.equal(agyRows.some(row => row.anomaly), false);
    assert.equal((await index.query({ ...filters, account: "a12345678" })).total, 1);
    const bindings = new Map([[bindingKey("codex", session), { id: "codex-agent", title: "Unique Codex title" }]]);
    assert.equal((await index.query({ ...filters, search: "Unique Codex title" }, bindings)).total, 1);
    // A newly added source gets indexed; an unchanged one never duplicates its requests.
    await index.refresh(); assert.equal((await index.query(filters)).total, 4);
  } finally {
    await index.stop(); db.close();
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await rm(root, { recursive: true, force: true });
  }
});

test("same-time compactions clear every account's baseline before requests", () => {
  const warm = record("codex", session, "warm", now - 1000, { account: "a", model: "m", input: 10000, cached: 90000, cacheWrite: 0 });
  const clear = { ...warm, id: "a", at: now, input: 100000, cached: 0 };
  const compact = { ...warm, id: "z", at: now, account: "b", kind: "compaction" as const };
  assert.equal(annotateCacheAnomalies([warm, clear, compact]).size, 0);
});

test("Grok preserves zero bills and integer ticks beyond safe integer precision", async t => {
  const root = await scratch(), file = join(root, "updates.jsonl");
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(file, jsonl([0, "0", "9007199254740993"].map((costUsdTicks, i) => ({ params: {
    _meta: { agentTimestampMs: now + i, eventId: String(i) }, update: { sessionUpdate: "turn_completed",
      usage: { inputTokens: 100, outputTokens: 10, costUsdTicks } },
  } }))));
  const { rows } = await readGrokRequests(file, 0, signal());
  assert.deepEqual(rows.map(row => row.recordedCost), [0, 0, 900719.9254740993]);
});

test("Codex leaf identity, fork baseline, direct mirrors, counter resets and null tier", async t => {
  const root = await scratch(), file = join(root, `rollout-${session}.jsonl`);
  t.after(() => rm(root, { recursive: true, force: true }));
  const event = (total: number, offset: number) => ({ type: "event_msg", timestamp: now + offset,
    payload: { type: "token_count", info: { total_token_usage: tokens(total, 0, total) } } });
  await writeFile(file, jsonl([
    { type: "session_meta", payload: { id: "ancestor", forked_from_id: "older" } },
    event(1000, -100),
    { type: "event_msg", payload: { type: "thread_settings_applied", thread_settings: { service_tier: "fast" } } },
    { type: "token_usage_record", timestamp: now, payload: { response_id: "r", usage: tokens(100, 0, 100) } },
    event(1100, 1),
    { type: "event_msg", payload: { type: "thread_settings_applied", thread_settings: { service_tier: null } } },
    event(10, 2), event(30, 3),
  ]));
  const { rows } = await readCodexRequests(file, 0, signal());
  assert.deepEqual(rows.map(row => [row.session, row.input, row.output, row.tier]), [
    [session, 100, 100, "fast"], [session, 10, 10, null], [session, 20, 20, null],
  ]);
});

test("partial refresh keeps old rows and merged mirror anomaly and retries the fingerprint", async t => {
  const root = await scratch(); t.after(() => rm(root, { recursive: true, force: true }));
  const warm = record("codex", session, "warm", now - 1000, { model: "m", input: 10000, cached: 90000, cacheWrite: 0 });
  const clear = { ...warm, id: "clear", at: now, input: 100000, cached: 0 };
  const source = { file: "primary", provider: "codex" as const, signature: "one" };
  let partial = false, reads = 0;
  const index = createRequestIndex({ directory: root, now: () => now,
    discover: async () => ({ sources: [source, { ...source, file: "mirror" }], skipped: 0 }),
    read: async s => { reads++; return { rows: partial || s.file === "mirror" ? [clear] : [warm, clear], skipped: Number(partial) }; },
  });
  try {
    await index.refresh(); partial = true; source.signature = "two";
    await index.refresh();
    const page = await index.query(requestFilters.parse({ range: "24h" }));
    assert.equal(page.total, 2); assert.equal(page.rows.find(r => r.id === "clear")?.anomaly?.kind, "cleared");
    const before = reads; await index.refresh(); assert.ok(reads > before);
  } finally { await index.stop(); }
});

test("AGY linked steps keep millisecond timestamps when generation timestamps are absent", async t => {
  const root = await scratch(), file = join(root, session + ".db");
  t.after(() => rm(root, { recursive: true, force: true }));
  const db = new DatabaseSync(file);
  try {
    db.exec("CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY,data BLOB); CREATE TABLE steps(idx INTEGER PRIMARY KEY,step_type INTEGER,status INTEGER,metadata BLOB,step_payload BLOB)");
    const seconds = Math.floor(now / 1000);
    const metadata = msg(1, Buffer.concat([num(1, seconds), num(2, 123999999)]));
    db.prepare("INSERT INTO steps VALUES(?,?,?,?,?)").run(0, 1, 3, metadata, Buffer.alloc(0));
    db.prepare("INSERT INTO gen_metadata VALUES(?,?)").run(0, Buffer.concat([num(2, 0), msg(1, Buffer.concat([
      msg(19, "gemini-4-carbon"), msg(4, Buffer.concat([num(2, 100), num(3, 10)])),
    ]))]));
    const result = await readAgyRequests(file, 0, signal());
    assert.equal(result.rows[0].at, seconds * 1000 + 123);
  } finally { db.close(); }
});

test("conversation directory errors count as skipped discovery rather than deletion", async t => {
  const root = await scratch();
  const previous = Object.fromEntries(["CODEX_HOME", "GROK_HOME", "GEMINI_DIR"].map(key => [key, process.env[key]]));
  Object.assign(process.env, { CODEX_HOME: join(root, "codex"), GROK_HOME: join(root, "grok"), GEMINI_DIR: root });
  t.after(async () => {
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(join(root, "antigravity-cli"));
  await writeFile(join(root, "antigravity-cli", "conversations"), "not a directory");
  const result = await discoverRequestSources(now, signal());
  assert.equal(result.skipped, 1);
});


test("obscured source directories preserve indexed requests through real discovery and refresh", async t => {
  const cases = [
    ["codex", "home", "file"], ["codex", "sessions", "file"],
    ["codex", "archived_sessions", "file"], ["codex", "sessions", "symlink"],
    ["grok", "home", "file"], ["grok", "sessions", "file"],
    ["antigravity", "conversations", "file"], ["antigravity", "conversations", "symlink"],
  ] as const;
  for (const [provider, obscured, kind] of cases) await t.test(`${provider}/${obscured} replaced by ${kind}`, async t => {
    const root = await scratch();
    const previous = Object.fromEntries(["CODEX_HOME", "GROK_HOME", "GEMINI_DIR", "PASEO_HOME"].map(key => [key, process.env[key]]));
    const homes = { codex: join(root, "codex"), grok: join(root, "grok"), antigravity: join(root, "gemini") };
    Object.assign(process.env, { CODEX_HOME: homes.codex, GROK_HOME: homes.grok,
      GEMINI_DIR: homes.antigravity, PASEO_HOME: join(root, "daemon") });
    t.after(async () => {
      for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
      await rm(root, { recursive: true, force: true });
    });
    const folder = provider === "antigravity" ? join(homes.antigravity, "antigravity-cli", "conversations") :
      join(homes[provider], obscured === "archived_sessions" ? obscured : "sessions");
    await mkdir(folder, { recursive: true });
    if (provider === "codex") {
      await writeFile(join(folder, `rollout-${session}.jsonl`), jsonl([0, 1].map(i => ({ type: "event_msg", timestamp: now - 1000 + i,
        payload: { type: "token_count", info: { last_token_usage: tokens(100 + i, 0, 10) } } }))));
    } else if (provider === "grok") {
      await writeFile(join(folder, "updates.jsonl"), jsonl([0, 1].map(i => ({ params: {
        sessionId: session, _meta: { agentTimestampMs: now - 1000 + i, eventId: String(i) },
        update: { sessionUpdate: "turn_completed", usage: { inputTokens: 100, outputTokens: 10 } },
      } }))));
    } else {
      const db = new DatabaseSync(join(folder, session + ".db"));
      try {
        db.exec("CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY,data BLOB)");
        for (const i of [0, 1]) db.prepare("INSERT INTO gen_metadata VALUES(?,?)").run(i, msg(1, Buffer.concat([
          msg(9, msg(4, num(1, Math.floor(now / 1000) - 2 + i))), msg(19, "gemini-4-carbon"),
          msg(4, Buffer.concat([num(2, 100), num(3, 10), msg(11, "r" + i)])),
        ])));
      } finally { db.close(); }
    }
    const index = createRequestIndex({ directory: join(root, "index"), now: () => now });
    try {
      const filters = requestFilters.parse({ range: "24h" });
      await index.refresh();
      const before = await index.query(filters);
      assert.equal(before.total, 2);
      assert.equal(before.skipped, 0);
      const blocked = obscured === "home" ? homes[provider] : folder;
      await rename(blocked, blocked + ".saved");
      if (kind === "file") await writeFile(blocked, "temporarily obscured");
      else await symlink(blocked + ".saved", blocked, "dir");
      const discovery = await discoverRequestSources(now, signal());
      assert.ok(discovery.skipped > 0);
      assert.equal(discovery.sources.length, 0);
      await index.refresh();
      const after = await index.query(filters);
      assert.ok(after.skipped > 0);
      assert.equal(after.total, before.total);
      assert.deepEqual(after.rows.map(row => row.id), before.rows.map(row => row.id));
    } finally { await index.stop(); }
  });
});

test("nested session directories can be obscured while an unrelated deleted log is pruned", async t => {
  for (const provider of ["codex", "grok"] as const) {
    for (const kind of ["file", "symlink"]) await t.test(`${provider} directory replaced by ${kind}`, async t => {
      const root = await scratch();
      const homes = { CODEX_HOME: join(root, "codex"), GROK_HOME: join(root, "grok"),
        GEMINI_DIR: join(root, "gemini"), PASEO_HOME: join(root, "daemon") };
      const previous = Object.fromEntries(Object.keys(homes).map(key => [key, process.env[key]]));
      Object.assign(process.env, homes);
      const options = { directory: join(root, "index"), now: () => now };
      let index = createRequestIndex(options);
      t.after(async () => {
        await index.stop();
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
        await rm(root, { recursive: true, force: true });
      });
      const codex = join(homes.CODEX_HOME, "sessions", "2026", `rollout-${session}.jsonl`);
      const grok = join(homes.GROK_HOME, "sessions", "project", "updates.jsonl");
      for (const file of [codex, grok]) await mkdir(dirname(file), { recursive: true });
      await writeFile(codex, jsonl([{ type: "event_msg", timestamp: now, payload: {
        type: "token_count", info: { last_token_usage: tokens(100, 0, 10) },
      } }]));
      await writeFile(grok, jsonl([{ params: { sessionId: session, _meta: { agentTimestampMs: now, eventId: "g1" },
        update: { sessionUpdate: "turn_completed", usage: { inputTokens: 100, outputTokens: 10 } } } }]));
      await writeFile(join(dirname(grok), "summary.json"), "{}");
      const filters = requestFilters.parse({ range: "24h" });
      await index.refresh();
      const before = await index.query(filters);
      assert.equal(before.total, 2);
      assert.equal(before.skipped, 0);
      await index.stop();
      index = createRequestIndex(options);

      const folder = dirname(provider === "codex" ? codex : grok);
      const saved = join(root, "saved");
      await rename(folder, saved);
      if (kind === "file") await writeFile(folder, "obscured");
      else await symlink(saved, folder, "dir");
      const discovery = await discoverRequestSources(now, signal());
      assert.ok(discovery.skipped > 0);
      assert.equal(discovery.sources.length, 1);
      await index.refresh();
      const page = await index.query(filters);
      assert.ok(page.skipped > 0);
      assert.equal(page.total, 2);
      assert.deepEqual(page.rows.map(row => row.id), before.rows.map(row => row.id));

      await rm(provider === "codex" ? grok : codex);
      await index.refresh();
      const remaining = await index.query(filters);
      assert.equal(remaining.total, 1);
      assert.equal(remaining.rows[0].provider, provider);
    });
  }
});

test("a legacy source fingerprint regains its path and survives ENOENT below a linked ancestor", async t => {
  const root = await scratch(), directory = join(root, "index");
  const folder = join(root, "sessions"), saved = join(root, "saved");
  const file = join(folder, "project", "updates.jsonl");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, "");
  const source = { file, provider: "grok" as const, signature: "one" };
  let visible = true, reads = 0;
  const options = { directory, now: () => now,
    discover: async () => ({ sources: visible ? [source] : [], skipped: 0 }),
    read: async () => { reads++; return { rows: [record("grok", session, "one", now)], skipped: 0 }; } };
  let index = createRequestIndex(options);
  t.after(async () => { await index.stop(); await rm(root, { recursive: true, force: true }); });
  const filters = requestFilters.parse({ range: "24h" });
  await index.refresh();
  await index.stop();
  const filename = (await readdir(directory)).find(name => name.endsWith(".sqlite"))!;
  const db = new DatabaseSync(join(directory, filename));
  try { db.exec("DROP TABLE source_paths"); } finally { db.close(); }

  index = createRequestIndex(options);
  visible = false;
  await index.refresh();
  const legacy = await index.query(filters);
  assert.equal(legacy.total, 1);
  assert.ok(legacy.skipped > 0);
  visible = true;
  await index.refresh();
  assert.equal(reads, 1);

  await rename(folder, saved);
  await symlink(saved, folder, "dir");
  await rm(file);
  visible = false;
  await index.refresh();
  const obscured = await index.query(filters);
  assert.equal(obscured.total, 1);
  assert.ok(obscured.skipped > 0);
  await rm(folder);
  await index.refresh();
  assert.equal((await index.query(filters)).total, 0);
});

test("custom prices cover all providers, zero rates, exact names and cache writes", () => {
  for (const provider of ["codex", "grok", "antigravity"] as const) {
    const row = record(provider, session, provider, now, { model:"custom-beta", input:100, cached:50, cacheWrite:20, output:10 });
    assert.equal(requestCost(row,EMPTY_CATALOG,{ custom: { input:2,cached:1,cacheWrite:4,output:10 } }).cost,0.00043);
    assert.equal(requestCost(row,EMPTY_CATALOG,{ "custom-beta": { input:0,cached:0,output:0 } }).cost,0);
    assert.equal(requestCost({...row,recordedCost:9},EMPTY_CATALOG,{custom:{input:0,cached:0,output:0}}).cost,9);
  }
});

test("scope filters live bindings and summary aggregates before pagination", async () => {
  const directory = await scratch();
  const rows = Array.from({length:45}, (_,i) => record("grok",session,String(i),now-i,{ model:"custom",input:10,cached:5,cacheWrite:0,output:5,subagent:i<10,account:"a",accountLabel:"A",
    durationMs: i >= 40 ? 500 : null, ttftMs: i % 3 === 0 ? 0 : null }));
  const index = createRequestIndex({directory,now:()=>now, discover:async()=>({sources:[{file:"fixture",provider:"grok",signature:"1"}],skipped:0}),read:async()=>({rows,skipped:0}),rates:()=>({custom:{input:1,cached:1,output:1}})});
  try {
    await index.refresh();
    const all = await index.query(requestFilters.parse({range:"7d"}));
    assert.equal(all.rows.length,40); assert.equal(all.summary.totals.requests,45); assert.equal(all.summary.byAccount[0].totalTokens,900);
    const parsed = requestPage.parse(all);
    for (const metrics of [parsed.summary.totals, parsed.summary.byAccount[0]]) {
      assert.equal(metrics.speedSamples, 5);
      assert.equal(metrics.ttftSamples, 15);
      assert.equal(metrics.avgSpeed, 10);
      assert.equal(metrics.avgTtftMs, 0);
    }
    const empty = await index.query(requestFilters.parse({ range: "7d", treeAgentId: "none" }), new Map(), {
      sessions: [], tree: { agentId: "none", title: null, sessionCount: 0, subagentCount: 0 },
    });
    assert.equal(empty.summary.totals.speedSamples, 0);
    assert.equal(empty.summary.totals.ttftSamples, 0);
    assert.equal((await index.query(requestFilters.parse({range:"7d",scope:"main"}))).total,35);
    assert.equal((await index.query(requestFilters.parse({range:"7d",scope:"subagent"}))).total,10);
    assert.equal((await index.query(requestFilters.parse({range:"7d",scope:"subagent"}),new Map([[bindingKey("grok",session),{id:"a",title:null,subagent:true}]]))).total,45);
  } finally { await index.stop(); await rm(directory,{recursive:true,force:true}); }
});

test("v1 SQL keeps eleven columns and rescans pre-parser-version JSON", async () => {
  const directory=await scratch(), source={file:"legacy",provider:"grok" as const,signature:"legacy-signature"};
  let reads=0;
  const options={directory,now:()=>now,discover:async()=>({sources:[source],skipped:0}),read:async()=>{reads++;return {rows:[record("grok",session,"old",now,{subagent:true})],skipped:0};}};
  let index=createRequestIndex(options);
  try {
    await index.refresh();await index.stop();
    const name=(await readdir(directory)).find(n=>n.endsWith("-v1.sqlite"))!;
    const db=new DatabaseSync(join(directory,name));
    assert.equal(db.prepare("PRAGMA table_info(requests)").all().length,11);
    db.prepare("UPDATE sources SET signature=?").run(source.signature);
    const saved=JSON.parse(String(db.prepare("SELECT data FROM requests").get()!.data));delete saved.subagent;
    db.prepare("UPDATE requests SET data=?").run(JSON.stringify(saved));db.close();
    index=createRequestIndex(options);await index.refresh();
    assert.equal(reads,2);
    assert.equal((await index.query(requestFilters.parse({range:"7d",scope:"subagent"}))).total,1);
  } finally {await index.stop();await rm(directory,{recursive:true,force:true});}
});
