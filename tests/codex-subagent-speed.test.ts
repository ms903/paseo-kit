import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdtemp, mkdir, writeFile, rm, readdir, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import { readCodexRequests } from "../plugins/ccusage-stats/server/request-codex";
import { requestSpeed } from "../plugins/ccusage-stats/shared/request-metrics";
import { createCodexSessionReader } from "../plugins/ccusage-stats/server/codex-session";
import { readCodexRolloutSpeed } from "../plugins/ccusage-stats/server/codex-speed";
import { createSessionSpeed, emptySpeed } from "../plugins/ccusage-stats/server/session-speed";
import { createPerformanceHistory, createSessionDiagnostics } from "../plugins/ccusage-stats/server/performance-history";
import { createUsageStore } from "../plugins/ccusage-stats/server/usage-store";
import { createRequestIndex, PARSER_VERSION } from "../plugins/ccusage-stats/server/requests";
import { sessionSpeedSample } from "../plugins/ccusage-stats/shared/speed";
import { point } from "../plugins/ccusage-stats/server/performance";
import { requestFilters } from "../plugins/ccusage-stats/shared/requests";

const id = "10000000-0000-4000-8000-000000000007", base = Date.now() - 60_000;
const e = (ms: number, type: string, payload: object) => ({ timestamp: new Date(base + ms).toISOString(), type, payload });
const ev = (ms: number, type: string, rest = {}) => e(ms, "event_msg", { type, ...rest });
const usage = (output = 100) => ({ input_tokens: 1000, cached_input_tokens: 500, output_tokens: output });
const call = (ms: number, response: string, output = 100) => e(ms, "token_usage_record", { response_id: response, usage: usage(output), thread_token_usage: usage(output) });
const model = (ms: number, start: number, end: number, type = "AgentMessage") => ev(ms, "item_completed", { started_at_ms: base + start, completed_at_ms: base + end, item: { type } });
const jsonl = (rows: unknown[]) => rows.map(row => JSON.stringify(row)).join("\n") + "\n";
const meta = e(0, "session_meta", { id, parent_thread_id: "parent", source: { subagent: { thread_spawn: {} } } });
async function fixture(t: TestContext, rows: unknown[]) {
  const dir = await mkdtemp(join(tmpdir(), "rev7-codex-")), file = join(dir, `rollout-test-${id}.jsonl`);
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(file, jsonl(rows)); return { dir, file };
}
const read = (file: string) => readCodexRequests(file, 0, new AbortController().signal);
function multi() {
  return [meta, ev(0, "task_started", { turn_id: "multi" }), e(100, "turn_context", { turn_id: "multi", model: "m" }),
    model(900, 300, 900, "Reasoning"), model(1900, 900, 1900), e(1900, "response_item", { type: "custom_tool_call" }), call(2100, "r1"),
    e(12100, "response_item", { type: "custom_tool_call_output" }),
    e(13100, "response_item", { type: "custom_tool_call_output" }), model(13200, 2000, 13200, "CommandExecution"),
    model(14000, 13300, 14000, "Reasoning"), model(15000, 14000, 15000), call(15100, "r2"),
    e(25100, "response_item", { type: "custom_tool_call_output" }), model(25200, 1000, 25200, "CommandExecution"),
    model(26000, 25300, 26000, "Reasoning"), model(27000, 26000, 27000), call(27100, "r3"),
    ev(27200, "task_complete", { turn_id: "multi", duration_ms: 27200, time_to_first_token_ms: 200 })];
}

test("multi-step subagents exclude serial and parallel tool waits and late background commands", async t => {
  const { file } = await fixture(t, multi());
  const { rows } = await read(file);
  assert.equal(rows.length, 3);
  assert.ok(rows.slice(1).every(row => row.ttftMs !== null && row.decodeMs !== null));
  for (const row of rows) {
    assert.equal(row.durationMs, 2000); assert.equal(row.ttftMs, 200); assert.equal(row.decodeMs, 1800);
    assert.equal(row.status, "success"); assert.equal(row.subagent, true);
    assert.equal(requestSpeed(row).speed, 100 / 1.8);
  }
});

test("R4-F1 later steps anchor timing only to the last tool output despite interleaved metadata and mirrors", async t => {
  const context = (at: number) => e(at, "turn_context", { turn_id: "one" });
  const output = (at: number) => e(at, "response_item", { type: "custom_tool_call_output" });
  const noise = (at: number) => [context(at),
    ev(at + 10, "thread_settings_applied", { thread_settings: { service_tier: "fast" } }),
    model(at + 20, 2300, at + 20, "CommandExecution")];
  for (const withId of [false, true]) for (const withTotal of [false, true]) {
    for (const lastOutput of [3000, 3030, null]) {
      const { file } = await fixture(t, [meta, ev(0, "task_started", { turn_id: "one" }), model(1800, 300, 1800),
        e(2000, "token_usage_record", { response_id: "first", turn_id: "one", usage: usage() }),
        ...(lastOutput === null ? [] : [output(3000)]),
        ...noise(3001), ...(lastOutput === 3030 ? [output(3030)] : []), ...noise(3100),
        ev(3200, "token_count", { turn_id: "one", ...(withId ? { response_id: "first" } : {}),
          info: { last_token_usage: usage(), ...(withTotal ? { total_token_usage: usage() } : {}) } }),
        model(4800, (lastOutput ?? 3000) + 300, 4800),
        e(5000, "token_usage_record", { response_id: "second", turn_id: "one", usage: usage(120) }),
        ev(5100, "task_complete", { turn_id: "one" })]);
      const rows = (await read(file)).rows;
      assert.equal(rows.length, 2, "the previous response mirror must not create another step");
      assert.deepEqual(rows.map(row => [row.output, row.durationMs, row.ttftMs, row.decodeMs, row.status]),
        [[100, 2000, 300, 1700, "success"],
          [120, lastOutput === null ? null : 5000 - lastOutput, lastOutput === null ? null : 300,
            lastOutput === null ? null : 5000 - lastOutput - 300, "success"]],
        JSON.stringify({ withId, withTotal, lastOutput }));
    }
  }
});

test("silent encrypted reasoning uses total model duration and retains native first-token latency", async t => {
  const { file } = await fixture(t, [meta, ev(0, "task_started", { turn_id: "silent" }),
    model(4657, 3868, 4657), e(4657, "token_usage_record", { response_id: "silent", usage: { ...usage(198), reasoning_output_tokens: 135 } }),
    ev(4660, "task_complete", { duration_ms: 4657, time_to_first_token_ms: 3868 })]);
  const row = (await read(file)).rows[0];
  assert.equal(row.ttftMs, 3868); assert.equal(row.durationMs, 4657); assert.equal(row.decodeMs, null);
  assert.equal(requestSpeed(row).speedBasis, "whole"); assert.ok(Math.abs(requestSpeed(row).speed! - 42.5166) < 0.001);
});

test("tool-only steps use whole response timing, abort clears unfinished timing and status scope", async t => {
  const { file } = await fixture(t, [meta, ev(0, "task_started"), e(500, "response_item", { type: "function_call" }), call(2000, "tool"),
    e(12000, "response_item", { type: "function_call_output" }), ev(12500, "turn_aborted"),
    ev(13000, "token_count", { info: { last_token_usage: usage(12) } }), ev(14000, "task_complete")]);
  const rows = (await read(file)).rows;
  assert.equal(rows[0].durationMs, 2000); assert.equal(requestSpeed(rows[0]).speedBasis, "whole");
  assert.equal(rows[1].status, "error"); assert.equal(rows[2].status, "recorded"); assert.equal(rows[2].durationMs, null);
  // Without a completion event the aborted turn's leftover count remains recorded.
  await writeFile(file, jsonl([meta, ev(0, "task_started"), ev(100, "turn_aborted"), ev(200, "token_count", { info: { last_token_usage: usage() } })]));
  assert.equal((await read(file)).rows[1].status, "recorded");
});

test("legacy counts after tool outputs end at the model event; invalid native model intervals are ignored", async t => {
  const { file } = await fixture(t, [meta, ev(0, "task_started"), model(1900, 200, 1900),
    e(11900, "response_item", { type: "custom_tool_call_output" }), ev(12000, "token_count", { info: { last_token_usage: usage() } }),
    e(22000, "response_item", { type: "function_call_output" }), model(23000, 0, -base),
    ev(24000, "token_count", { info: { last_token_usage: usage(90) } }),
    e(34000, "response_item", { type: "function_call_output" }), model(35500, 34200, 35500),
    ev(36000, "token_count", { info: { last_token_usage: usage(80) } })]);
  const rows = (await read(file)).rows;
  assert.equal(rows[0].durationMs, 1900); assert.equal(rows[1].durationMs, 2000); assert.equal(rows[1].ttftMs, null); assert.equal(rows[2].durationMs, 2000);
});

test("non-fork subagent cumulative totals are requests; forks only establish the first baseline", async t => {
  const rows = [meta, ev(1000, "token_count", { info: { total_token_usage: usage() } })];
  const { file } = await fixture(t, rows); assert.equal((await read(file)).rows.length, 1);
  await writeFile(file, jsonl([e(0, "session_meta", { id, forked_from_id: "p" }), rows[1]]));
  assert.equal((await read(file)).rows.length, 0);
});

test("archived background rollouts fill usage, session speed, diagnostics and 14-day history with zero repeated content reads", async t => {
  const { dir } = await fixture(t, []), home = join(dir, "codex"), archive = join(home, "archived_sessions");
  const previous = process.env.CODEX_HOME; process.env.CODEX_HOME = home;
  t.after(() => { if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous; });
  await mkdir(archive, { recursive: true }); const file = join(archive, `rollout-test-${id}.jsonl`);
  const oldBase = base - 86400000;
  const old = multi().map(row => ({ ...row, timestamp: new Date(Date.parse(row.timestamp) - 86400000).toISOString(),
    payload: { ...row.payload, ...("response_id" in row.payload ? { response_id: "old-" + row.payload.response_id } : {}), ...("turn_id" in row.payload ? { turn_id: "yesterday" } : {}),
      ...("started_at_ms" in row.payload ? { started_at_ms: Number(row.payload.started_at_ms) - 86400000 } : {}),
      ...("completed_at_ms" in row.payload ? { completed_at_ms: Number(row.payload.completed_at_ms) - 86400000 } : {}) } }));
  assert.ok(oldBase > 0); await writeFile(file, jsonl([...old, ...multi()]));
  const reader = createCodexSessionReader(); assert.equal((await reader(id))?.usage.outputTokens, 100);
  const first = await readCodexRolloutSpeed(id); assert.equal(first.turns[0].tokensPerSecond, 50); assert.equal(first.turns[0].ttftMs, 200);
  assert.equal(first.turn?.values.toolTime?.value, 21000); assert.equal(first.turn?.values.cache?.value, 0.5);
  const spy = t.mock.method(fs, "createReadStream");
  assert.strictEqual(await readCodexRolloutSpeed(id), first); assert.equal(spy.mock.callCount(), 0);
  const agent = { id: "background", provider: "codex", status: "closed", createdAt: new Date(base).toISOString(), persistence: { provider: "codex", sessionId: id } };
  const paseo = { agents: { ref: () => ({ refresh: async () => ({ agent }), timeline: { refetch: async () => ({ agent, entries: [], epoch: "one", hasOlder: false }) } }),
    list: async () => ({ entries: [], pageInfo: {} }) } } as unknown as Parameters<ReturnType<typeof createSessionSpeed>["read"]>[1];
  const speed = createSessionSpeed({ store: createUsageStore("UTC", join(dir, "speed")) });
  const history = createPerformanceHistory(join(dir, "performance")), diagnostics = createSessionDiagnostics(history);
  t.after(async () => { await speed.stop(); await diagnostics.stop(); });
  const target = { provider: "codex", sessionId: id };
  const result = await speed.read(target, paseo); assert.equal(result.status, "ready"); assert.equal(result.turns[0].tokensPerSecond, 50);
  const missing = await speed.read({ provider: "codex", sessionId: "10000000-0000-4000-8000-000000000099" }, paseo);
  assert.equal(missing.status, "unavailable"); assert.deepEqual(missing.turns, []);
  assert.equal(emptySpeed.status, "unavailable"); assert.deepEqual(emptySpeed.turns, []);
  // The rollout file itself supplies fallback measurements after a restart.
  const agentDirectory = join(dir, "agent-speed");
  const agentSpeed = createSessionSpeed({ store: createUsageStore("UTC", agentDirectory) });
  t.after(() => agentSpeed.stop());
  assert.equal((await agentSpeed.read({ agentId: "background" }, paseo)).turns[0].tokensPerSecond, 50);
  await agentSpeed.stop();
  const reopenedStore = createUsageStore("UTC", agentDirectory);
  assert.equal(await reopenedStore.fileIndex("turn-speed", sessionSpeedSample.array()).get(JSON.stringify(["codex", id]), "2"), undefined);
  const reopened = createSessionSpeed({ store: reopenedStore });
  t.after(() => reopened.stop());
  assert.equal((await reopened.read(target, paseo)).turns[0].tokensPerSecond, 50);
  const panel = await diagnostics.read(paseo, target); assert.equal(panel.turn?.values.first?.value, 200); assert.equal(panel.turn?.values.output?.value, 50);
  assert.equal(panel.baseline.output?.value, 50); assert.equal(spy.mock.callCount(), 0);
  await appendFile(file, jsonl([ev(30000, "task_started", { turn_id: "new" }), model(31900, 30200, 31900), call(32000, "new"), ev(32000, "task_complete")]));
  const changed = await readCodexRolloutSpeed(id); assert.notStrictEqual(changed, first); assert.equal(spy.mock.callCount(), 1);
});

test("native top-level item timestamps take precedence while nested legacy timestamps remain supported", async t => {
  const { file } = await fixture(t, [meta, ev(0, "task_started"),
    ev(1500, "item_completed", { started_at_ms: base + 300, completed_at_ms: base + 1500,
      item: { type: "AgentMessage", started_at_ms: base + 900, completed_at_ms: base + 1000 } }), call(2000, "top"),
    e(12000, "response_item", { type: "function_call_output" }),
    ev(13500, "item_completed", { item: { type: "AgentMessage", started_at_ms: base + 12400, completed_at_ms: base + 13500 } }),
    call(14000, "nested"), ev(14000, "task_complete")]);
  const { rows } = await read(file);
  assert.deepEqual(rows.map(row => [row.ttftMs, row.decodeMs]), [[300, 1700], [400, 1600]]);
});

test("rollout tool success counts completed, failed and declined tools and omits undecided and conversation-only turns", async t => {
  const { dir } = await fixture(t, []), home = join(dir, "codex"), archive = join(home, "archived_sessions");
  const previous = process.env.CODEX_HOME; process.env.CODEX_HOME = home;
  t.after(() => { if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous; });
  await mkdir(archive, { recursive: true });
  const tool = (ms: number, type: string, status: string) => ev(ms, "item_completed", { item: { type, status } });
  await writeFile(join(archive, `rollout-test-${id}.jsonl`), jsonl([meta,
    ev(0, "task_started", { turn_id: "tools" }),
    tool(200, "CommandExecution", "completed"), tool(300, "McpToolCall", "failed"), tool(400, "CommandExecution", "declined"),
    tool(500, "McpToolCall", "completed"), tool(600, "McpToolCall", "in_progress"), tool(700, "AgentMessage", "failed"),
    model(1500, 800, 1500), call(2000, "tools"), ev(2000, "task_complete"),
    ev(3000, "task_started", { turn_id: "undecided" }), tool(3500, "CommandExecution", "in_progress"),
    model(4500, 4000, 4500), call(5000, "undecided"), ev(5000, "task_complete"),
    ev(6000, "task_started", { turn_id: "conversation" }), model(7500, 6500, 7500), call(8000, "conversation"), ev(8000, "task_complete"),
  ]));
  const result = await readCodexRolloutSpeed(id);
  assert.deepEqual(result.performances.find(turn => turn.id === "tools")?.values.success, point(0.5, "observed", 4, 4));
  assert.equal(result.performances.find(turn => turn.id === "undecided")?.values.success, undefined);
  assert.equal(result.performances.find(turn => turn.id === "conversation")?.values.success, undefined);
  assert.equal(result.turn?.values.success, undefined);
});

test("parser rev7 invalidates existing SQLite source signatures and restores speed and successful status", async t => {
  assert.equal(PARSER_VERSION, "rev7-1");
  const { dir, file } = await fixture(t, multi()); const directory = join(dir, "index");
  const options = { directory, now: () => base + 30000, discover: async () => ({ sources: [{ file, provider: "codex" as const, signature: "unchanged" }], skipped: 0 }) };
  let index = createRequestIndex(options); t.after(() => index.stop());
  await index.refresh(); await index.stop();
  const db = new DatabaseSync(join(directory, (await readdir(directory)).find(name => name.endsWith(".sqlite"))!));
  db.exec("UPDATE sources SET signature='rev4-2:unchanged'");
  const rows = db.prepare("SELECT id,data FROM requests").all();
  for (const r of rows) { const data = JSON.parse(String(r.data)); Object.assign(data, { ttftMs: null, decodeMs: null, durationMs: null, status: "recorded" }); db.prepare("UPDATE requests SET data=? WHERE id=?").run(JSON.stringify(data), r.id!); }
  db.close(); index = createRequestIndex(options); await index.refresh();
  const page = await index.query(requestFilters.parse({ range: "24h" })); assert.equal(page.total, 3);
  for (const row of page.rows) { assert.equal(row.status, "success"); assert.equal(row.speed, 100 / 1.8); }
});

test("F1 cumulative reasoning is differenced with output counters and resets with them", async t => {
  for (const direct of [false, true]) {
    const cumulative = (at: number, output: number, reasoning: number) => {
      const total = { ...usage(output), reasoning_output_tokens: reasoning };
      return direct ? e(at, "token_usage_record", { response_id: String(at), thread_token_usage: total }) :
        ev(at, "token_count", { info: { total_token_usage: total } });
    };
    const { file } = await fixture(t, [meta, cumulative(0, 1000, 800),
      ev(1000, "task_started"), model(5657, 4868, 5657), cumulative(5657, 1198, 935), ev(5657, "task_complete"),
      ev(6000, "task_started"), model(10657, 9868, 10657), cumulative(10657, 1396, 935), ev(10657, "task_complete"),
      ev(11000, "task_started"), model(15657, 14868, 15657), cumulative(15657, 198, 135), ev(15657, "task_complete"),
    ]);
    const rows = (await read(file)).rows.slice(1);
    assert.deepEqual(rows.map(row => [row.output, row.ttftMs, row.decodeMs, row.durationMs]),
      [[198, 3868, null, 4657], [198, 3868, 789, 4657], [198, 3868, null, 4657]]);
    assert.deepEqual(requestSpeed(rows[0]), { speed: 198000 / 4657, speedBasis: "whole" });
  }
});

test("F2 explicit timings infer total duration and obey silent reasoning and outlier guards", async t => {
  for (const includeDuration of [false, true]) {
    for (const outlier of [false, true]) {
      const timings = { ttft_ms: 3868, streaming_ms: 789, ...(includeDuration ? { duration_ms: 4657 } : {}) };
      const { file } = await fixture(t, [meta, ev(0, "task_started"), model(4657, 3868, 4657),
        e(4657, "token_usage_record", { response_id: "explicit", usage: { ...usage(outlier ? 10000 : 198), reasoning_output_tokens: outlier ? 0 : 135 }, timings }),
        ev(4660, "task_complete", { duration_ms: 4660 })]);
      const row = (await read(file)).rows[0];
      assert.deepEqual([row.ttftMs, row.decodeMs, row.durationMs], outlier ? [null, null, null] : [3868, null, 4657]);
      assert.deepEqual(requestSpeed(row), outlier ? { speed: null, speedBasis: null } : { speed: 198000 / 4657, speedBasis: "whole" });
    }
  }
});

test("F3 a single response retains model duration when turn completion includes tool waits", async t => {
  const tools = [e(1900, "response_item", { type: "function_call" }), e(1900, "response_item", { type: "custom_tool_call" }),
    e(61900, "response_item", { type: "mcp_tool_call_output" }),
    ev(61900, "item_completed", { item: { type: "CommandExecution" } }), ev(61900, "item_completed", { item: { type: "McpToolCall" } })];
  for (const tool of tools) {
    const beforeResponse = Date.parse(tool.timestamp) < base + 2000;
    const { file } = await fixture(t, [meta, ev(0, "task_started"), model(1800, 300, 1800),
      ...(beforeResponse ? [tool] : []), call(2000, "single"), ...(beforeResponse ? [] : [tool]),
      ev(62000, "task_complete", { duration_ms: 62000, time_to_first_token_ms: 300 })]);
    const row = (await read(file)).rows[0];
    assert.deepEqual([row.durationMs, row.ttftMs, row.decodeMs], [2000, 300, 1700]);
  }
  const { file } = await fixture(t, [meta, ev(0, "task_started"), e(500, "response_item", { type: "function_call" }),
    call(2000, "tool-only"), e(62000, "response_item", { type: "function_call_output" }),
    ev(62000, "task_complete", { duration_ms: 62000, time_to_first_token_ms: 300 })]);
  const row = (await read(file)).rows[0];
  assert.deepEqual([row.durationMs, row.ttftMs, row.decodeMs], [2000, 300, 1700]);
});

test("F4 aborted direct responses and legacy residual counts never enter the successful turn set", async t => {
  for (const direct of [false, true]) {
    const { file } = await fixture(t, [meta, ev(0, "task_started"), ev(500, "turn_aborted"),
      direct ? call(800, "late") : ev(800, "token_count", { info: { last_token_usage: usage() } }),
      ev(1000, "task_complete", { duration_ms: 1000, time_to_first_token_ms: 200 })]);
    const { rows } = await read(file);
    assert.deepEqual(rows.map(row => row.status), ["error", "recorded"]);
    assert.deepEqual([rows[1].durationMs, rows[1].ttftMs, rows[1].decodeMs], [null, null, null]);
  }
});

test("F5 fresh context or user messages reset aborted and completed turn state without task_started", async t => {
  const starts = [e(1000, "turn_context", { turn_id: "new" }), e(1000, "turn_context", {}),
    e(1000, "response_item", { type: "message", role: "user" }), ev(1000, "item_completed", { item: { type: "UserMessage" } })];
  for (const aborted of [false, true]) {
    for (const start of starts) {
      const { file } = await fixture(t, [meta, ev(0, "task_started", { turn_id: "old" }),
        ev(500, aborted ? "turn_aborted" : "task_complete"), start, model(2800, 1300, 2800),
        ev(3000, "token_count", { info: { last_token_usage: usage() } }), ev(3000, "task_complete")]);
      const row = (await read(file)).rows.at(-1)!;
      assert.deepEqual([row.status, row.durationMs, row.ttftMs, row.decodeMs], ["success", 2000, 300, 1700]);
    }
  }
  const { file } = await fixture(t, [meta, e(0, "turn_context", { turn_id: "first" }), call(1000, "first"),
    e(2000, "turn_context", { turn_id: "second" }), model(3800, 2300, 3800), call(4000, "second"), ev(4000, "task_complete")]);
  assert.equal((await read(file)).rows[0].status, "success");
  assert.equal((await read(file)).rows[1].durationMs, 2000);
});

test("R2-F2 native speeds replace persisted rollout on completion, agent read and enrichment", async t => {
  const { dir } = await fixture(t, []), home = join(dir, "codex"), archive = join(home, "archived_sessions");
  const previous = process.env.CODEX_HOME; process.env.CODEX_HOME = home;
  t.after(() => { if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous; });
  await mkdir(archive, { recursive: true }); await writeFile(join(archive, `rollout-test-${id}.jsonl`), jsonl(multi()));
  const agent = { id: "background", provider: "codex", status: "closed", persistence: { provider: "codex", sessionId: id } };
  const native = { provider: "codex", turnId: "multi", seqEnd: 1, timestamp: new Date(base + 27200).toISOString(),
    item: { type: "assistant_message" }, turnMetrics: [{ label: "Speed", value: "77 tok/s" }] };
  const paseo = { agents: { ref: () => ({ refresh: async () => ({ agent }), timeline: { refetch: async () => ({ agent, entries: [native], epoch: "one", hasOlder: false }) } }),
    list: async () => ({ entries: [{ agent }], pageInfo: {} }) } } as unknown as Parameters<ReturnType<typeof createSessionSpeed>["read"]>[1];
  const offline = { agents: { list: async () => ({ entries: [], pageInfo: {} }) } } as unknown as typeof paseo;
  const target = { provider: "codex", sessionId: id }, key = JSON.stringify(["codex", id]);
  const rollout = await readCodexRolloutSpeed(id);
  assert.equal(rollout.turns[0].tokensPerSecond, 50);
  for (const path of ["complete", "agent-read", "enrich"]) {
    const directory = join(dir, path);
    const open = () => createUsageStore("UTC", directory);
    const index = open().fileIndex("turn-speed", sessionSpeedSample.array());
    await index.set(key, "2", rollout.turns);
    await index.flush();
    const speed = createSessionSpeed({ store: open() });
    t.after(() => speed.stop());
    if (path === "complete") await speed.complete(paseo, agent.id, "multi");
    if (path === "agent-read") assert.equal((await speed.read({ agentId: agent.id }, paseo)).turns[0].tokensPerSecond, 77);
    if (path === "enrich") {
      assert.equal((await speed.read(target, paseo)).turns[0].tokensPerSecond, 50);
      await t.waitFor(async () => {
        const saved = await open().fileIndex("turn-speed", sessionSpeedSample.array()).get(key, "2");
        assert.equal(saved?.[0].tokensPerSecond, 77);
      });
    }
    await speed.stop();
    const reopened = createSessionSpeed({ store: open() });
    t.after(() => reopened.stop());
    assert.equal((await reopened.read(target, offline)).turns[0].tokensPerSecond, 77, path);
  }
  for (const source of ["provider", "observed"] as const) {
    const store = createUsageStore("UTC", join(dir, source)), index = store.fileIndex("turn-speed", sessionSpeedSample.array());
    await index.set(JSON.stringify(["codex", id]), "2", [
      { turnId: "multi", measuredAt: native.timestamp, tokensPerSecond: 77, basis: "model-time", source, approximate: false },
      { turnId: "saved-only", measuredAt: native.timestamp, tokensPerSecond: 44, basis: "decode", source, approximate: false },
    ]); await index.flush();
    const speed = createSessionSpeed({ store }); t.after(() => speed.stop());
    const merged = await speed.read(target, offline);
    assert.equal(merged.turns.find(turn => turn.turnId === "multi")?.tokensPerSecond, source === "provider" ? 77 : 50);
    assert.equal(merged.turns.find(turn => turn.turnId === "saved-only")?.tokensPerSecond, 44);
    await speed.stop();
  }
});

test("R2-F1 equal per-call usage survives a turn boundary but an adjacent same-turn mirror is counted once", async t => {
  const count = (ms: number, turnId?: string) => ev(ms, "token_count", {
    turn_id: turnId, info: { last_token_usage: usage(), total_token_usage: usage() },
  });
  const starts = [ev(2000, "task_started", { turn_id: "new" }), e(2000, "turn_context", {}),
    e(2000, "response_item", { type: "message", role: "user" }), ev(2000, "item_completed", { item: { type: "UserMessage" } })];
  for (const start of starts) {
    const { file } = await fixture(t, [meta, ev(0, "task_started", { turn_id: "old" }), ev(500, "error"),
      call(800, "residual"), ev(1000, "task_complete"), start, model(3800, 2300, 3800), count(4000), ev(4000, "task_complete")]);
    assert.deepEqual((await read(file)).rows.map(row => [row.status, row.output, row.durationMs]),
      [["error", null, null], ["recorded", 100, null], ["success", 100, 2000]]);
  }
  const { file } = await fixture(t, [meta, ev(0, "task_started", { turn_id: "a" }),
    call(100, "first"), count(101, "a"), call(200, "second"), count(201, "b")]);
  assert.deepEqual((await read(file)).rows.map(row => row.at - base), [100, 200, 201]);
});

test("R2-F3 late events from an aborted turn preserve its residual usage and the next turn's timing", async t => {
  const old = { turn_id: "aborted" };
  const { file } = await fixture(t, [meta, ev(0, "task_started", old), ev(500, "turn_failed"),
    e(600, "turn_context", old), ev(700, "item_completed", { ...old, item: { type: "UserMessage" } }),
    call(800, "residual"), ev(1000, "task_complete", { ...old, duration_ms: 1000 }),
    e(2000, "turn_context", { turn_id: "new" }), e(2100, "response_item", { ...old, type: "message", role: "user" }),
    e(2200, "token_usage_record", { ...old, response_id: "late", usage: usage() }),
    ev(2400, "item_completed", { ...old, item: { type: "AgentMessage" }, started_at_ms: base + 2100, completed_at_ms: base + 2400 }),
    ev(2500, "token_count", { ...old, info: { last_token_usage: usage() } }),
    ev(2600, "token_count", { ...old, info: { last_token_usage: usage(120) } }),
    model(3800, 2300, 3800), ev(4000, "token_count", { info: { last_token_usage: usage() } }),
    ev(4100, "task_complete", { ...old, duration_ms: 4100 }), ev(4200, "task_complete", { turn_id: "new" })]);
  const rows = (await read(file)).rows;
  assert.deepEqual(rows.map(row => row.output), [null, 100, 100, 120, 100]);
  assert.deepEqual(rows.map(row => [row.status, row.durationMs, row.ttftMs]), [
    ["error", null, null], ["recorded", null, null], ["recorded", null, null], ["recorded", null, null], ["success", 2000, 300],
  ]);
});

test("R3-F1 non-adjacent mirrors preserve response and following step timing", async t => {
  const interleaved = [
    ev(2200, "thread_settings_applied", { thread_settings: { service_tier: "fast" } }),
    e(2200, "turn_context", { turn_id: "mirror" }),
    model(2200, 2100, 2200, "CommandExecution"),
    e(2200, "response_item", { type: "custom_tool_call_output" }),
  ];
  for (const withId of [false, true]) for (const withTotal of [false, true]) {
    for (const between of [...interleaved.map(event => [event]), interleaved]) {
      const first = e(2000, "token_usage_record", { response_id: "first", usage: usage(),
        ...(withTotal ? { thread_token_usage: usage() } : {}) });
      const mirror = ev(2300, "token_count", { ...(withId ? { response_id: "first" } : {}),
        info: { last_token_usage: usage(), ...(withTotal ? { total_token_usage: usage() } : {}) } });
      const prefix = [meta, ev(0, "task_started", { turn_id: "mirror" }), model(1900, 300, 1900), first];
      const { file } = await fixture(t, [...prefix, ...between, mirror]);
      const rows = (await read(file)).rows;
      assert.equal(rows.length, 1);
      assert.deepEqual([rows[0].durationMs, rows[0].ttftMs, rows[0].decodeMs], [2000, 300, 1700]);
      // The tool result starts the next step before the old response mirror arrives.
      await writeFile(file, jsonl([...prefix, ...between,
        e(3000, "response_item", { type: "custom_tool_call_output" }), { ...mirror, timestamp: new Date(base + 3200).toISOString() },
        model(4800, 3300, 4800), e(5000, "token_usage_record", { response_id: "second", usage: usage(120) })]));
      const next = (await read(file)).rows;
      assert.equal(next.length, 2);
      assert.deepEqual(next.map(row => [row.durationMs, row.ttftMs, row.decodeMs]),
        [[2000, 300, 1700], [2000, 300, 1700]]);
    }
  }
});

test("R3-F1 a new model step consumes equal usage when the prior direct response has no mirror", async t => {
  const outputs = [model(4800, 3300, 4800),
    e(4800, "response_item", { type: "message", role: "assistant" }),
    e(4800, "response_item", { type: "reasoning" }),
    e(4800, "response_item", { type: "function_call" }),
    e(4800, "response_item", { type: "custom_tool_call" }), model(4800, 3300, 4800, "Reasoning")];
  for (const withTotal of [false, true]) for (const output of outputs) {
    const { file } = await fixture(t, [meta, ev(0, "task_started", { turn_id: "steps" }),
      model(1900, 300, 1900), e(2000, "token_usage_record", { response_id: "first", usage: usage() }),
      e(3000, "response_item", { type: "custom_tool_call_output" }), output,
      ev(5000, "token_count", { info: { last_token_usage: usage(),
        ...(withTotal ? { total_token_usage: { input_tokens: 2000, cached_input_tokens: 1000, output_tokens: 200 } } : {}) } })]);
    const rows = (await read(file)).rows;
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map(row => row.output), [100, 100]);
    assert.equal(rows[1].durationMs, 2000);
    if (output.type === "event_msg") {
      assert.equal(rows[1].ttftMs, 300); assert.equal(rows[1].decodeMs, 1700);
    }
  }
});
