import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPerformanceHistory, createSessionDiagnostics } from "../plugins/ccusage-stats/server/performance-history";
import { agyRequestPerformance, dayMs, point } from "../plugins/ccusage-stats/server/performance";
import { createSessionSpeed } from "../plugins/ccusage-stats/server/session-speed";
import { createUsageStore } from "../plugins/ccusage-stats/server/usage-store";
import { recordSessionSpeedRpc } from "../plugins/ccusage-stats/shared/speed";
import { createTurnSpeedRuntime } from "../plugins/ccusage-stats/client/turn-speed/runtime";
import type { AgentInfo } from "../plugins/ccusage-stats/client/turn-speed/observe";

test("only the watched team opens live streams, shares overlapping views and records a completed observed turn", async t => {
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: new Date("2026-11-01T00:00:00Z") });
  const snapshots = new Map<string, AgentInfo>();
  const streams = new Map<string, (message: any) => void>();
  const counts: string[] = [];
  const recorded: any[] = [];
  const runtime = createTurnSpeedRuntime({
    paseo: { agents: { ref: (id: string) => ({
      refresh: async () => ({agent:snapshots.get(id)}),
      timeline: { subscribe: (listener: (value: unknown) => void) => {
        counts.push(id); streams.set(id, listener);
        return {ready:Promise.resolve(), release:async () => { streams.delete(id); }};
      } },
    }) } },
    rpc: async (method: {name: string}, input: any) => {
      if (method.name.endsWith(".read")) return {status:"ready",revision:"1",values:{calibration:{}}};
      if (method.name.endsWith(".record")) { recorded.push(input); return {recorded:true}; }
      return { status:"saved" };
    },
  } as any);
  const put = (id: string, more: Partial<AgentInfo> = {}) => {
    const item = { id, provider:"codex", model:"fixture", status:"idle", ...snapshots.get(id), ...more };
    snapshots.set(id,item); runtime.upsert(item);
  };
  const event = (id: string, data: any) => streams.get(id)!({ event:data, timestamp:new Date().toISOString() });
  try {
    put("parent"); put("worker",{labels:{"paseo.parent-agent-id":"parent"}}); put("otherChild",{labels:{"paseo.parent-agent-id":"parent"}}); put("unrelated");
    assert.equal(counts.length,0);
    const cleanParent = runtime.watch("parent",() => {});
    assert.deepEqual(counts,["parent"]);
    put("worker",{status:"running",activeTurn:{turnId:"subturn",startedAt:new Date().toISOString()}});
    const cleanWorker = runtime.watch("worker",() => {});
    assert.deepEqual(counts,["parent","worker"]);
    await new Promise(resolve=>setImmediate(resolve));
    event("worker",{type:"turn_completed",turnId:"subturn"});
    put("worker",{status:"idle",activeTurn:null});
    event("parent",{type:"turn_started",turnId:"turn"});
    put("parent",{status:"running",activeTurn:{turnId:"turn",startedAt:new Date().toISOString()}});
    t.mock.timers.tick(150);
    event("parent",{type:"timeline",turnId:"turn",item:{type:"reasoning",text:"a"}});
    t.mock.timers.tick(3000);
    event("parent",{type:"timeline",turnId:"turn",item:{type:"reasoning",text:"a"+"x".repeat(111)}});
    for (let n=1; n<=12; n++) {
      event("parent",{type:"timeline",turnId:"turn",item:{type:"assistant_message",messageId:"m",text:"x".repeat(n*6)}});
      t.mock.timers.tick(50);
    }
    assert.ok(runtime.read("parent",3)!.liveTokPerSec! > 0);
    event("parent",{type:"permission_requested",request:{id:"permission"}});
    assert.equal(runtime.read("parent",3)!.summary.waiting,true);
    assert.equal(runtime.read("parent",3)!.liveTokPerSec,null);
    t.mock.timers.tick(1000);
    event("parent",{type:"permission_resolved",requestId:"permission"});
    assert.equal(runtime.read("parent",3)!.summary.userWaitMs,1000);
    event("parent",{type:"timeline",turnId:"turn",item:{type:"tool_call",detail:{type:"unknown"},name:"shell",callId:"call",status:"running"}});
    assert.equal(runtime.read("parent",3)!.summary.tooling,true);
    t.mock.timers.tick(600);
    event("parent",{type:"timeline",turnId:"turn",item:{type:"tool_call",detail:{type:"unknown"},name:"shell",callId:"call",status:"completed"}});
    event("worker",{type:"turn_started",turnId:"next-subturn"});
    assert.equal(runtime.read("parent",3)!.team?.running,1);
    assert.equal(runtime.read("parent",3)!.summary.delegated,true);
    t.mock.timers.tick(650);
    event("worker",{type:"turn_completed",turnId:"next-subturn"});
    assert.ok(runtime.read("parent",3)!.summary.delegatedMs >= 650);
    // A linked worker with no open panel watches only its active turn, including reordered
    // idle/terminal messages, and then leaves a scalar summary in the parent's team.
    put("otherChild",{status:"running",activeTurn:{turnId:"other",startedAt:new Date().toISOString()}});
    await new Promise(resolve=>setImmediate(resolve));
    assert.ok(streams.has("otherChild"));
    put("otherChild",{status:"idle",activeTurn:null});
    assert.ok(streams.has("otherChild"));
    event("otherChild",{type:"turn_completed",turnId:"other"});
    assert.equal(streams.has("otherChild"),false);
    assert.ok(runtime.read("parent",3)!.team?.members.some(member=>member.id==="otherChild" && !member.running));
    t.mock.timers.tick(500);
    event("parent",{type:"turn_completed",turnId:"turn",usage:{outputTokens:20,inputTokens:8}});
    assert.equal(runtime.read("parent",3)!.phase,"completed");
    assert.equal(recorded.length,1);
    assert.equal(recorded[0].agentId,"parent");
    assert.equal(recorded[0].observation.toolMs,600);
    assert.equal(recorded[0].observation.toolApproximate,undefined);
    assert.equal(recorded[0].observation.thinkingMs,3000);
    assert.equal(recorded[0].observation.thinkingRate,10);
    assert.ok(recorded[0].samples.every((s:any) => s.turnId === "turn" && s.tokensPerSecond > 0));
    cleanParent();
    const keepWorker = runtime.watch("worker", () => {});
    await Promise.resolve();
    assert.deepEqual([...streams.keys()],["worker"]);
    cleanWorker();
    keepWorker();
    await Promise.resolve();
    assert.equal(streams.size,0);

    // Reopening after the start gets the real turn boundary but never backfills unseen output.
    put("parent",{status:"running",activeTurn:{turnId:"later",startedAt:new Date(Date.now()-10_000).toISOString()}});
    const end = runtime.watch("parent",()=>{});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(runtime.read("parent",5)!.summary.partial,true);
    event("parent",{type:"turn_completed",turnId:"later",usage:{outputTokens:32}});
    assert.equal(recorded.length,1);
    runtime.remove("parent");
    assert.equal(streams.has("parent"),false);
    end();
  } finally { runtime.dispose(); }
});

test("a retained tab stops observing when host focus changes without React cleanup", async t => {
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: new Date("2026-11-01T00:00:00Z") });
  const composers = new Map([["first", {}], ["second", {}]]);
  const snapshots = new Map<string, AgentInfo>();
  const streams = new Map<string, (message: unknown) => void>();
  const recorded: unknown[] = [];
  let focusedId = "first";
  const runtime = createTurnSpeedRuntime({
    composers: (selector: { agentId: string } | { focused: true }) => [composers.get("agentId" in selector ? selector.agentId : focusedId)],
    paseo: { agents: { ref: (id: string) => ({
      refresh: async () => ({ agent: snapshots.get(id) }),
      timeline: { subscribe(listener: (message: unknown) => void) {
        streams.set(id, listener);
        return { ready: Promise.resolve(), release: async () => { streams.delete(id); } };
      } },
    }) } },
    rpc: async (method: { name: string }, input: unknown) => {
      if (method.name.endsWith(".record")) recorded.push(input);
      return { recorded: true, status: "ready", revision: "1", values: { calibration: {} } };
    },
  } as any);
  const event = (id: string, data: object) => streams.get(id)!({ event: data, timestamp: new Date().toISOString() });
  try {
    for (const id of composers.keys()) {
      const snapshot = { id, status: "idle" };
      snapshots.set(id, snapshot);
      runtime.upsert(snapshot);
      runtime.watch(id, () => {});
    }
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([...streams.keys()], ["first"]);
    event("first", { type: "turn_started", turnId: "leaving" });
    for (let chunk = 1; chunk <= 5; chunk++) {
      t.mock.timers.tick(60);
      event("first", { type: "timeline", turnId: "leaving", item: { type: "assistant_message", messageId: "m", text: "x".repeat(chunk * 40) } });
    }
    assert.ok(runtime.read("first", 5)!.summary.tokPerSecDecode! > 0);

    focusedId = "second";
    // The old effects and even its stream still exist until the next runtime poll.
    event("first", { type: "turn_completed", turnId: "leaving", usage: { outputTokens: 50 } });
    assert.deepEqual(recorded, []);
    t.mock.timers.tick(500);
    assert.deepEqual([...streams.keys()], ["second"]);
    assert.equal(runtime.read("first", 5), null);

    const running = { id: "first", status: "running", activeTurn: { turnId: "while-hidden", startedAt: new Date().toISOString() } };
    snapshots.set(running.id, running);
    runtime.upsert(running);
    focusedId = "first";
    t.mock.timers.tick(500);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([...streams.keys()], ["first"]);
    assert.equal(runtime.read("first", 5)!.summary.partial, true);
  } finally { runtime.dispose(); }
});

test("two retained idle tabs stop polling after a streamed turn and keep its final trend", t => {
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 0 });
  const schedule = globalThis.setInterval;
  let polls = 0;
  const intervals = t.mock.method(globalThis, "setInterval", (fn: () => void, ms: number) =>
    schedule(() => { polls++; fn(); }, ms));
  const clear = t.mock.method(globalThis, "clearInterval");
  const streams = new Map<string, (message: unknown) => void>();
  const runtime = createTurnSpeedRuntime({
    composers: (selector: { agentId?: string }) => [selector.agentId ?? "first"],
    paseo: { agents: { ref: (id: string) => ({
      refresh: async () => ({}),
      timeline: { subscribe(listener: (message: unknown) => void) {
        streams.set(id, listener);
        return { ready: Promise.resolve(), release: async () => { streams.delete(id); } };
      } },
    }) } },
    rpc: async () => ({ recorded: true, status: "ready", values: { calibration: {} } }),
  } as any);
  t.after(() => runtime.dispose());
  const event = (data: object) => streams.get("first")!({ event: data, timestamp: new Date().toISOString() });
  for (const id of ["first", "second"]) {
    runtime.upsert({ id, status: "idle" });
    runtime.watch(id, () => {});
  }
  t.mock.timers.tick(5_000);
  assert.equal(intervals.mock.callCount(), 0);
  assert.equal(polls, 0);

  const turnId = "streamed";
  event({ type: "turn_started", turnId });
  runtime.upsert({ id: "first", status: "running", activeTurn: { turnId, startedAt: new Date().toISOString() } });
  for (const length of [40, 120]) {
    t.mock.timers.tick(100);
    event({ type: "timeline", turnId, item: { type: "assistant_message", messageId: "m", text: "x".repeat(length) } });
    t.mock.timers.tick(400);
  }
  t.mock.timers.tick(500);
  assert.equal(polls, 3);
  const trend = [...runtime.read("first", 5)!.trend];
  assert.ok(trend.some(point => point !== null && point > 0));
  event({ type: "turn_completed", turnId });
  runtime.upsert({ id: "first", status: "idle", activeTurn: null });
  const completed = polls;
  t.mock.timers.tick(500);
  assert.ok(polls - completed <= 1);
  assert.equal(intervals.mock.callCount(), 1);
  assert.ok(clear.mock.calls.some(call => call.arguments[0] === intervals.mock.calls[0].result));
  const drained = polls;
  for (const ms of [5_000, 10_000]) {
    t.mock.timers.tick(ms);
    assert.equal(polls, drained);
    assert.deepEqual(runtime.read("first", 5)!.trend, trend);
  }
});

test("tool coverage survives provisional ends and resets for each new turn", async t => {
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 10_000 });
  const recorded: any[] = [];
  let receive!: (message: object) => void;
  const runtime = createTurnSpeedRuntime({
    paseo: { agents: { ref: () => ({
      refresh: async () => ({}),
      timeline: { subscribe(listener: typeof receive) {
        receive = listener;
        return { ready: Promise.resolve(), release: async () => {} };
      } },
    }) } },
    rpc: async (method: {name: string}, input: any) => {
      if (method.name.endsWith(".record")) recorded.push(input);
      return { recorded: true, status: "ready", values: { calibration: {} } };
    },
  } as any);
  t.after(() => runtime.dispose());
  runtime.watch("agent", () => {});
  await new Promise(resolve => setImmediate(resolve));
  for (const turnId of ["seed", "terminal", "anonymous", "open", "provisional", "complete"]) {
    const send = (type: string, item?: object) => receive({ event: { type, turnId, item }, timestamp: new Date().toISOString() });
    const call = (callId: string | undefined, status: string, name = "shell") =>
      send("timeline", { type: "tool_call", detail: { type: "unknown" }, name, callId, status });
    if (turnId === "seed") runtime.upsert({ id: "agent", status: "running",
      activeTurn: { turnId, startedAt: new Date(Date.now() - 1000).toISOString() } });
    else send("turn_started");
    call("a", "running");
    t.mock.timers.tick(1000);
    call("a", "completed");
    if (turnId === "anonymous") call(undefined, "completed");
    if (turnId === "terminal") call("b", "completed");
    if (turnId === "open" || turnId === "provisional") {
      call("b", "running");
      t.mock.timers.tick(100);
      if (turnId === "provisional") runtime.upsert({ id: "agent", status: "idle" });
    }
    if (turnId === "complete") {
      call("a", "completed");
      call("child", "completed", "sub_agent");
    }
    send("turn_completed");
    const observed = recorded.at(-1)?.observation;
    assert.equal(observed?.turnId, turnId);
    assert.equal(observed.toolMs, ["open", "provisional"].includes(turnId) ? 1100 : 1000);
    assert.equal(observed.toolApproximate, turnId === "complete" ? undefined : true, turnId);
    if (turnId === "seed") assert.deepEqual(recorded.at(-1).samples, []);
  }
});

test("a strict v0.9 host can still record the original observation after rejecting tool timings", async t => {
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 1000 });
  const attempts: any[] = [];
  let receive!: (message: object) => void;
  const runtime = createTurnSpeedRuntime({
    paseo: { agents: { ref: () => ({
      refresh: async () => ({}),
      timeline: { subscribe(listener: typeof receive) {
        receive = listener;
        return { ready: Promise.resolve(), release: async () => {} };
      } },
    }) } },
    rpc: async (method: {name: string}, input: any) => {
      if (!method.name.endsWith(".record")) return { status: "ready", values: { calibration: {} } };
      attempts.push(input);
      const legacy = ["turnId", "firstMs", "prompt", "cached"];
      if (Object.keys(input.observation).some(key => !legacy.includes(key))) throw new Error("Unrecognized key");
      return { recorded: true };
    },
  } as any);
  t.after(() => runtime.dispose());
  runtime.upsert({ id: "agent", status: "idle" });
  runtime.watch("agent", () => {});
  await new Promise(resolve => setImmediate(resolve));
  const send = (type: string, item?: object) => receive({ event: { type, turnId: "t", item }, timestamp: new Date().toISOString() });
  send("turn_started");
  t.mock.timers.tick(100);
  send("timeline", { type: "assistant_message", messageId: "m", text: "hello" });
  const call = { type: "tool_call", detail: { type: "unknown" }, name: "shell", callId: "id" };
  send("timeline", { ...call, status: "running" });
  t.mock.timers.tick(200);
  send("timeline", { ...call, status: "completed" });
  send("timeline", { ...call, callId: "other", status: "completed" });
  send("turn_completed");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0].observation.toolMs, 200);
  assert.equal(attempts[0].observation.toolApproximate, true);
  assert.ok(!("toolMs" in attempts[1].observation));
  assert.ok(!("toolApproximate" in attempts[1].observation));
  assert.deepEqual(attempts[1].samples, attempts[0].samples);
  assert.equal(attempts[1].observation.firstMs, 100);
});

test("runtime and completion hook exclude questions and agree on tool coverage and the AGY model in either order", async t => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now });
  const dir = await mkdtemp(join(tmpdir(), "kit-runtime-"));
  const history = createPerformanceHistory(dir);
  const diagnostics = createSessionDiagnostics(history, async (session, turn) => {
    const request = (conversation: string, model: string, last: number, tokens: number) => ({
      conversation, model, first: last, last, hour: Math.floor(last / 3600000) * 3600000, day: "", file: "",
      input: 0, cached: 0, output: tokens, cost: 0, requests: 1, firstSeconds: 0, firstSamples: 0,
      decodeSeconds: 0, decodedTokens: 0, thinkingSamples: 1, thinkingTokens: tokens, thinkingMs: 1000,
    });
    return agyRequestPerformance([request(session, "A", now - 30000, 20), request(session, "B", now, 80),
      request("past", "A", now - dayMs, 10), request("past", "B", now - dayMs, 40)], session, Date.now(), turn);
  });
  const speed = createSessionSpeed({ store: createUsageStore("UTC", dir), onObservation: diagnostics.observed });
  t.after(async () => { await speed.stop(); await diagnostics.stop(); await rm(dir, { recursive: true, force: true }); });
  const scenarios: { scenario: string; questionId?: string; execId?: string; name?: string }[] = [
    { scenario: "folded" }, { scenario: "pair" }, { scenario: "first" }, { scenario: "none" }, { scenario: "delegate" },
    { scenario: "named-only", questionId: "q" },
    { scenario: "anonymous-only", questionId: "" },
    { scenario: "named-anonymous", questionId: "q", execId: "" },
    { scenario: "anonymous-named", questionId: "", execId: "e" },
    { scenario: "named-named", questionId: "q", execId: "e" },
    { scenario: "anonymous-anonymous", questionId: "", execId: "" },
    { scenario: "ask-user", questionId: "q", name: "ASKUSERQUESTION" },
    { scenario: "request-input", questionId: "", execId: "e", name: "Request_User_Input" },
  ];
  for (const { scenario, questionId, execId, name = "ask_question" } of scenarios) for (const clientFirst of [true, false]) {
    const id = scenario + clientFirst, turnId = "t2";
    const target = { provider: "antigravity", sessionId: id };
    const agent = { id, status: "idle", provider: target.provider, persistence: target, runtimeInfo: { sessionId: id, model: "B" } };
    let receive!: (event: object) => void;
    const entries: { item: object; timestamp: string; turnId: string; turnMetrics?: object[] }[] = [];
    const paseo = { agents: { ref: () => ({ refresh: async () => ({ agent }), timeline: {
      subscribe(fn: typeof receive) { receive = fn; return { ready: Promise.resolve(), release: async () => {} }; },
      refetch: async () => ({ agent, entries, epoch: "e", hasOlder: false }),
    } }) } };
    const reports: ReturnType<typeof recordSessionSpeedRpc.input.parse>[] = [];
    const runtime = createTurnSpeedRuntime({ paseo, rpc: async (method: { name: string }, input: unknown) => {
      if (method.name === recordSessionSpeedRpc.name) reports.push(recordSessionSpeedRpc.input.parse(input));
      return { recorded: true, status: "ready", values: { calibration: {} } };
    } } as never);
    try {
      runtime.upsert(agent);
      runtime.watch(id, () => {});
      await new Promise(resolve => setImmediate(resolve));
      const send = (type: string, item?: object) => {
        const timestamp = new Date().toISOString();
        if (item) entries.push({ item, turnId, timestamp });
        receive({ event: { type, turnId, item }, timestamp });
      };
      const call = (status: string, name = "shell", callId = "") => send("timeline", { type: "tool_call", name, status,
        detail: { type: "unknown" }, ...(scenario === "pair" ? {} : { callId }) });
      send("turn_started");
      if (scenario === "first") call("completed");
      t.mock.timers.tick(100);
      send("timeline", { type: "assistant_message", text: "answer" });
      if (scenario === "pair") call("running");
      if (scenario === "delegate") {
        call("running", "sub_agent");
        assert.equal(runtime.read(id, 3)?.summary.delegated, true);
      }
      if (questionId !== undefined) {
        call("running", name, questionId);
        t.mock.timers.tick(200);
        call("completed", name, questionId);
      }
      if (execId !== undefined) call("running", "exec", execId);
      t.mock.timers.tick(500);
      if (execId !== undefined) call("completed", "exec", execId);
      if (scenario === "pair" || scenario === "folded") call("completed");
      if (scenario === "delegate") {
        call("completed", "sub_agent");
        assert.equal(runtime.read(id, 3)?.summary.delegated, false);
      }
      entries.at(-1)!.turnMetrics = [{ label: "Model", value: "A" }];
      send("turn_completed");
      assert.equal(reports.length, 1, id);
      const report = reports[0];
      const streamed = scenario === "pair" || execId !== undefined;
      const approximate = scenario === "pair" || execId === "";
      assert.equal(report.observation?.toolMs, streamed ? 500 : undefined, id);
      assert.equal(report.observation?.toolApproximate, approximate ? true : undefined, id);
      await speed.complete(paseo as never, id, turnId);
      const client = async () => assert.ok(await speed.record(report));
      const hook = async () => {
        diagnostics.end(paseo as never, id, turnId);
        await t.waitFor(async () => assert.equal((await history.read(target)).turn?.values.thinking?.value, 20));
      };
      for (const write of clientFirst ? [client, hook] : [hook, client]) await write();
      const { turn, baseline } = await diagnostics.read(paseo as never, target);
      assert.equal(turn?.model, "A", id);
      assert.equal(turn?.values.thinking?.value, 20);
      assert.deepEqual(baseline.thinking, point(10, "requests", 1000));
      const measured = questionId !== undefined ? streamed : scenario !== "none";
      const timed = measured && scenario !== "first";
      const timing = point(500, streamed ? "clientStream" : "observed");
      if (!streamed || approximate) timing.approximate = true;
      assert.deepEqual(turn?.values.toolTime, timed ? timing : undefined, id);
      assert.deepEqual(turn?.values.success, measured ? point(1, "observed") : undefined);
      assert.equal(turn?.missing?.toolTime, timed ? undefined : measured ? "unreported" : "no-tools");
      assert.equal(turn?.missing?.success, measured ? undefined : "no-tools");
    } finally { runtime.dispose(); }
  }
});
