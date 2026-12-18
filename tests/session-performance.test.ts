import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createPerformanceHistory, createSessionDiagnostics } from "../plugins/ccusage-stats/server/performance-history";
import { activityPhase, agyWindow, agyRequestPerformance, dayMs, diagnoseTurn, point, type Row, type TurnSample } from "../plugins/ccusage-stats/server/performance";
import { createAgentRoster, executionMode, resolveLocalListenAddress } from "../plugins/ccusage-stats/server/agent-roster";
import { createSessionSpeed } from "../plugins/ccusage-stats/server/session-speed";
import { observeTurn } from "../plugins/ccusage-stats/server/turn-observation";
import type { UsageObservation } from "../plugins/ccusage-stats/server/antigravity-attribution";
import { recordSessionSpeedRpc } from "../plugins/ccusage-stats/shared/speed";
import { diagnosticsRpc, rosterRpc } from "../plugins/ccusage-stats/shared/performance";
import { CCUSAGE_SETTINGS } from "../plugins/ccusage-stats/shared/settings";

const now = Date.parse("2026-12-01T12:00:00Z");
const stamp = (ms: number) => new Date(now + ms).toISOString();
function row(ms: number, item: Partial<Row["item"]>, seq = 1): Row {
  return { item, timestamp: stamp(ms), provider: "antigravity", turnId: "turn", seqStart: seq, seqEnd: seq } as Row;
}
function tool(ms: number, id: string, status: string, name = "shell") {
  return row(ms, { type: "tool_call", callId: id, name, status } as Partial<Row["item"]>);
}
const info = { id: "turn", at: now, start: now, complete: true };

test("TTFT survives zero output-rate samples; request average is a separate measurement", () => {
  const footer = row(750, { type: "assistant_message", text: "answer" });
  footer.turnMetrics = [{ label: "TTFT", value: "85 ms" }, { label: "Average TTFT", value: "0.3s" }, { label: "Steps", value: "3" }];
  const turn = diagnoseTurn([], footer, info);
  assert.equal(turn.values.first?.value, 85);
  assert.equal(turn.values.stepFirst?.value, 300);
  assert.equal(turn.values.output, undefined);
  assert.equal(recordSessionSpeedRpc.input.safeParse({ agentId: "a", observation: { turnId: "t", firstMs: 0 }, samples: [] }).success, true);
  assert.equal(recordSessionSpeedRpc.input.safeParse({ agentId: "a", samples: [] }).success, false);
  assert.equal(CCUSAGE_SETTINGS.schema.parse({speedPillBasis:"first"}).speedPillBasis, "first");
  assert.equal(diagnoseTurn([{...footer, seqEnd:2}], undefined, info).values.first, undefined);
  assert.equal(diagnoseTurn([footer], undefined, { ...info, complete:false }).values.first, undefined);
});

test("parallel tools, repeated updates and canceled or interactive calls keep correct time and success denominators", () => {
  const rows = [tool(100,"a","running"),tool(125,"a","running"),tool(150,"b","running"),tool(200,"a","completed"),
    tool(201,"a","completed"),tool(300,"b","failed"),tool(310,"c","running"),tool(330,"c","canceled"),
    tool(350,"q","running","ask_question"),tool(850,"q","completed","ask_question")];
  const {values} = diagnoseTurn(rows, undefined, info);
  assert.equal(values.toolTime?.value, 220);
  assert.deepEqual(values.success, point(0.5, "observed", 2, 2));
  assert.equal(activityPhase("running", false, rows.slice(0,3)), "tool");
  assert.equal(activityPhase("running", true, rows), "waiting");
  assert.equal(activityPhase("idle", false, rows), "idle");
  assert.equal(activityPhase("running", false, [row(500,{type:"reasoning",text:"h"})]),"generating");
  assert.equal(activityPhase("running", false, []),"working");
});

test("stream sequence verifies first content, times reasoning and never invents TTFT after a reconnect", async () => {
  type Handle = Parameters<typeof observeTurn>[0];
  type Message = Parameters<Parameters<Handle["timeline"]["subscribe"]>[0]>[0];
  let receive!: (ev: Message) => void, released = 0;
  const h = { timeline: { subscribe(fn: typeof receive) { receive = fn; return { ready: Promise.resolve(), release: async()=>{ released++; } }; } },
    refresh: async()=>({agent:{activeTurn:{turnId:"turn",startedAt:stamp(0)}}}) } as unknown as Handle;
  const probe = observeTurn(h, "turn", now);
  const chunks = [row(200,{type:"reasoning",text:"a"},2),row(8500,{type:"reasoning",text:"abc"},3)];
  await Promise.resolve();
  for (const r of chunks) receive({event:{type:"timeline",item:r.item,turnId:"turn"},timestamp:r.timestamp,seq:r.seqStart} as Message);
  const merged = [{...chunks[1],seqStart:2,seqEnd:3}];
  assert.equal(probe.measures(merged,true).first?.value,200);
  assert.ok(probe.thinking()!.value>0);
  assert.equal(probe.measures([{...merged[0],seqStart:1}],true).first,undefined);
  for (const r of [tool(8700,"a","running"),tool(8800,"a","completed"),tool(8900,"b","failed")])
    receive({event:{type:"timeline",item:r.item,turnId:"turn"},timestamp:r.timestamp} as Message);
  assert.deepEqual(probe.measures(merged,true).toolTime, {...point(100,"observed"),approximate:true});
  receive({event:{type:"replacement",epoch:"new"}} as Message);
  assert.deepEqual(probe.measures(merged,true),{});
  probe.stop(); assert.equal(released,1);
});

test("14-day reference is durable, weighted, idempotent and scoped to model, provider, measurement basis and previous UTC days", async () => {
  const dir = await mkdtemp(join(tmpdir(),"kit-perf-"));
  let store = createPerformanceHistory(dir,()=>now);
  const key = {provider:"agy",sessionId:"root"};
  async function put(id: string, time: number, value: number, weight = 1, provider = "agy", model = "m", basis: "observed" | "requests" = "observed") {
    await store.save({provider,sessionId:id === "current" ? "root" : "other"}, {id,model,at:time,values:{success:point(value,basis,weight,weight)}});
  }
  try {
    await put("old",now-14*dayMs,1,2); await put("old",now-14*dayMs,1,2);
    await put("loss",now-dayMs,0,1);
    await put("out",now-15*dayMs,0,37); await put("today",now-1000,0,37);
    await put("different",now-dayMs,0,37,"codex"); await put("model",now-dayMs,0,37,"agy","another");
    await put("method",now-dayMs,0,37,"agy","m","requests"); await put("current",now,1,1);
    await store.close(); store=createPerformanceHistory(dir,()=>now);
    const value=await store.read(key);
    assert.equal(value.turn?.id,"current"); assert.equal(value.baseline.success?.value,2/3); assert.equal(value.baseline.success?.samples,3);
    await store.save(key,{id:"current",model:"m",at:now,values:{first:point(10,"provider")}});
    await store.save(key,{id:"current",model:"m",at:now,values:{first:point(90,"observed")}});
    assert.equal((await store.read(key)).turn?.values.first?.value,10);
  } finally {await store.close();await rm(dir,{recursive:true,force:true});}
});

function request(conversation: string, at: number, partial: Partial<UsageObservation> = {}): UsageObservation {
  return {
    conversation,hour:Math.floor(at/3600000)*3600000,first:at,last:at,day:"",file:"",model:"m",requests:1,cost:0,
    input:90,cached:10,output:10,firstSamples:1,firstSeconds:0.4,decodeSeconds:1,decodedTokens:10,decodeSamples:1,...partial
  };
}

test("AGY request history uses the latest session/model hour, with token/time rather than percentage averages", () => {
  const agy=agyRequestPerformance([request("here",now,{thinkingTokens:60,thinkingMs:2000,thinkingSamples:1,tier:"priority",tierAt:now}),
    request("other",now-dayMs),request("older",now-2*dayMs,{cached:90,input:810,decodeSeconds:4,decodedTokens:90,firstSamples:3,firstSeconds:3}),
    request("ignore",now-dayMs,{model:"other"})],"here",now)!;
  assert.equal(agy.mode,"Fast");assert.equal(agy.values.thinking?.value,30);
  assert.equal(agy.baseline.first?.value,850);assert.equal(agy.baseline.output?.value,20);assert.equal(agy.baseline.cache?.value,0.1);
  assert.equal(agyRequestPerformance([],"missing",now),null);
});

test("managed and provider-owned children share one roster, including active children of idle parents", async () => {
  type Roster = ReturnType<typeof createAgentRoster>;
  const base = {provider:"codex",model:"m",options:{service_tier:"priority"},labels:{},status:"idle",pendingPermissions:[],persistence:null};
  const agents=[{...base,id:"root",title:"Root"}, {...base,id:"child",title:"Child",status:"running",labels:{"paseo.parent-agent-id":"root"},persistence:{provider:"codex",sessionId:"same"}},
    {...base,id:"elsewhere",title:"Elsewhere"}];
  const client={connect:async()=>{},close:async()=>{},getConnectionState:()=>({status:"connected"}),listProviderSubagents:async(id:string)=>({
    subagents:id==="root"?[{id:"same",title:"Duplicate",status:"running",provider:"codex"}]:
      id==="elsewhere"?[{id:"native",title:"Worker",status:"running",provider:"codex"}]:[]}),
    fetchProviderSubagentTimeline:async()=>({rows:[tool(12,"t","running")]})};
  const roster=createAgentRoster(async()=>client as never);
  const api={agents:{list:async()=>({entries:agents.map(agent=>({agent})),pageInfo:{}}),ref:()=>({address:{serverId:"host"}})}} as unknown as Parameters<Roster["read"]>[0];
  const session=await roster.read(api,"root","session");
  assert.deepEqual(session.members.map(m=>m.title),["Root","Child"]);
  assert.equal(session.members[0].mode,"Fast");
  const active=await roster.read(api,"root","active");
  assert.deepEqual(active.members.map(m=>[m.title,m.phase]),[["Child","working"],["Worker","tool"]]);
  assert.equal(executionMode({}),null);
  await roster.stop();
});

test("opening diagnostics backfills native TTFT even when old turns only report latency", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kit-perf-backfill-"));
  const history = createPerformanceHistory(dir);
  const diagnostics = createSessionDiagnostics(history);
  const t = Date.now(), provider = "claude", target = { provider, sessionId: "current" };
  const agent = (sessionId: string) => ({ id: sessionId, updatedAt: new Date(t).toISOString(), provider, persistence: { provider, sessionId } });
  const api = { agents: {
    list: async () => ({ entries: [{ agent: agent("older") }], pageInfo: {} }),
    ref: (sessionId: string) => ({
      refresh: async () => ({ agent: agent(sessionId) }),
      timeline: { refetch: async () => ({ agent: agent(sessionId), epoch: "one", hasOlder: false, entries: [
        { ...row(0, {type: "assistant_message", text: ""}), timestamp: new Date(t - 2 * dayMs).toISOString(),
          turnMetrics: [{ label: "TTFT", value: "0.3s" }, { label: "Model", value: "m" }] },
      ] }) },
    }),
  } } as unknown as Parameters<typeof diagnostics.read>[0];
  try {
    await history.save(target, { id: "only-latency", at: t, model: "m", values: { first: point(150, "provider") } });
    await diagnostics.read(api, target, true);
    let current = await history.read(target);
    for (let n = 0; n < 20 && !current.baseline.first; n++) {
      await new Promise(resolve => setTimeout(resolve, 10));
      current = await history.read(target);
    }
    assert.equal(current.baseline.first?.value, 300);
    assert.equal(current.baseline.first?.samples, 1);
    assert.equal(current.turn?.values.output, undefined);
  } finally {
    await diagnostics.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("stock AGY roster follows local parent chains and drops stale or unrelated worker records", async () => {
  const root = "70707070-1234-4321-beef-708090a0b0c0";
  const at = Date.now();
  const activities = new Map([
    ["generating", {parent:root,phase:"generating" as const,at,model:"agy-model"}],
    ["tools", {parent:"generating",phase:"tool" as const,at,model:"tool-model"}],
    ["expired", {parent:root,phase:"tool" as const,at:at-310000,model:"stale"}],
    ["other", {parent:"another-root",phase:"tool" as const,at,model:"unrelated"}],
  ]);
  const api = { agents:{ ref:()=>({address:{serverId:"host"}}), list:async()=>({entries:[{agent:{
    id:"p",title:"Parent",model:"model",provider:"antigravity",status:"idle",persistence:{provider:"antigravity",sessionId:root}
  }}],pageInfo:{}}) } } as unknown as Parameters<ReturnType<typeof createAgentRoster>["read"]>[0];
  const roster = createAgentRoster(async()=>undefined, undefined, ()=>({activities,requests:new Map()}));
  try {
    const {members} = await roster.read(api,"p","session");
    assert.deepEqual(members.map(m=>[m.model,m.phase]),[["model","idle"],["agy-model","generating"],["tool-model","tool"]]);
    assert.equal(members[2].parent,members[1].id);
  } finally {await roster.stop();}
});

test("stopping a roster while agent enumeration is pending prevents new connections", async () => {
  let release!: () => void, connects = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const roster = createAgentRoster(async () => { connects++; return undefined; });
  const api = { agents: { ref: () => ({ address: { serverId: "host" } }), list: async () => {
    await gate; return { entries: [], pageInfo: {} };
  } } } as any;
  const reading = roster.read(api, "root", "session");
  await roster.stop(); release(); await reading;
  assert.equal(connects, 0);
  await roster.read(api, "root", "session");
  assert.equal(connects, 0);
});

test("resolveLocalListenAddress allows local NIC IPv4/IPv6 (Tailscale) and rejects remote addresses", () => {
  const ifaces = {
    lo: [
      { address: "127.0.0.1", netmask: "255.0.0.0", family: "IPv4" as const, mac: "00:00:00:00:00:00", internal: true, cidr: "127.0.0.1/8" },
      { address: "::1", netmask: "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", family: "IPv6" as const, mac: "00:00:00:00:00:00", internal: true, cidr: "::1/128", scopeid: 0 },
    ],
    tailscale0: [
      { address: "100.100.33.2", netmask: "255.255.255.255", family: "IPv4" as const, mac: "00:00:00:00:00:00", internal: false, cidr: "100.100.33.2/32" },
      { address: "fd7a:115c:a1e0::2", netmask: "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", family: "IPv6" as const, mac: "00:00:00:00:00:00", internal: false, cidr: "fd7a:115c:a1e0::2/128", scopeid: 0 },
    ],
    eth0: [
      { address: "fe80::1", netmask: "ffff:ffff:ffff:ffff::", family: "IPv6" as const, mac: "aa:bb:cc:dd:ee:ff", internal: false, cidr: "fe80::1/64", scopeid: 2 },
    ],
  };

  assert.equal(resolveLocalListenAddress("100.100.33.2:6767", ifaces), "100.100.33.2:6767");
  assert.equal(resolveLocalListenAddress("[fd7a:115c:a1e0::2]:6767", ifaces), "[fd7a:115c:a1e0::2]:6767");
  assert.equal(resolveLocalListenAddress("[FD7A:115C:A1E0:0:0:0:0:2]:6767", ifaces), "[FD7A:115C:A1E0:0:0:0:0:2]:6767");
  assert.equal(resolveLocalListenAddress("[fe80::1%eth0]:6767", ifaces), "[fe80::1%eth0]:6767");
  assert.equal(resolveLocalListenAddress("[fe80::1%2]:6767", ifaces), "[fe80::1%2]:6767");
  assert.equal(resolveLocalListenAddress("127.0.0.1:6767", ifaces), "127.0.0.1:6767");
  assert.equal(resolveLocalListenAddress("127.0.0.2:6767", ifaces), "127.0.0.2:6767");
  assert.equal(resolveLocalListenAddress("0.0.0.0:6767", ifaces), "127.0.0.1:6767");
  assert.equal(resolveLocalListenAddress("localhost:6767", ifaces), "127.0.0.1:6767");
  assert.equal(resolveLocalListenAddress("6767", ifaces), "127.0.0.1:6767");
  assert.equal(resolveLocalListenAddress("[::1]:6767", ifaces), "[::1]:6767");
  assert.equal(resolveLocalListenAddress("[::]:6767", ifaces), "[::1]:6767");
  assert.equal(resolveLocalListenAddress("/tmp/paseo.sock", ifaces), "/tmp/paseo.sock");
  assert.equal(resolveLocalListenAddress("unix:///tmp/paseo.sock", ifaces), "unix:///tmp/paseo.sock");

  // Remote or malformed addresses must be rejected.
  assert.equal(resolveLocalListenAddress("100.100.33.99:6767", ifaces), undefined);
  assert.equal(resolveLocalListenAddress("203.0.113.10:6767", ifaces), undefined);
  assert.equal(resolveLocalListenAddress("[2001:db8::1]:6767", ifaces), undefined);
  assert.equal(resolveLocalListenAddress("[fe80::1%wlan0]:6767", ifaces), undefined);
  assert.equal(resolveLocalListenAddress("evil.example.com:6767", ifaces), undefined);
  assert.equal(resolveLocalListenAddress("100.100.33.2:0", ifaces), undefined);
  assert.equal(resolveLocalListenAddress("100.100.33.2:65536", ifaces), undefined);
  assert.equal(resolveLocalListenAddress("", ifaces), undefined);
  assert.equal(resolveLocalListenAddress(undefined, ifaces), undefined);
});

test("SDK provider_subagents events are consumed even when initial daemon snapshot connection is unavailable", async () => {
  type Roster = ReturnType<typeof createAgentRoster>;
  let listener: { snapshot?: () => void; update?: (ev: any) => void } | undefined;
  let released = 0;
  const base = { provider: "codex", model: "gpt-6.2-sol", options: {}, labels: {}, status: "idle", pendingPermissions: [], persistence: null };
  const agyUuid = "70707070-1234-4321-beef-708090a0b0c1";
  const agents = [
    { ...base, id: "root", title: "Root" },
    { ...base, id: "elsewhere", title: "Elsewhere" },
    { ...base, id: "agy-parent", title: "AGY Parent", provider: "antigravity", persistence: { provider: "antigravity", sessionId: "70707070-1234-4321-beef-708090a0b0c0" } },
  ];
  const activities = new Map([
    [agyUuid, { parent: "70707070-1234-4321-beef-708090a0b0c0", phase: "generating" as const, at: Date.now(), model: "gemini-4-neon" }],
  ]);
  const api = {
    agents: {
      list: async () => ({ entries: agents.map(agent => ({ agent })), pageInfo: {} }),
      ref: () => ({ address: { serverId: "host" } }),
    },
    observeEvents: () => ({
      subscribe(handlers: typeof listener) {
        listener = handlers;
        return () => {};
      },
      release: async () => { released++; },
    }),
  } as unknown as Parameters<Roster["read"]>[0];

  const roster = createAgentRoster(async () => undefined, undefined, () => ({ activities, requests: new Map() }));
  try {
    // First read establishes SDK subscription; the optional daemon wire is unavailable.
    const initial = await roster.read(api, "root", "session");
    assert.equal(initial.partial, false);
    assert.deepEqual(initial.members.map(m => m.title), ["Root"]);
    assert.ok(listener?.update);

    // Emit SDK subagent upsert + timeline events without any daemon snapshot wire.
    listener.update({
      type: "agent.provider_subagents.update",
      payload: {
        kind: "upsert",
        subagent: { id: "sub-1", parentAgentId: "root", provider: "codex", title: "Stream Worker", status: "running" },
      },
    });
    listener.update({
      type: "agent.provider_subagents.update",
      payload: {
        kind: "timeline",
        parentAgentId: "root",
        subagentId: "sub-1",
        provider: "codex",
        item: { type: "tool_call", callId: "c1", name: "shell", status: "running" },
        timestamp: stamp(250),
      },
    });
    listener.update({
      type: "agent.provider_subagents.update",
      payload: {
        kind: "upsert",
        subagent: { id: "sub-2", parentAgentId: "elsewhere", provider: "codex", title: "Idle Parent Worker", status: "running" },
      },
    });

    const session = await roster.read(api, "root", "session");
    assert.equal(session.partial, false);
    assert.deepEqual(session.members.map(m => [m.title, m.phase]), [["Root", "idle"], ["Stream Worker", "tool"]]);

    const active = await roster.read(api, "root", "active");
    assert.equal(active.partial, true);
    assert.deepEqual(active.members.map(m => [m.title, m.phase]), [
      ["AGY · 70707070", "generating"],
      ["Idle Parent Worker", "working"],
      ["Stream Worker", "tool"],
    ]);

    // Terminal AGY event via SDK stream must override stale disk activity even without wire.
    listener.update({
      type: "agent.provider_subagents.update",
      payload: {
        kind: "upsert",
        subagent: { id: agyUuid, parentAgentId: "agy-parent", provider: "antigravity", title: "Done AGY", status: "completed" },
      },
    });
    const agySession = await roster.read(api, "agy-parent", "session");
    assert.deepEqual(agySession.members.map(m => m.title), ["AGY Parent"]);
    const activeAfterAgyDone = await roster.read(api, "root", "active");
    assert.deepEqual(activeAfterAgyDone.members.map(m => [m.title, m.phase]), [
      ["Idle Parent Worker", "working"],
      ["Stream Worker", "tool"],
    ]);

    // Removal event clears the stream-cached child.
    listener.update({
      type: "agent.provider_subagents.update",
      payload: { kind: "remove", parentAgentId: "root", subagentId: "sub-1" },
    });
    const afterRemove = await roster.read(api, "root", "session");
    assert.deepEqual(afterRemove.members.map(m => m.title), ["Root"]);
  } finally {
    await roster.stop();
    assert.equal(released, 1);
  }
});

test("speed setting toggle on -> off -> on recovers agent-roster and keeps stop() terminal", async () => {
  type Roster = ReturnType<typeof createAgentRoster>;
  let connects = 0, closes = 0, subscriptions = 0, releases = 0;
  const base = { provider: "codex", model: "m", options: {}, labels: {}, status: "running", pendingPermissions: [], persistence: null };
  const agents = [{ ...base, id: "root", title: "Root" }];
  const makeWire = () => ({
    connect: async () => {},
    close: async () => { closes++; },
    getLastServerInfoMessage: () => ({ serverId: "host" }),
    getConnectionState: () => ({ status: "connected" }),
    listProviderSubagents: async () => ({
      subagents: [{ id: "worker-1", title: "Worker", status: "running", provider: "codex" }],
    }),
    fetchProviderSubagentTimeline: async () => ({ rows: [tool(12, "t", "running")] }),
  });
  const roster = createAgentRoster(async () => { connects++; return makeWire() as never; });
  const api = {
    agents: {
      list: async () => ({ entries: agents.map(agent => ({ agent })), pageInfo: {} }),
      ref: () => ({
        address: { serverId: "host" },
        timeline: { refetch: async () => ({ entries: [] }) },
      }),
    },
    observeEvents: () => {
      subscriptions++;
      return {
        subscribe: () => () => {},
        release: async () => { releases++; },
      };
    },
  } as unknown as Parameters<Roster["read"]>[0];

  try {
    // 1. ON: initial roster read returns root + subagent.
    const first = await roster.read(api, "root", "session");
    assert.deepEqual(first.members.map(m => m.title), ["Root", "Worker"]);
    assert.equal(connects, 1);
    assert.equal(subscriptions, 1);

    // 2. OFF (pause): releases connection & subscription; read returns empty.
    await roster.pause();
    assert.equal(closes, 1);
    assert.equal(releases, 1);
    const paused = await roster.read(api, "root", "session");
    assert.deepEqual(paused, { members: [], partial: false });
    assert.equal(connects, 1);

    // 3. ON (resume): reconnects, re-subscribes, and restores full roster.
    roster.resume();
    const recovered = await roster.read(api, "root", "session");
    assert.deepEqual(recovered.members.map(m => m.title), ["Root", "Worker"]);
    assert.equal(connects, 2);
    assert.equal(subscriptions, 2);

    // 4. Second OFF -> ON cycle recovers cleanly too.
    await roster.pause();
    roster.resume();
    const secondRecovery = await roster.read(api, "root", "session");
    assert.deepEqual(secondRecovery.members.map(m => m.title), ["Root", "Worker"]);
    assert.equal(connects, 3);
    assert.equal(subscriptions, 3);
  } finally {
    await roster.stop();
  }

  // After terminal stop(), resume() must not resurrect the roster.
  roster.resume();
  const afterStop = await roster.read(api, "root", "session");
  assert.deepEqual(afterStop, { members: [], partial: true });
  assert.equal(connects, 3);
});

test("plugin server settings toggle on -> off -> on restores rosterRpc (1 -> 0 -> 1) and registers addHook", async () => {
  const { default: contribute } = await import("../plugins/ccusage-stats/index.server");
  const { rosterRpc } = await import("../plugins/ccusage-stats/shared/performance");
  const { CCUSAGE_SETTINGS } = await import("../plugins/ccusage-stats/shared/settings");

  const handlers = new Map<string, (input: any, ctx: any) => Promise<any>>();
  const hooks = new Map<string, (event: any, ctx: any) => Promise<any>>();
  let speedListener: ((state: any) => void) | undefined;
  let speedValue = true;

  const server = {
    registerSettings(def: any) {
      if (def.id === CCUSAGE_SETTINGS.id) {
        return {
          read: async () => ({ status: "ready" as const, values: { showSessionSpeed: speedValue, speedPillBasis: "live", speedWindowSeconds: 5 } }),
          subscribe(fn: (state: any) => void) {
            speedListener = fn;
            return async () => {};
          },
        };
      }
      return {
        read: async () => ({ status: "ready" as const, values: { overrides: {} } }),
        subscribe: () => async () => {},
      };
    },
    handle(rpc: any, fn: any) {
      handlers.set(rpc.name, fn);
    },
    addHook(name: string, fn: any) {
      hooks.set(name, fn);
      return () => { hooks.delete(name); };
    },
  };

  const dispose = contribute(server as any);
  try {
    assert.ok(hooks.has("agent.turn.before"), "must register agent.turn.before via addHook");
    assert.ok(hooks.has("agent.turn.after"), "must register agent.turn.after via addHook");
    const rosterHandler = handlers.get(rosterRpc.name);
    assert.ok(rosterHandler, "must register rosterRpc handler");

    const paseo = {
      agents: {
        list: async () => ({
          entries: [{ agent: { id: "a1", title: "Primary", provider: "grok", model: "grok-4.5", status: "idle", labels: {}, options: {}, pendingPermissions: [], persistence: null } }],
          pageInfo: {},
        }),
        ref: () => ({ address: { serverId: "host" }, current: () => undefined }),
      },
    };

    // ON -> 1 member
    const r1 = await rosterHandler({ agentId: "a1", scope: "session" }, { paseo });
    assert.equal(r1.members.length, 1);
    assert.equal(r1.members[0].id, "a1");

    // OFF -> 0 members
    speedValue = false;
    speedListener?.({ status: "ready", values: { showSessionSpeed: false, speedPillBasis: "live", speedWindowSeconds: 5 } });
    const r2 = await rosterHandler({ agentId: "a1", scope: "session" }, { paseo });
    assert.equal(r2.members.length, 0);

    // ON again -> 1 member restored (no permanent stop regression)
    speedValue = true;
    speedListener?.({ status: "ready", values: { showSessionSpeed: true, speedPillBasis: "live", speedWindowSeconds: 5 } });
    const r3 = await rosterHandler({ agentId: "a1", scope: "session" }, { paseo });
    assert.equal(r3.members.length, 1);
    assert.equal(r3.members[0].id, "a1");
  } finally {
    await dispose();
  }
});

test("old RPC shapes remain valid and observations can contain just tool or thinking measurements", () => {
  assert.equal(rosterRpc.input.parse({agentId:"a"}).scope, "session");
  assert.equal(rosterRpc.input.parse({agentId:"a",scope:"active"}).scope,"active");
  const turn = { id:"t",at:now,model:null,values:{} };
  assert.deepEqual(diagnosticsRpc.output.parse({ turn, baseline:{} }).turn,turn);
  const valid = (fields: object) => recordSessionSpeedRpc.input.safeParse({agentId:"a",samples:[],observation:{turnId:"t",...fields}}).success;
  assert.ok(valid({toolMs:0}) && valid({thinkingRate:10,thinkingMs:500}));
  assert.ok(!valid({toolMs:-1}) && !valid({thinkingMs:500}) && !valid({thinkingRate:Infinity}));
});

test("partial and folded tool windows, reasoning stalls and real absences are distinct", () => {
  const reasoning = (at:number) => row(at,{type:"reasoning",text:String(at)});
  const values = (...rows:Row[]) => diagnoseTurn(rows,undefined,info).values;
  assert.deepEqual(values(tool(10,"a","running"), tool(40,"a","completed"),tool(50,"b","failed")).toolTime,
    {...point(30,"observed"),approximate:true});
  assert.deepEqual(values(tool(10,"a","running"), tool(40,"a","completed"),tool(50,"","completed")).toolTime,
    {...point(30,"observed"),approximate:true});
  assert.deepEqual(values(reasoning(1),tool(501,"a","completed")).toolTime,{...point(500,"observed"),approximate:true});
  const partial = diagnoseTurn([tool(1,"a","running"),tool(101,"a","completed")],undefined,{...info,complete:false});
  assert.deepEqual(partial.values.toolTime,{...point(100,"observed"),approximate:true});
  assert.equal(partial.missing?.thinking,undefined);
  assert.equal(values(reasoning(1),tool(600002,"a","completed")).toolTime,undefined);
  assert.ok(values(reasoning(1),reasoning(15001)).thinking);
  assert.equal(values(reasoning(1),reasoning(15002)).thinking,undefined);
  assert.equal(values(reasoning(1),tool(50,"a","completed"),reasoning(500)).thinking,undefined);
  assert.equal(values(row(1,{type:"assistant_message",text:"a"}),row(3000,{type:"assistant_message",text:"ab"})).output,undefined);
  const no = diagnoseTurn([tool(5,"q","completed","ask_question")],undefined,info);
  assert.equal(no.missing?.thinking,"no-thinking");
  assert.equal(no.missing?.success,"no-tools");
  assert.equal(no.missing?.toolTime,"no-tools");
});

test("tool coverage takes precedence over stream rank in either completion order", async t => {
  const dir = await mkdtemp(join(tmpdir(), "kit-tool-order-"));
  const history = createPerformanceHistory(dir, () => now), diagnostics = createSessionDiagnostics(history);
  t.after(async () => { await diagnostics.stop(); await rm(dir, { recursive: true, force: true }); });
  for (const serverPartial of [true, false]) for (const clientPartial of [true, false]) for (const clientFirst of [true, false]) {
    const sessionId = JSON.stringify({ serverPartial, clientPartial, clientFirst });
    const target = { provider: "codex", sessionId };
    const rows = [tool(0, "a", "running"), tool(1000, "a", "completed")];
    if (serverPartial) rows.push(tool(1100, "b", "completed"));
    const server = () => history.save(target, diagnoseTurn(rows, undefined, info));
    const client = () => diagnostics.observed(target, { at: now, model: null }, recordSessionSpeedRpc.input.parse({
      agentId: "agent", samples: [], observation: { turnId: info.id, toolMs: 980, ...(clientPartial ? { toolApproximate: true } : {}) },
    }));
    for (const write of clientFirst ? [client, server] : [server, client]) await write();
    const result = (await history.read(target)).turn?.values.toolTime;
    const expected = !serverPartial && clientPartial ? point(1000, "observed") : point(980, "clientStream");
    if (serverPartial && clientPartial) expected.approximate = true;
    assert.deepEqual(result, expected, sessionId);
  }
});

test("missing-only turns survive SQLite and retain the highest-ranked baseline until a matching basis exists", async t => {
  const dir = await mkdtemp(join(tmpdir(),"kit-missing-"));
  const history = createPerformanceHistory(dir,()=>now), diagnostics = createSessionDiagnostics(history);
  t.after(async()=>{await diagnostics.stop();await rm(dir,{recursive:true,force:true});});
  const target = {provider:"test",sessionId:"s"}, model="m";
  for (const [id, basis, samples] of [["a","provider",1],["b","clientStream",3],["c","response",2]] as const)
    await history.save(target,{id,at:now-dayMs,model,values:{toolTime:point(75,basis,1,samples)}});
  await history.save(target,diagnoseTurn([],undefined,{...info,model}));
  const saved = await history.read(target);
  assert.equal(saved.turn?.missing?.toolTime,"no-tools");
  assert.equal(saved.baseline.toolTime?.basis,"response");
  await diagnostics.observed(target,{at:now,model},{agentId:"a",samples:[],observation:{turnId:"turn",toolMs:0,thinkingRate:25,thinkingMs:500}});
  const merged = await history.read(target);
  assert.equal(merged.turn?.missing?.thinking,undefined);
  assert.equal(merged.turn?.missing?.toolTime,undefined);
  assert.equal(merged.turn?.values.toolTime?.value,0);
  assert.equal(merged.turn?.values.thinking?.value,25);
  assert.equal(merged.baseline.toolTime?.basis,"clientStream");
  await history.save(target,{id:"next",at:now+1,model,values:{toolTime:point(123,"observed")}});
  assert.equal((await history.read(target)).baseline.toolTime?.basis,"response");
});

test("AGY fills a missing session, enriches estimates, preserves provider points and matches models", async t => {
  const dir = await mkdtemp(join(tmpdir(),"kit-agy-"));
  const target = {provider:"antigravity",sessionId:"s"};
  const history = createPerformanceHistory(dir,()=>now);
  const native = { model:"m",at:now,mode:null,requests:2,values:{first:point(30,"requests"),cache:point(.5,"countedCache"),
    thinking:point(12,"requests"),output:point(20,"decode")},baseline:{thinking:point(8,"requests",500,3),cache:point(.4,"countedCache")} };
  const diagnostics = createSessionDiagnostics(history,async id=>id==="s"?native:null);
  t.after(async()=>{await diagnostics.stop();await rm(dir,{recursive:true,force:true});});
  const read = () => diagnostics.read({} as never,target);
  const initial = await read();
  assert.equal(initial.turn?.model,"m");
  assert.deepEqual(initial.turn?.values,native.values);
  assert.equal(initial.baseline.thinking?.samples,3);
  await history.save(target,{id:"old",at:now-dayMs,model:"m",values:{cache:point(.3,"countedCache")}});
  await history.save(target,{id:"current",at:now+100,model:"m",values:{first:point(10,"provider"),output:point(1,"estimated")},missing:{thinking:"no-thinking"}});
  const enriched = await read();
  assert.equal(enriched.turn?.values.first?.value,10);
  assert.equal(enriched.turn?.values.output?.value,20);
  assert.equal(enriched.turn?.missing?.thinking,undefined);
  assert.equal(enriched.baseline.cache?.value,.3);
  // Two archives can include the same hourly bucket. Only the independent SQLite baseline counts.
  for (const id of ["archived-a","archived-b"]) {
    await history.save(target, { id, at: now - dayMs, model: "m", values: {} },
      { at: now - dayMs, model: "m", values: native.values });
  }
  assert.deepEqual((await read()).baseline.thinking,native.baseline.thinking);
  await history.save(target,{id:"new",at:now+200,model:"different",values:{first:point(123,"provider")}});
  assert.equal((await read()).turn?.values.thinking,undefined);
  assert.equal((await read()).baseline.thinking,undefined);
});

test("AGY selects the closest hour for the turn and computes its model baseline independently", async t => {
  const dir = await mkdtemp(join(tmpdir(), "kit-agy-models-"));
  const history = createPerformanceHistory(dir, () => now);
  const model = "gemini-2.5-pro", at = now - dayMs;
  const target = { provider: "antigravity", sessionId: "mixed" };
  const sample = { model, thinkingMs: 1000, thinkingTokens: 25, thinkingSamples: 1 };
  const observations = [
    request("mixed", at - 5000, { ...sample, firstSeconds: .12, decodedTokens: 50, cached: 90 }),
    request("mixed", at + 30000, { model: "B" }),
    request("other", now - 14 * dayMs, sample), request("mixed", now - 2 * dayMs, sample),
    request("other", now - 15 * dayMs, sample), request("other", now, sample),
    request("other", now - 2 * dayMs, { model: "B" }),
  ];
  const native = async (session: string, turn?: Parameters<typeof agyRequestPerformance>[3]) =>
    agyRequestPerformance(observations, session, now, turn);
  const diagnostics = createSessionDiagnostics(history, native);
  t.after(async () => { await diagnostics.stop(); await rm(dir, { recursive: true, force: true }); });
  const latest = await native("mixed");
  assert.equal(latest?.model, "B");
  assert.equal(latest?.baseline.first?.samples, 1);
  const acrossHours = agyRequestPerformance([...observations, request("mixed", at + 10000, sample)],
    "mixed", now, { at, model });
  assert.equal(acrossHours?.values.first?.value, 120);
  assert.equal(acrossHours?.baseline.first?.samples, 3);
  const read = () => diagnostics.read({} as never, target);
  const save = (id: string, model: string | null, at: number) =>
    history.save(target, { id, model, at, values: { success: point(1, "observed") } });
  await save("unknown", null, at);
  assert.equal((await read()).turn?.model, model);
  await save("known", model, at + 25000);
  const current = await read();
  assert.equal(current.turn?.id, "known");
  for (const [key, value] of [["first", 120], ["output", 50], ["thinking", 25], ["cache", .5]] as const) {
    assert.equal(current.turn?.values[key]?.value, value, key);
    assert.equal(current.baseline[key]?.samples, 2, key);
  }
  await save("outside", model, now);
  const outside = await read();
  assert.equal(outside.turn?.values.first, undefined);
  assert.equal(outside.baseline.first?.samples, 3);
  observations.push(request("mixed", now - 1000, { model: "B" }));
  assert.equal((await read()).baseline.first?.samples, 3);
  const other = { ...target, sessionId: "other-session" };
  await history.save(other, { id: "old", model, at, values: { success: point(1, "observed") } });
  observations.push(request(other.sessionId, now, { model: "B" }));
  assert.equal((await diagnostics.read({} as never, other)).turn?.model, "B");
});

test("AGY capture archives the matching model and cold timeline recovery keeps its baseline", async t => {
  const dir = await mkdtemp(join(tmpdir(), "kit-agy-capture-"));
  const history = createPerformanceHistory(dir, () => now);
  const provider = "antigravity", model = "A";
  const observations = [request("live", now - 60000, { model }), request("live", now, { model: "B" }),
    request("past", now - dayMs, { model })];
  const diagnostics = createSessionDiagnostics(history, async (session, turn) =>
    agyRequestPerformance(observations, session, now, turn));
  t.after(async () => { await diagnostics.stop(); await rm(dir, { recursive: true, force: true }); });
  const api = { agents: { ref: (id: string) => {
    const agent = { id, provider, persistence: { provider, sessionId: id }, model: "B" };
    const footer = { ...row(-30000, { type: "assistant_message", text: "answer" }), turnMetrics: [{ label: "Model", value: model }] };
    return { refresh: async () => ({ agent }), timeline: { refetch: async () => ({ agent, entries: [footer], epoch: "a", hasOlder: false }) } };
  } } } as never;
  diagnostics.end(api, "live", "turn");
  const target = { provider, sessionId: "live" };
  await t.waitFor(async () => assert.ok((await history.read(target)).turn));
  assert.equal((await history.read(target)).turn?.values.first?.value, 400);
  const cold = await diagnostics.read(api, { agentId: "cold" });
  assert.equal(cold.turn?.model, model);
  assert.equal(cold.turn?.values.first, undefined);
  assert.equal(cold.baseline.first?.samples, 1);
  assert.equal((await history.read({ provider, sessionId: "cold" })).turn?.values.first, undefined);
});

test("native Grok and Codex logs supply completed turns, thinking bounds and historical baselines", async t => {
  const dir = await mkdtemp(join(tmpdir(),"kit-native-"));
  const prev = {...process.env};
  process.env.GROK_HOME = process.env.CODEX_HOME = dir;
  const history = createPerformanceHistory(dir,()=>now), diagnostics = createSessionDiagnostics(history);
  t.after(async()=>{
    for (const key of ["GROK_HOME","CODEX_HOME"]) if (prev[key] === undefined) delete process.env[key]; else process.env[key] = prev[key];
    await diagnostics.stop();await rm(dir,{recursive:true,force:true});
  });
  const api = {agents:{list:async()=>({entries:[],pageInfo:{}})}} as never;
  const folder = join(dir,"sessions","project","export");
  await mkdir(folder,{recursive:true});
  const lines = (rows:unknown[]) => rows.map(r=>JSON.stringify(r)).join("\n")+"\n";
  await writeFile(join(folder,"updates.jsonl"),lines([now-dayMs,now,now+1].map((at,i)=>({params:{sessionId:"s",_meta:{agentTimestampMs:at},
    update:{sessionUpdate:i===2?"turn_failed":"turn_completed",durationMs:2000,ttftMs:150,usage:{modelUsage:{m:{inputTokens:100,cachedReadTokens:70,outputTokens:100}}}}}}))));
  const grok = await diagnostics.read(api,{provider:"grok",sessionId:"s"});
  assert.equal(grok.turn?.values.first?.value,150);
  assert.equal(grok.turn?.values.cache?.value,.7);
  assert.equal(grok.turn?.values.output?.value,50);
  assert.equal(grok.baseline.output?.samples,1);
  const sessionId = "10000000-0000-4000-8000-000000000009";
  await mkdir(join(dir,"archived_sessions"));
  const events = (base:number, n:number, turn_id:string, timing=true) => {
    const ev = (type:string,payload:object,ms:number) => ({type,payload,timestamp:new Date(base+ms).toISOString()});
    return [ev("event_msg",{type:"task_started",turn_id},0),ev("turn_context",{model:"m",turn_id},0),
      ...(timing?[ev("event_msg",{type:"item_completed",item:{type:"Reasoning"},started_at_ms:base+200,completed_at_ms:base+1200},1200)]:[]),
      ev("token_usage_record",{response_id:turn_id,usage:{output_tokens:100,reasoning_output_tokens:n},timings:{streaming_ms:2000}},2200),
      ev("event_msg",{type:"task_complete"},2300)];
  };
  await writeFile(join(dir,"archived_sessions","rollout-test-"+sessionId+".jsonl"),lines([
    ...events(now-2*dayMs,30,"thinking"),...events(now-dayMs,40,"fallback",false),...events(now-3000,0,"plain",false)]));
  const codex = await diagnostics.read(api,{provider:"codex",sessionId});
  assert.equal(codex.turn?.missing?.thinking,"no-thinking");
  assert.equal(codex.turn?.missing?.toolTime,"no-tools");
  assert.equal(codex.turn?.missing?.success,"no-tools");
  assert.equal(codex.baseline.thinking?.value,30);
  const {readCodexRolloutSpeed} = await import("../plugins/ccusage-stats/server/codex-speed");
  const fallback = (await readCodexRolloutSpeed(sessionId)).performances.find(p=>p.id==="fallback");
  assert.equal(fallback?.values.thinking?.value,20);
  assert.equal(fallback?.values.thinking?.approximate,true);
});

test("session roster distinguishes missing CLI access from truncated pages and failed reads", async t => {
  let cursor: string | undefined;
  let page = 0;
  let running = false;
  let listener: any;
  const api = {
    agents: {
      ref: () => ({ address: { serverId: "host" }, timeline: { refetch: async () => { throw Error("offline"); } } }),
      list: async () => ({
        entries: [{ agent: { id: "r", provider: "codex", status: running ? "running" : "idle", activeTurn: { turnId: "t" } } }],
        pageInfo: { nextCursor: cursor === "more" ? String(++page) : cursor },
      }),
    },
    observeEvents: () => ({ subscribe(handlers: any) { listener = handlers; return () => {}; }, release: async () => {} }),
  } as never;
  const unavailable = createAgentRoster(async () => undefined);
  const fail = async () => { throw Error("timeout"); };
  const wire = createAgentRoster(async () => ({
    close: async () => {}, getConnectionState: () => ({ status: "connected" }),
    listProviderSubagents: fail, fetchProviderSubagentTimeline: fail,
  }) as never);
  t.after(async () => { await unavailable.stop(); await wire.stop(); });
  assert.equal((await unavailable.read(api, "r")).partial, false);
  cursor = "loop";
  assert.equal((await unavailable.read(api, "r")).partial, true);
  cursor = "more";
  assert.equal((await unavailable.read(api, "r")).partial, true);
  assert.equal(page, 16);
  cursor = undefined;
  running = true;
  assert.equal((await unavailable.read(api, "r")).partial, true);
  running = false;
  assert.equal((await wire.read(api, "r", "session")).partial, false);
  assert.equal((await wire.read(api, "r", "active")).partial, true);
  listener.update({ type: "agent.provider_subagents.update", payload: { kind: "upsert",
    subagent: { parentAgentId: "r", id: "sub", status: "running", provider: "codex" } } });
  assert.equal((await wire.read(api, "r")).partial, true);
  listener.update({ type: "agent.provider_subagents.update", payload: { kind: "timeline",
    parentAgentId: "r", subagentId: "sub", timestamp: stamp(1), item: tool(1,"c","running").item } });
  const cached = await wire.read(api, "r");
  assert.equal(cached.partial, false);
  assert.equal(cached.members[1].phase, "tool");
});

test("an idle session tolerates an unsupported or empty provider list", async t => {
  const api = { agents: {
    ref: () => ({ address: { serverId: "host" } }),
    list: async () => ({ entries: [{ agent: { id: "r", provider: "codex", status: "idle" } }], pageInfo: {} }),
  } } as never;
  for (const listProviderSubagents of [undefined, () => { throw Error("unsupported"); }, async () => ({ subagents: [] })]) {
    const roster = createAgentRoster(async () => ({
      close: async () => {}, getConnectionState: () => ({ status: "connected" }), listProviderSubagents,
    }) as never);
    t.after(() => roster.stop());
    assert.equal((await roster.read(api, "r", "session")).partial, false);
  }
});

test("AGY completion archives native observations and clears contradictory missing reasons", async t => {
  const dir = await mkdtemp(join(tmpdir(), "kit-agy-archive-"));
  const history = createPerformanceHistory(dir, () => now);
  const target = { provider: "antigravity", sessionId: "a" };
  const agent = { provider: target.provider, persistence: target, model: "m" };
  const values = { thinking: point(35, "requests", 400, 1), cache: point(.7, "countedCache", 100) };
  const diagnostics = createSessionDiagnostics(history, async () => ({ at: now, model: "m", mode: null, requests: 1, values, baseline: {} }));
  t.after(async () => { await diagnostics.stop(); await rm(dir, { recursive: true, force: true }); });
  const api = { agents: { ref: () => ({
    refresh: async () => ({ agent }),
    timeline: { refetch: async () => ({ agent, entries: [row(0, { type: "assistant_message", text: "text" })], epoch: "a", hasOlder: false }) },
  }) } } as never;
  diagnostics.end(api, "r", "turn");
  await t.waitFor(async () => assert.equal((await history.read(target)).turn?.values.thinking?.value, 35));
  const saved = await history.read(target);
  assert.equal(saved.turn?.missing?.thinking, undefined);
  assert.equal(saved.turn?.missing?.success, "no-tools");
  assert.equal(saved.turn?.missing?.output, "unreported");
  assert.deepEqual(saved.turn?.values.cache, values.cache);
  assert.ok(diagnosticsRpc.output.safeParse(saved).success);
});

test("anonymous calls retain decisions, infer only bounded windows and pair by name in the stream", () => {
  const text = row(0, { type: "assistant_message", text: "start" });
  for (const status of ["completed", "failed", "running", "canceled"]) {
    const call = tool(600000, "", status);
    const decided = status === "completed" || status === "failed";
    const turn = diagnoseTurn([text, call], undefined, info);
    assert.deepEqual(turn.values.success, decided ? point(Number(status === "completed"), "observed") : undefined);
    assert.deepEqual(turn.values.toolTime, decided ? { ...point(600000, "observed"), approximate: true } : undefined);
    assert.notEqual(turn.missing?.toolTime, "no-tools");
    assert.notEqual(turn.missing?.success, "no-tools");
  }
  assert.equal(diagnoseTurn([text, tool(600001, "", "failed")], undefined, info).values.toolTime, undefined);
  const rows = [tool(10, "", "running"), tool(20, "", "running", "read"), tool(30, "", "failed", "read")];
  assert.equal(activityPhase("running", false, rows), "tool");
  const partial = diagnoseTurn(rows, undefined, info);
  assert.deepEqual(partial.values.toolTime, { ...point(10, "observed"), approximate: true });
  rows.push(tool(50, "", "completed"));
  const turn = diagnoseTurn(rows, undefined, info);
  assert.deepEqual(turn.values.success, point(.5, "observed", 2, 2));
  assert.deepEqual(turn.values.toolTime, { ...point(40, "observed"), approximate: true });
  let receive!: (event: object) => void;
  const probe = observeTurn({ refresh: async () => ({}), timeline: { subscribe(fn: typeof receive) {
    receive = fn;
    return { ready: Promise.resolve(), release: async () => {} };
  } } } as never, "turn", now);
  for (const r of rows) receive({ event: { type: "timeline", item: r.item, turnId: "turn" }, timestamp: r.timestamp });
  assert.deepEqual(probe.measures([], true).toolTime, turn.values.toolTime);
  assert.equal(probe.phase(), "working");
  probe.stop();
});

const agyModel = "gemini-2.5-pro";
function mixedRequests(session: string, at: number, delay: number) {
  return [
    request(session, at - 30000, { model: agyModel, decodedTokens: 42 }),
    request(session, at + delay, { model: "other", decodedTokens: 99 }),
    request("past", now - 14 * dayMs, { model: agyModel, decodedTokens: 21, decodeSamples: 3 }),
    request("past", now - dayMs, { model: "other", decodedTokens: 55 }),
  ];
}

test("cold diagnostics recover the last inactive turn before consulting the multi-model AGY fallback", async t => {
  const dir = await mkdtemp(join(tmpdir(), "kit-cold-"));
  const history = createPerformanceHistory(dir, () => now);
  const at = now - 3600000;
  let delay = 10000;
  const diagnostics = createSessionDiagnostics(history, async (session, turn) =>
    agyRequestPerformance(mixedRequests(session, at, delay), session, now, turn));
  t.after(async () => { await diagnostics.stop(); await rm(dir, { recursive: true, force: true }); });
  for (const byId of [true, false]) for (const scenario of ["near", "boundary", "late", "empty", "error", "external"]) {
    if (byId && scenario === "external") continue;
    delay = scenario === "late" ? agyWindow + 1 : scenario === "boundary" ? agyWindow : 10000;
    const target = { provider: "antigravity", sessionId: scenario + byId };
    const agent = { id: "agent", persistence: target, runtimeInfo: { model: "other" }, activeTurn: { turnId: "open" } };
    const footer = { ...row(at - now, { type: "assistant_message", text: "done" }), turnId: "t2",
      turnMetrics: [{ label: "Model", value: agyModel }] };
    const active = { ...footer, turnId: "open" };
    const limits: number[] = [];
    const api = { agents: {
      list: async () => ({ entries: scenario === "external" ? [] : [{ agent }], pageInfo: {} }),
      ref: () => ({ refresh: async () => ({ agent }), timeline: { refetch: async ({ limit }: { limit: number }) => {
        limits.push(limit);
        if (scenario === "error") throw new Error("offline");
        const entries = scenario === "empty" || limit === 32 ? [active] : [footer, active];
        return { agent, entries, epoch: "epoch", hasOlder: false };
      } } }),
    } } as never;
    const input = byId ? { agentId: agent.id } : target;
    const result = diagnosticsRpc.output.parse(await diagnostics.read(api, input));
    const recovered = ["near", "boundary", "late"].includes(scenario);
    assert.equal((await history.read(target)).turn?.id, recovered ? "t2" : undefined, target.sessionId);
    const real = recovered && scenario !== "late";
    assert.equal(result.turn?.id, real ? "t2" : "agy:" + (at + delay));
    assert.equal(result.turn?.model, real ? agyModel : "other");
    assert.equal(result.turn?.values.output?.value, real ? 42 : 99);
    assert.equal(result.baseline.output?.samples, real ? 3 : 1);
    if (recovered) {
      assert.ok(limits.includes(64) && limits.includes(128));
      limits.length = 0;
      await diagnostics.read(api, input);
      assert.deepEqual(limits, []);
    }
  }
});

test("cold recovery pages past active tools and keeps both the displayed footer and canonical tool rows", async t => {
  const at = now - 3600000;
  // 64 + 7 * 128 - 1 active rows leave the footer at the start of a page, apart from its tools.
  for (const count of [64, 959]) for (const byId of [true, false]) {
    const dir = await mkdtemp(join(tmpdir(), "kit-paged-"));
    const history = createPerformanceHistory(dir, () => now);
    const diagnostics = createSessionDiagnostics(history, async (session, turn) =>
      agyRequestPerformance(mixedRequests(session, at, 10000), session, now, turn));
    t.after(async () => { await diagnostics.stop(); await rm(dir, { recursive: true, force: true }); });
    const target = { provider: "antigravity", sessionId: "paged" + count + byId };
    const agent = { id: "agent", persistence: target, runtimeInfo: { model: "other" }, activeTurn: { turnId: "open" } };
    const rows = [
      row(at - now - 900, { type: "user_message", text: "prompt" }),
      tool(at - now - 800, "exec", "running"), tool(at - now - 100, "exec", "completed"),
      row(at - now, { type: "assistant_message", text: "done" }),
      ...Array.from({ length: count }, (_, i) => tool(at - now + i + 1, String(i), "running")),
    ].map((r, i) => ({ ...r, turnId: i < 4 ? "done" : "open", seqStart: i + 1, seqEnd: i + 1 }));
    let before = 0;
    type Fetch = { direction: string; limit: number; cursor?: { seq: number }; projection?: string };
    const api = { agents: {
      list: async () => ({ entries: [{ agent }], pageInfo: {} }),
      ref: () => ({ refresh: async () => ({ agent }), timeline: { refetch: async ({ direction, limit, cursor, projection }: Fetch) => {
        const end = direction === "before" ? cursor!.seq - 1 : rows.length;
        if (direction === "before" && !projection) before++;
        const start = Math.max(0, end - limit);
        const entries = rows.slice(start, end).map(r => !projection && r.seqStart === 4
          ? { ...r, turnMetrics: [{ label: "Model", value: agyModel }] } : r);
        return { agent, entries, epoch: "e", hasOlder: start > 0, startCursor: { epoch: "e", seq: start + 1 } };
      } } }),
    } } as never;
    const result = diagnosticsRpc.output.parse(await diagnostics.read(api, byId ? { agentId: agent.id } : target));
    assert.equal(result.turn?.id, "done", target.sessionId);
    assert.ok(before >= (count === 64 ? 1 : 7));
    assert.equal(result.turn.model, agyModel);
    assert.deepEqual(result.turn.values.toolTime, point(700, "observed"));
    assert.deepEqual(result.turn.values.success, point(1, "observed"));
    assert.deepEqual(result.turn.values.output, point(42, "decode"));
    assert.deepEqual(result.baseline.output, point(21, "decode", 1, 3));
    assert.equal((await history.read(target)).turn?.values.output?.value, 42);
  }
});

test("cold recovery excludes both active IDs and rejects discontinuous pages before saving", async t => {
  const dir = await mkdtemp(join(tmpdir(), "kit-page-guards-"));
  const history = createPerformanceHistory(dir, () => now);
  const diagnostics = createSessionDiagnostics(history);
  t.after(async () => { await diagnostics.stop(); await rm(dir, { recursive: true, force: true }); });
  for (const fault of ["none", "session", "epoch", "reset", "gap", "staleCursor", "repeat", "forward", "canonical"]) {
    const target = { provider: "antigravity", sessionId: fault };
    const agent = { id: "agent", persistence: target, activeTurn: { turnId: "open" } };
    const entry = (turnId: string) => ({ ...row(0, { type: "assistant_message", text: "answer" }), turnId });
    let calls = 0;
    const api = { agents: { ref: () => ({ refresh: async () => ({ agent }), timeline: {
      refetch: async ({ direction, projection }: { direction: string; projection?: string }) => {
        calls++;
        if (direction === "tail") return { agent, entries: [entry("open")], epoch: "e", hasOlder: true,
          startCursor: { epoch: "e", seq: 5 } };
        const persistence = fault === "session" ? { ...target, sessionId: "different" } : target;
        const epoch = fault === "epoch" || fault === "canonical" && projection ? "changed" : "e";
        return { agent: { ...agent, persistence, activeTurn: { turnId: "next" } }, epoch,
          entries: ["done", "open", "next"].map(entry), hasOlder: false,
          reset: fault === "reset", staleCursor: fault === "staleCursor", gap: fault === "gap",
          startCursor: { epoch, seq: fault === "repeat" ? 5 : fault === "forward" ? 6 : 2 } };
      },
    } }) } } as never;
    await diagnostics.read(api, { agentId: agent.id });
    assert.equal((await history.read(target)).turn?.id, fault === "none" ? "done" : undefined, fault);
    assert.equal(calls, fault === "none" || fault === "canonical" ? 3 : 2, fault);
  }
});

test("AGY matches the closed interval of an hourly bucket, including archived observations", async t => {
  const dir = await mkdtemp(join(tmpdir(), "kit-bucket-"));
  const history = createPerformanceHistory(dir, () => now);
  t.after(async () => { await history.close(); await rm(dir, { recursive: true, force: true }); });
  const first = now - 3300000, last = now - 900000;
  const bucket = request("s", last, { first, requests: 2 });
  for (const at of [first - agyWindow - 1, first - agyWindow, first + 100, last + agyWindow, last + agyWindow + 1]) {
    const match = at >= first - agyWindow && at <= last + agyWindow;
    const turn = { id: "turn", at, model: "m", values: { success: point(1, "observed") } };
    const native = agyRequestPerformance([bucket], "s", now, turn)!;
    assert.equal(native.requests, match ? 2 : 0);
    const target = { provider: "antigravity", sessionId: String(at) };
    await history.save(target, turn, native);
    assert.equal((await history.read(target)).turn?.values.first?.value, match ? 400 : undefined);
  }
});

test("speed RPC reports prefer a turn footer and later snapshots cannot move the model or AGY baseline", async t => {
  const dir = await mkdtemp(join(tmpdir(), "kit-model-order-"));
  const history = createPerformanceHistory(dir, () => now);
  const at = now - 60000;
  const diagnostics = createSessionDiagnostics(history, async (session, turn) =>
    agyRequestPerformance(mixedRequests(session, at, 10000), session, now, turn));
  const speed = createSessionSpeed({ now: () => at, onObservation: diagnostics.observed });
  t.after(async () => { await speed.stop(); await diagnostics.stop(); await rm(dir, { recursive: true, force: true }); });
  for (const clientFirst of [true, false]) for (const earlyFooter of [true, false]) {
    const id = JSON.stringify({ clientFirst, earlyFooter });
    const target = { provider: "antigravity", sessionId: id };
    const agent = { id, persistence: target, runtimeInfo: { model: "other" } };
    const footer = { ...row(at - now, { type: "assistant_message", text: "answer" }), turnId: "t2",
      turnMetrics: [{ label: "Model", value: agyModel }] };
    const api = { agents: { ref: () => ({ refresh: async () => ({ agent }), timeline: {
      refetch: async ({ limit }: { limit: number }) => ({ agent, epoch: "e", hasOlder: false, entries: [
        { ...footer, turnId: "t1", turnMetrics: [{ label: "Model", value: "previous" }] },
        limit === 24 && !earlyFooter ? { ...footer, turnMetrics: undefined } : footer,
      ] }),
    } }) } } as never;
    const payload = recordSessionSpeedRpc.input.parse({ agentId: id, samples: [], observation: { turnId: "t2", firstMs: 123 } });
    await speed.complete(api, id, "t2");
    const client = async () => assert.ok(await speed.record(payload));
    const hook = async () => {
      diagnostics.end(api, id, "t2");
      await t.waitFor(async () => assert.equal((await history.read(target)).turn?.missing?.success, "no-tools"));
    };
    if (clientFirst) {
      await client();
      assert.equal((await history.read(target)).turn?.model, earlyFooter ? agyModel : "other");
      await hook();
    } else { await hook(); await client(); }
    await diagnostics.observed(target, { at, model: "late" }, payload);
    const result = diagnosticsRpc.output.parse(await diagnostics.read(api, target));
    assert.equal(result.turn?.model, agyModel, id);
    assert.equal(result.turn?.values.output?.value, 42);
    assert.equal(result.baseline.output?.samples, 3);
    assert.equal((await history.read(target)).turn?.values.output?.value, 42);
  }
});

test("fallback models are sticky until a turn model replaces them and evicts the old AGY archive", async t => {
  const dir = await mkdtemp(join(tmpdir(), "kit-fallback-"));
  const history = createPerformanceHistory(dir, () => now);
  const diagnostics = createSessionDiagnostics(history);
  t.after(async () => { await diagnostics.stop(); await rm(dir, { recursive: true, force: true }); });
  const target = { provider: "antigravity", sessionId: "session" };
  const at = now - dayMs;
  const report = (model: string | null) => diagnostics.observed(target, { at, model }, {
    agentId: "a", samples: [], observation: { turnId: "turn", firstMs: 120 },
  });
  await report(null);
  await report("B");
  await history.save(target, diagnoseTurn([], undefined, { ...info, at, model: "B" }),
    { model: "B", at, values: { output: point(99, "decode") } });
  await report("C");
  const before = await history.read(target);
  assert.equal(before.turn?.model, "B");
  assert.equal(before.turn?.values.output?.value, 99);
  assert.ok(diagnosticsRpc.output.safeParse(before).success);
  const reference = { ...target, sessionId: "reference" };
  await history.save(reference, { id: "today", model: "B", at: now, values: { first: point(30, "clientStream") } });
  assert.deepEqual((await history.read(reference)).baseline, { first: point(120, "clientStream") });
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(dir, (await readdir(dir)).find(name => name.endsWith(".sqlite"))!), { readOnly: true });
  try {
    const stored = () => JSON.parse(String(db.prepare("SELECT metrics FROM turns WHERE session=?").get(target.sessionId)?.metrics));
    assert.equal(stored()._fallbackModel, true);
    assert.equal(stored()._agy.model, "B");
    const footer = row(-dayMs, { type: "assistant_message", text: "answer" });
    footer.turnMetrics = [{ label: "Model", value: "A" }];
    await history.save(target, diagnoseTurn([], footer, { ...info, at, complete: false }));
    await report("B");
    assert.equal((await history.read(target)).turn?.model, "A");
    assert.equal(stored()._fallbackModel, undefined);
    assert.equal(stored()._agy, undefined);
    assert.deepEqual((await history.read(reference)).baseline, {});
  } finally { db.close(); }
});

test("Codex attributes each request gap to executions, excluding questions and ambiguous waits", async t => {
  const { readCodexRolloutSpeed } = await import("../plugins/ccusage-stats/server/codex-speed");
  const dir = await mkdtemp(join(tmpdir(), "kit-codex-gaps-"));
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = dir;
  const history = createPerformanceHistory(dir, () => now);
  t.after(async () => {
    if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous;
    await history.close(); await rm(dir, { recursive: true, force: true });
  });
  const sessionId = "10000000-0000-4000-8000-000000000011";
  await mkdir(join(dir, "archived_sessions"));
  const lines: string[] = [];
  function rollout(turn_id: string, steps: string[][], eventOnly = false) {
    let at = 0;
    const emit = (type: string, payload: object, offset = 0) =>
      lines.push(JSON.stringify({ type, payload, timestamp: stamp(at + offset) }));
    const request = (step: number) => emit("token_usage_record", {
      response_id: turn_id + step, model: "m", usage: { output_tokens: 10 }, duration_ms: 200,
    });
    emit("event_msg", { type: "task_started", turn_id });
    for (const [i, names] of steps.entries()) {
      at += 200;
      const calls = names.map((name, j) => ({ name, call_id: i + "-" + j }));
      for (const call of calls) if (!eventOnly) emit("response_item", { type: "function_call", ...call }, -10);
      request(i);
      if (eventOnly) for (const call of calls) emit("event_msg", { type: "item_started", item: { type: "DynamicToolCall", ...call } });
      at += names.every(name => name === "exec") ? 432 : 821;
      for (const { name, call_id } of calls) {
        if (turn_id !== "Request_User_Input") emit("event_msg", { type: "item_completed", item: {
          type: "DynamicToolCall", call_id, status: name === "exec" ? "completed" : "failed",
        } });
        if (!eventOnly) emit("response_item", { type: "function_call_output", call_id });
      }
    }
    at += 200;
    request(steps.length);
    emit("event_msg", { type: "task_complete", turn_id });
  }
  const questions = ["Request_User_Input", "ASK_QUESTION", "AskUserQuestion"];
  for (const name of questions) rollout(name, [[name]], name === "ASK_QUESTION");
  rollout("split", [["exec"], ["request_user_input"]]);
  rollout("reverse", [["ask_question"], ["exec"]]);
  rollout("mixed", [["exec", "AskUserQuestion"]]);
  rollout("exec", [["exec"]]);
  await writeFile(join(dir, "archived_sessions", "rollout-test-" + sessionId + ".jsonl"), lines.join("\n"));
  const { performances } = await readCodexRolloutSpeed(sessionId);
  assert.equal(performances.length, 7);
  for (const sample of performances) for (const nativeFirst of [true, false]) {
    const target = { provider: "codex", sessionId: sample.id + nativeFirst };
    const onlyQuestion = questions.includes(sample.id);
    const client = { ...info, id: sample.id, model: null, values: onlyQuestion ? { first: point(10, "clientStream") }
      : { toolTime: point(395, "clientStream") } };
    for (const data of nativeFirst ? [sample, client] : [client, sample]) await history.save(target, data);
    const { turn } = await history.read(target);
    if (onlyQuestion) {
      assert.equal(turn?.missing?.toolTime, "no-tools", sample.id);
      assert.equal(turn?.missing?.success, "no-tools");
      assert.equal(turn?.values.toolTime, undefined);
      assert.equal(turn?.values.success, undefined);
    } else {
      assert.deepEqual(turn?.values.success, point(1, "observed"), sample.id);
      assert.deepEqual(turn?.values.toolTime, sample.id === "mixed" ? point(395, "clientStream") : point(432, "provider"), sample.id);
    }
  }
});

test("question evidence survives footer backfill and either client/hook order, including live-only questions", async t => {
  const dir = await mkdtemp(join(tmpdir(), "kit-footer-"));
  const history = createPerformanceHistory(dir, () => now), diagnostics = createSessionDiagnostics(history);
  t.after(async () => { await diagnostics.stop(); await rm(dir, { recursive: true, force: true }); });
  for (const [name, questionId] of [["AsK_QuEsTiOn", ""], ["askuserquestion", "q"], ["REQUEST_USER_INPUT", ""]])
    for (const execId of [undefined, "e", ""]) for (const clientFirst of [true, false]) {
      const id = JSON.stringify([name, execId, clientFirst]);
      const target = { provider: "claude", sessionId: id };
      const agent = { id, persistence: target };
      const footer = row(1300, { type: "assistant_message", text: "answer" });
      const real = execId !== undefined;
      footer.turnMetrics = [{ label: "Model", value: "m" }, { label: "Tool time", value: real ? "1253ms" : "821ms" }];
      const question = [tool(0, questionId, "running", name), tool(821, questionId, "completed", name)];
      const exec = real ? [tool(821, execId, "running"), tool(1253, execId, "completed")] : [];
      const liveOnly = name === "askuserquestion";
      const entries = liveOnly ? [footer] : [...question, ...exec, footer];
      let receive!: (ev: object) => void;
      const api = { agents: { ref: () => ({ refresh: async () => ({ agent }), timeline: {
        subscribe(fn: typeof receive) { receive = fn; return { ready: Promise.resolve(), release: async () => {} }; },
        refetch: async () => ({ agent, entries, epoch: "e", hasOlder: false }),
      } }) } } as never;
      if (liveOnly) {
        diagnostics.begin(api, id, "turn");
        for (const r of [...question, ...exec]) receive({ event: { type: "timeline", turnId: "turn", item: r.item }, timestamp: r.timestamp });
      }
      const backfill = () => history.save(target, diagnoseTurn([], footer, { ...info, complete: false }));
      await backfill();
      assert.equal((await history.read(target)).turn?.values.toolTime?.basis, "provider");
      const client = () => diagnostics.observed(target, { at: now, model: "m" }, { agentId: id, samples: [],
        observation: { turnId: "turn", firstMs: 42, ...(real ? { toolMs: 432, toolApproximate: !execId } : {}) } });
      const hook = async () => {
        diagnostics.end(api, id, "turn");
        await t.waitFor(async () => assert.equal((await history.read(target)).turn?.missing?.thinking, "no-thinking"));
      };
      for (const write of clientFirst ? [client, hook] : [hook, client]) await write();
      await backfill();
      const { turn } = await history.read(target);
      assert.deepEqual(turn?.values.toolTime, real ? { ...point(432, "clientStream"), ...(!execId ? { approximate: true } : {}) } : undefined, id);
      assert.deepEqual(turn?.values.success, real ? point(1, "observed") : undefined, id);
      assert.equal(turn?.missing?.toolTime, real ? undefined : "no-tools");
      assert.equal(turn?.missing?.success, real ? undefined : "no-tools");
      assert.deepEqual(diagnoseTurn(exec, footer, info).values.toolTime, point(real ? 1253 : 821, "provider"));
    }
});

for (const variant of ["keyed", "unkeyed", "unkeyed multi"]) test(
  `Grok ${variant} merges native, hook and RPC/runtime writes across completion clock skew`, async t => {
  const { createHash } = await import("node:crypto");
  const { readGrokRequests } = await import("../plugins/ccusage-stats/server/request-grok");
  const { createTurnSpeedRuntime } = await import("../plugins/ccusage-stats/client/turn-speed/runtime");
  const { createUsageStore } = await import("../plugins/ccusage-stats/server/usage-store");
  const { DatabaseSync } = await import("node:sqlite");
  t.mock.timers.enable({ apis: ["Date"], now });
  const dir = await mkdtemp(join(tmpdir(), "kit-grok-order-"));
  const previous = process.env.GROK_HOME;
  process.env.GROK_HOME = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.GROK_HOME; else process.env.GROK_HOME = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const turnId = "turn-abc", target = { provider: "grok", sessionId: "s" };
  const folder = join(dir, "sessions", "s");
  await mkdir(folder, { recursive: true });
  const keyed = variant === "keyed", multi = variant === "unkeyed multi";
  const modelUsage = {
    ...(multi ? { helper: { inputTokens: 20, cachedReadTokens: 5, outputTokens: 20 } } : {}),
    "grok-4": { inputTokens: multi ? 80 : 100, cachedReadTokens: multi ? 20 : 25, outputTokens: multi ? 80 : 100 },
  };
  const file = join(folder, "updates.jsonl");
  await writeFile(file, [now - dayMs, now].map((at, index) => JSON.stringify({ params: {
    sessionId: "s", _meta: { agentTimestampMs: at, eventId: index ? keyed ? turnId : undefined : "prior" },
    turnId: keyed ? "ignore" : undefined,
    update: { sessionUpdate: "turn_completed", turnId: keyed ? "secondary" : undefined, modelId: "grok-4",
      durationMs: 2000, ttftMs: index ? 250 : 150, usage: { modelUsage } },
  } })).join("\n"));
  const { rows } = await readGrokRequests(file, 0, new AbortController().signal);
  assert.deepEqual(rows.filter(r => r.at === now).map(r => r.id), Object.entries(modelUsage).map(([model, raw]) => {
    const tokens = { input: raw.inputTokens - raw.cachedReadTokens, cached: raw.cachedReadTokens, cacheWrite: 0, output: raw.outputTokens };
    const event = keyed ? turnId : now + ":" + JSON.stringify(tokens);
    return "grok:" + createHash("sha256").update("s\0" + event + ":" + model + ":usage").digest("hex");
  }));
  const orders = ["crh", "chr", "rch", "rhc", "hcr", "hrc"];
  for (const skew of [-50, 0, 50]) for (const runtime of [false, true]) for (const order of orders) {
    const id = [skew, runtime, order].join("-");
    const dbDir = join(dir, id);
    const history = createPerformanceHistory(dbDir, () => now);
    let captured = false;
    const diagnostics = createSessionDiagnostics({ ...history, async save(target, sample) {
      await history.save(target, sample);
      if (sample.missing?.success === "no-tools") captured = true;
    } });
    const speed = createSessionSpeed({ store: createUsageStore("UTC", dbDir), onObservation: diagnostics.observed });
    const agent = { id, provider: "grok", status: "idle", persistence: target, runtimeInfo: { sessionId: "s", model: "grok-3" } };
    const entry = { ...row(skew, { type: "assistant_message", text: "answer" }), provider: "grok", turnId };
    let receive!: (msg: object) => void;
    const paseo = { agents: { ref: () => ({ refresh: async () => ({ agent }), timeline: {
      subscribe(fn: typeof receive) { receive = fn; return { ready: Promise.resolve(), release: async () => {} }; },
      refetch: async () => ({ agent, entries: [entry], epoch: "e", hasOlder: false }),
    } }) } } as never;
    const reports: ReturnType<typeof recordSessionSpeedRpc.input.parse>[] = [];
    const meter = createTurnSpeedRuntime({ paseo, rpc: async (method: { name: string }, input: unknown) => {
      if (method.name === recordSessionSpeedRpc.name) reports.push(recordSessionSpeedRpc.input.parse(input));
      return { recorded: true, status: "ready", values: { calibration: {} } };
    } } as never);
    try {
      if (runtime) {
        meter.upsert(agent);
        meter.watch(id, () => {});
        await new Promise(resolve => setImmediate(resolve));
        receive({ event: { type: "turn_started", turnId }, timestamp: new Date().toISOString() });
        t.mock.timers.tick(100);
        receive({ event: { type: "timeline", turnId, item: entry.item }, timestamp: new Date().toISOString() });
        receive({ event: { type: "turn_completed", turnId }, timestamp: new Date().toISOString() });
      } else reports.push(recordSessionSpeedRpc.input.parse({ agentId: id,
        observation: { turnId, firstMs: 100, cached: 1, prompt: 10, toolMs: 123 },
        samples: [{ turnId, basis: "decode", approximate: false, tokensPerSecond: 10, measuredAt: stamp(skew) }] }));
      assert.equal(reports.length, 1, id);
      await speed.complete(paseo, id, turnId);
      // Drive rollout separately from the hook so every writer order is deterministic.
      const hook = { agents: { ref: () => ({ refresh: async () => undefined, timeline: {
        refetch: async () => ({ agent, entries: [entry], epoch: "e", hasOlder: false }),
      } }) } } as never;
      for (const writer of order) {
        if (writer === "c") assert.ok(await speed.record(reports[0]));
        if (writer === "r") await diagnostics.read(paseo, target);
        if (writer === "h") {
          diagnostics.end(hook, id, turnId);
          await t.waitFor(() => assert.ok(captured), { interval: 1 });
        }
      }
      const { turn, baseline } = diagnosticsRpc.output.parse(await diagnostics.read(paseo, target));
      assert.equal(turn?.id, turnId, id);
      assert.equal(turn?.model, "grok-4", id);
      assert.equal(turn?.at, now + Math.max(0, skew), id);
      assert.deepEqual(turn?.values.first, point(250, "provider"), id);
      assert.deepEqual(turn?.values.output, point(50, "whole-turn", 2000), id);
      assert.deepEqual(turn?.values.cache, point(0.25, "countedCache", 100), id);
      if (runtime) assert.equal(turn?.missing?.success, "no-tools");
      else assert.deepEqual(turn?.values.toolTime, point(123, "clientStream"));
      assert.deepEqual(baseline, { first: point(150, "provider"), output: point(50, "whole-turn", 2000),
        cache: point(0.25, "countedCache", 100) }, id);
      const db = new DatabaseSync(join(dbDir, (await readdir(dbDir)).find(name => name.endsWith(".sqlite"))!), { readOnly: true });
      try {
        assert.deepEqual(db.prepare("SELECT turn FROM turns ORDER BY at").all().map(r => r.turn), ["prior", turnId]);
      } finally { db.close(); }
    } finally { meter.dispose(); await speed.stop(); await diagnostics.stop(); }
  }
});

test("Grok model usage shares one interval and raw turn key without changing request hashes", async t => {
  const { readGrokRequests } = await import("../plugins/ccusage-stats/server/request-grok");
  const { createGrokReader } = await import("../plugins/ccusage-stats/server/grok-speed");
  const { createHash } = await import("node:crypto");
  const dir = await mkdtemp(join(tmpdir(), "kit-grok-keys-"));
  const previous = process.env.GROK_HOME;
  process.env.GROK_HOME = dir;
  const history = createPerformanceHistory(dir, () => now);
  t.after(async () => {
    if (previous === undefined) delete process.env.GROK_HOME; else process.env.GROK_HOME = previous;
    await history.close(); await rm(dir, { recursive: true, force: true });
  });
  const folder = join(dir, "sessions", "s"), file = join(folder, "updates.jsonl");
  await mkdir(folder, { recursive: true });
  const usage = { inputTokens: 100, cachedReadTokens: 70, cacheCreationTokens: 10, outputTokens: 100 };
  const entries = [
    { update: { sessionUpdate: "turn_completed", usage } },
    { update: { sessionUpdate: "current_model_update", currentModelId: "main" } },
    { turnId: "params", update: { sessionUpdate: "turn_completed", usage } },
    { turnId: "ignore", update: { sessionUpdate: "turn_completed", turnId: "update", durationMs: 2000,
      usage: { modelUsage: { helper: { inputTokens: 40, outputTokens: 20 }, main: usage } } } },
  ];
  await writeFile(file, entries.map((params, i) => JSON.stringify({ params: { sessionId: "s", ...params,
    _meta: { agentTimestampMs: now + i } } })).join("\n"));
  const { rows } = await readGrokRequests(file, 0, new AbortController().signal);
  assert.equal(rows.length, 4);
  for (const r of rows) assert.match(r.id, /^grok:[a-f0-9]{64}$/);
  const nativeId = [now + 3, JSON.stringify({ input: 20, cached: 70, cacheWrite: 10, output: 100 }), "main", "usage"].join(":");
  assert.equal(rows[3].id, "grok:" + createHash("sha256").update("s\0" + nativeId).digest("hex"));
  const turns: Parameters<typeof history.save>[1][] = [];
  await createGrokReader()("s", async turn => { turns.push(turn); });
  const signature = JSON.stringify(["s", now, null, null, null, null, false, [[null, 20, 70, 10, 100, null]]]);
  assert.deepEqual(turns.map(turn => [turn.id, turn.model, !!turn.fallbackModel]), [
    ["grok:" + createHash("sha256").update(signature).digest("hex"), null, true],
    ["params", "main", false], ["update", "main", false],
  ]);
  assert.deepEqual(turns[2].values, { output: point(60, "whole-turn", 2000), cache: point(0.5, "countedCache", 140) });
  const target = { provider: "grok", sessionId: "s" };
  await history.save(target, { ...turns[2], id: "snapshot", fallbackModel: true, model: "other" });
  await history.save(target, turns[2]);
  assert.equal((await history.read(target)).turn?.id, "update");

  // With no modelUsage, the request inherits the session model. Only an
  // explicit response model may distinguish two otherwise equal completions.
  const event = (update: object) => JSON.stringify({ params: { sessionId: "s", _meta: { agentTimestampMs: now }, update } });
  const completion = { sessionUpdate: "turn_completed", usage };
  await writeFile(file, [
    event(completion), event({ sessionUpdate: "current_model_update", currentModelId: "main" }),
    event(completion), event({ ...completion, modelId: "x" }), event({ ...completion, model: "y" }),
  ].join("\n"));
  const after: TurnSample[] = [];
  await createGrokReader()("s", async sample => { after.push(sample); });
  assert.equal(after.length, 3);
  assert.equal(after.find(s => s.id === turns[0].id)?.model, "main");
  assert.deepEqual(after.map(s => [s.model, s.modelSource]).sort(),
    [["main", "session"], ["x", "event"], ["y", "event"]]);
});

test("Grok hashes the whole completion even when all model requests were already seen", async t => {
  const { readGrokRequests } = await import("../plugins/ccusage-stats/server/request-grok");
  const { createGrokReader } = await import("../plugins/ccusage-stats/server/grok-speed");
  const dir = await mkdtemp(join(tmpdir(), "kit-grok-signature-"));
  const previous = process.env.GROK_HOME;
  process.env.GROK_HOME = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.GROK_HOME; else process.env.GROK_HOME = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const folder = join(dir, "sessions", "s"), file = join(folder, "updates.jsonl");
  await mkdir(folder, { recursive: true });
  const z = { inputTokens: 10, cachedReadTokens: 5, outputTokens: 1 };
  const a = { inputTokens: 40, cacheCreationTokens: 10, outputTokens: 10 };
  const update = { sessionUpdate: "turn_completed", durationMs: 1000, ttftMs: 100, usage: { modelUsage: { z, a } } };
  const _meta = { agentTimestampMs: now };
  const event = (patch = {}) => ({ params: { sessionId: "s", _meta, update: { ...update, ...patch } } });
  const entries = [
    event(), { params: { update: { usage: { modelUsage: { a, z } }, ttftMs: 100, durationMs: 1000,
      sessionUpdate: "turn_completed" }, _meta, sessionId: "s" } },
    event({ ttftMs: 101 }), event({ durationMs: 2000 }), event({ modelId: "missing", model: "z" }),
    event({ usage: { modelUsage: { z, a: { ...a, costUsdTicks: "123" } } } }),
    event({ usage: { modelUsage: { z, a: { ...a, outputTokens: 20 } } } }),
    { params: { _meta: { agentTimestampMs: now - 500 }, update: { sessionUpdate: "turn_started" } } }, event(),
  ];
  await writeFile(file, entries.map(entry => JSON.stringify(entry)).join("\n"));
  const { rows } = await readGrokRequests(file, 0, new AbortController().signal);
  assert.deepEqual(rows.map(r => r.model), ["z", "a", "a"]);
  const turns: TurnSample[] = [];
  await createGrokReader()("s", async turn => { turns.push(turn); });
  assert.equal(turns.length, 7);
  assert.deepEqual(turns.map(turn => turn.model).sort(), ["a", "a", "a", "a", "a", "a", "z"]);
  assert.deepEqual(turns.map(turn => turn.values.output!.value).sort((a, b) => a - b), [5.5, 11, 11, 11, 11, 11, 21]);
  for (const turn of turns) {
    assert.match(turn.id, /^grok:[a-f0-9]{64}$/);
    assert.deepEqual(turn.values.cache, point(0.1, "countedCache", 50));
  }
});

for (const runtime of [false, true]) test(
  `Grok interleaved exports converge to the full import with ${runtime ? "turn runtime" : "direct RPC"} and hook`, async t => {
  const { createTurnSpeedRuntime } = await import("../plugins/ccusage-stats/client/turn-speed/runtime");
  const { createUsageStore } = await import("../plugins/ccusage-stats/server/usage-store");
  const { DatabaseSync } = await import("node:sqlite");
  t.mock.timers.enable({ apis: ["Date"], now });
  const dir = await mkdtemp(join(tmpdir(), "kit-grok-batches-"));
  const previous = process.env.GROK_HOME;
  t.after(async () => {
    if (previous === undefined) delete process.env.GROK_HOME; else process.env.GROK_HOME = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const target = { provider: "grok", sessionId: "s" };
  const agent = { id: "agent", provider: "grok", status: "idle", persistence: target,
    runtimeInfo: { sessionId: "s", model: "snapshot" } };
  function completion(model: string, eventId?: string) {
    const a = model === "A";
    return JSON.stringify({ params: { sessionId: "s", _meta: { agentTimestampMs: now + (a ? 0 : 1000), eventId },
      update: { sessionUpdate: "turn_completed", durationMs: a ? 300 : 980, ttftMs: a ? 11 : 22,
        usage: { modelUsage: { [model]: { outputTokens: 10 } } } } } }) + "\n";
  }
  function simultaneous(modelId: string, ttftMs: number, outputs: Record<string, number>) {
    const modelUsage = Object.fromEntries(Object.entries(outputs).map(([id, outputTokens]) => [id, { outputTokens }]));
    return JSON.stringify({ params: { sessionId: "s", _meta: { agentTimestampMs: now },
      update: { sessionUpdate: "turn_completed", modelId, durationMs: 1000, ttftMs, usage: { modelUsage } } } }) + "\n";
  }
  type Exports = {
    A: string; B: string; expected?: [model: string, first: number, rate: number][];
    summary?: "full" | "late" | "rewrite";
    rewrite?: string;
  };
  const shared: Exports = {
    A: simultaneous("A", 100, { helper: 1, A: 10 }), B: simultaneous("B", 200, { helper: 1, B: 20 }),
    expected: [["A", 100, 11], ["B", 200, 21]],
  };
  const mirror: Exports = {
    A: simultaneous("b", 110, { a: 20, b: 80 }), B: simultaneous("b", 110, { b: 80, a: 20 }),
    expected: [["b", 110, 100]],
  };
  async function run(order: string, mode: "full" | "append" | "exports", lines: Exports) {
    const root = await mkdtemp(join(dir, "case-"));
    process.env.GROK_HOME = root;
    const folder = join(root, "sessions", "one"), file = join(folder, "updates.jsonl");
    await mkdir(folder, { recursive: true });
    let clock = now;
    const history = createPerformanceHistory(root, () => clock);
    const captured = new Set<string>();
    const diagnostics = createSessionDiagnostics({ ...history, async save(target, sample) {
      await history.save(target, sample);
      if (sample.missing?.success === "no-tools") captured.add(sample.id);
    } });
    const speed = createSessionSpeed({ store: createUsageStore("UTC", root), onObservation: diagnostics.observed });
    let receive!: (msg: object) => void;
    const entries: Row[] = [];
    const paseo = { agents: { ref: () => ({ refresh: async () => ({ agent }), timeline: {
      subscribe(fn: typeof receive) { receive = fn; return { ready: Promise.resolve(), release: async () => {} }; },
      refetch: async () => ({ agent, entries, epoch: "e", hasOlder: false }),
    } }) } } as never;
    const reports: ReturnType<typeof recordSessionSpeedRpc.input.parse>[] = [];
    const meter = createTurnSpeedRuntime({ paseo, rpc: async (method: { name: string }, input: unknown) => {
      if (method.name === recordSessionSpeedRpc.name) reports.push(recordSessionSpeedRpc.input.parse(input));
      return { recorded: true, status: "ready", values: { calibration: {} } };
    } } as never);
    try {
      if (runtime) {
        meter.upsert(agent);
        meter.watch(agent.id, () => {});
        await new Promise(resolve => setImmediate(resolve));
      }
      async function writeSummary(model: string) {
        const path = join(folder, "summary.json");
        // Keep mtime, size and inode fixed across the in-place rewrite.
        await writeFile(path, JSON.stringify({ info: { id: "s" }, current_model_id: model }));
        await utimes(path, new Date(now), new Date(now));
      }
      if (lines.summary === "full" || lines.rewrite) await writeSummary("b");
      if (lines.summary === "rewrite") await writeSummary("a");
      if (mode === "full") await writeFile(file, lines.A + lines.B);
      for (const step of order) {
        if (step === "A" || step === "B") {
          if (mode === "exports" && step !== order[0]) {
            const other = join(root, "sessions", "two");
            await mkdir(other);
            await writeFile(join(other, "updates.jsonl"), lines[step]);
          } else if (mode !== "full") await appendFile(file, lines[step]);
          if (lines.rewrite) await utimes(file, new Date(now), new Date(now));
          await diagnostics.read(paseo, target);
          continue;
        }
        const turnId = step === "p" ? "p" : "p" + step;
        const entry: Row = { ...row(step === "b" && !lines.expected ? 1050 : 50,
          { type: "assistant_message", text: "answer-" + step, messageId: turnId }), provider: "grok", turnId };
        entries.splice(0, entries.length, entry);
        if (runtime) {
          receive({ event: { type: "turn_started", turnId }, timestamp: new Date().toISOString() });
          t.mock.timers.tick(150);
          receive({ event: { type: "timeline", turnId, item: entry.item }, timestamp: new Date().toISOString() });
          receive({ event: { type: "turn_completed", turnId }, timestamp: new Date().toISOString() });
        } else reports.push(recordSessionSpeedRpc.input.parse({ agentId: agent.id, samples: [], observation: { turnId, firstMs: 150 } }));
        await speed.complete(paseo, agent.id, turnId);
        assert.equal(reports.length, 1, order + "-" + step);
        const report = reports.shift()!;
        assert.equal(report.observation?.firstMs, 150);
        if (step !== "b") assert.ok(await speed.record(report));
        diagnostics.end(paseo, agent.id, turnId);
        await t.waitFor(() => assert.ok(captured.has(turnId)), { interval: 1 });
        if (step === "b") assert.ok(await speed.record(report));
      }
      if (lines.summary && lines.summary !== "full") {
        const initial = await diagnostics.read(paseo, target);
        assert.equal(initial.turn?.model, lines.summary === "rewrite" || lines.A.includes("modelUsage")
          ? "a" : order.includes("p") ? "snapshot" : null);
        await writeSummary("b");
      }
      if (lines.rewrite) {
        const initial = await diagnostics.read(paseo, target);
        assert.equal(initial.turn?.model, "a");
        const identity = async () => {
          const { dev, ino, size, mtimeNs } = await stat(file, { bigint: true });
          return [dev, ino, size, mtimeNs];
        };
        const before = await identity();
        await writeFile(file, lines.rewrite);
        await utimes(file, new Date(now), new Date(now));
        assert.deepEqual(await identity(), before);
      }
      const result = await diagnostics.read(paseo, target);
      assert.deepEqual(await diagnostics.read(paseo, { agentId: agent.id }), result);
      assert.deepEqual(await diagnostics.read(paseo, target), result);
      const db = new DatabaseSync(join(root, (await readdir(root)).find(name => name.endsWith(".sqlite"))!), { readOnly: true });
      try {
        const snapshot = () => db.prepare("SELECT * FROM turns ORDER BY at,turn").all();
        const rows = snapshot();
        if (lines.summary || lines.rewrite) {
          assert.deepEqual(rows.map(r => r.model), ["b"]);
          const metrics = JSON.parse(String(rows[0].metrics));
          assert.equal(metrics._fallbackModel, undefined);
          assert.equal(order.includes("p") ? metrics._native.modelSource : metrics._modelSource,
            lines.A.includes("modelId") ? "event" : "session");
          t.mock.timers.tick(15001);
          assert.deepEqual(await diagnostics.read(paseo, target), result);
          assert.deepEqual(snapshot(), rows);
          await diagnostics.stop();
          const reopened = createPerformanceHistory(root, () => clock);
          const replay = createSessionDiagnostics(reopened);
          try {
            assert.equal((await reopened.read(target)).turn?.model, "b");
            assert.deepEqual(await replay.read(paseo, target), result);
            assert.deepEqual(snapshot(), rows);
            clock += dayMs;
            for (const model of ["a", "b"]) {
              const today = { ...target, sessionId: "today-" + model };
              await reopened.save(today, { id: "today", at: clock, model, values: {} });
              const { baseline } = await reopened.read(today);
              assert.equal(baseline.first?.samples ?? 0, model === "b" ? 1 : 0);
              assert.equal(baseline.output?.samples ?? 0, model === "b" ? 1 : 0);
            }
          } finally { await replay.stop(); }
        }
        if (lines.expected) {
          clock += dayMs;
          assert.equal(rows.length, lines.expected.length);
          for (const [model, first, rate] of lines.expected) {
            const row = rows.find(r => r.model === model);
            assert.ok(row, [order, mode, model].join("-"));
            const metrics = JSON.parse(String(row.metrics));
            assert.deepEqual(metrics.first, point(first, "provider"));
            assert.deepEqual(metrics.output, point(rate, "whole-turn", 1000));
            const today = { ...target, sessionId: "today-" + model };
            await history.save(today, { id: "today", at: clock, model, values: {} });
            const { baseline } = await history.read(today);
            assert.deepEqual(baseline.first, metrics.first);
            assert.deepEqual(baseline.output, metrics.output);
          }
        }
        return { result, rows };
      } finally { db.close(); }
    } finally { meter.dispose(); await speed.stop(); await diagnostics.stop(); }
  }
  // Uppercase = flush a native completion, lowercase = report a Paseo turn without a start.
  for (const order of ["BaA", "BabA", "AbaB", "AbBa"]) for (const exact of order.startsWith("A") ? [false, true] : [false]) {
    const lines = { A: completion("A"), B: completion("B", exact ? "pb" : undefined) };
    const full = await run(order, "full", lines);
    assert.equal(full.result.turn?.model, "B");
    assert.deepEqual(full.result.turn?.values.first, point(22, "provider"));
    assert.equal(full.rows.length, 2);
    for (const [i, r] of full.rows.entries()) {
      const m = JSON.parse(String(r.metrics));
      assert.equal(r.model, i ? "B" : "A");
      assert.equal(m.first.value, i ? 22 : 11);
      if (i && !order.includes("b")) continue;
      assert.equal(r.turn, i ? "pb" : "pa");
      assert.equal(m._paseo.values.first.value, 150);
      assert.equal(m._paseo.model, "snapshot");
      assert.equal(m._paseo.fallbackModel, true);
      assert.equal(m._paseo.missing.success, "no-tools");
      assert.equal(m._native.at, now + i * 1000);
      assert.equal(m._native.start, now + (i ? 20 : -300));
    }
    for (const mode of ["append", "exports"] as const)
      assert.deepEqual(await run(order, mode, lines), full, [order, mode, exact].join("-"));
  }
  for (const usage of [{ modelUsage: { a: { outputTokens: 20 }, b: { outputTokens: 80 } } }, { outputTokens: 100 }]) {
    const A = JSON.stringify({ params: { sessionId: "s", _meta: { agentTimestampMs: now },
      update: { sessionUpdate: "turn_completed", durationMs: 1000, ttftMs: 110, usage } } }) + "\n";
    for (const order of ["A", "Ap"]) {
      const full = await run(order, "append", { A, B: "", summary: "full" });
      assert.equal(full.result.turn?.values.output?.value, 100);
      assert.equal(full.result.turn?.values.first?.value, 110);
      for (const summary of ["late", "rewrite"] as const)
        assert.deepEqual(await run(order, "append", { A, B: "", summary }), full);
    }
  }
  for (const multi of [false, true]) for (const context of [true, false]) {
    const line = (at: number, update: object) => JSON.stringify({ params: { sessionId: "s",
      _meta: { agentTimestampMs: at }, update } }) + "\n";
    function log(model: string) {
      const changed = !context && model === "b";
      const outputTokens = changed ? 90 : 80;
      const usage = multi ? { modelUsage: { a: { outputTokens: 20 }, b: { outputTokens } } } : { outputTokens };
      return line(now - (changed ? 1200 : 1000), { sessionUpdate: "turn_started" }) +
        (context ? line(now - 500, { sessionUpdate: "current_model_update", currentModelId: model }) : "") +
        line(now, { sessionUpdate: "turn_completed", modelId: context ? undefined : model,
          durationMs: changed ? 1200 : 1000, ttftMs: changed ? 220 : 110, usage });
    }
    for (const order of runtime ? ["Ap"] : ["A", "Ap"]) {
      const fresh = await run(order, "append", { A: log("b"), B: "", summary: "full" });
      const hot = await run(order, "append", { A: log("a"), B: "", rewrite: log("b") });
      assert.deepEqual(hot, fresh, [multi, context, order].join("-"));
    }
  }
  const original = await run("Ap", "append", mirror);
  assert.deepEqual(original.rows.map(r => r.turn), ["p"]);
  assert.deepEqual(await run("ApB", "exports", mirror), original);
  assert.deepEqual(await run("BpA", "exports", mirror), original);
  const native = await run("AB", "full", shared);
  const paired = await run("ABab", "full", shared);
  assert.deepEqual(paired.rows.map(r => r.turn), ["pa", "pb"]);
  assert.deepEqual(paired.rows.map(r => JSON.parse(String(r.metrics))._nativeId), native.rows.map(r => r.turn));
  for (const mode of ["append", "exports"] as const) {
    for (const order of ["AB", "BA"]) assert.deepEqual(await run(order, mode, shared), native);
    for (const order of ["ABab", "AbaB", "BbaA"]) assert.deepEqual(await run(order, mode, shared), paired);
  }
});

test("Grok reconciles mirror membership immediately and only prunes complete disk snapshots", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const dir = await mkdtemp(join(tmpdir(), "kit-grok-snapshot-"));
  const previous = process.env.GROK_HOME;
  process.env.GROK_HOME = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.GROK_HOME; else process.env.GROK_HOME = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const target = { provider: "grok", sessionId: "s" };
  const base = join(dir, "sessions", "one"), mirror = join(dir, "sessions", "nested", "two");
  const file = join(base, "updates.jsonl"), other = join(mirror, "updates.jsonl"), meta = join(mirror, "summary.json");
  const line = (eventId: string, sessionId = "s") => JSON.stringify({ params: { sessionId,
    _meta: { eventId, agentTimestampMs: now }, update: { sessionUpdate: "turn_completed",
      ttftMs: 110, durationMs: 1000, usage: { outputTokens: 80 } } } }) + "\n";
  const contents = (id: string) => line("base", id) + line("p", id) + line("extra", id) + line("shared", id);
  async function rewrite(path: string, content: string) {
    await writeFile(path, content);
    await utimes(path, new Date(now), new Date(now));
  }
  const summary = (id: string, model: string) => rewrite(meta, JSON.stringify({ info: { id }, current_model_id: model }));
  async function open() {
    const root = await mkdtemp(join(dir, "db-"));
    const history = createPerformanceHistory(root, () => now);
    await history.save(target, { id: "p", at: now, model: "snapshot", fallbackModel: true,
      values: { first: point(150, "clientStream") } });
    await history.saveSamples(target, ["direct", "shared"].map(id => ({ id, at: now, model: "api",
      grok: { unkeyed: false }, values: { cache: point(0.5, "countedCache", 20) } })));
    let writes = 0;
    const diagnostics = createSessionDiagnostics({ ...history, async saveSamples(...args) {
      writes++;
      return history.saveSamples(...args);
    } });
    const db = new DatabaseSync(join(root, (await readdir(root)).find(n => n.endsWith(".sqlite"))!), { readOnly: true });
    return {
      writes: () => writes,
      async read(fullImport = false) {
        await diagnostics.read({} as never, target);
        if (fullImport) await diagnostics.read({} as never, { ...target, sessionId: "x" });
        return db.prepare("SELECT * FROM turns ORDER BY session,turn").all();
      },
      async close() { db.close(); await diagnostics.stop(); },
    };
  }
  const hot = await open();
  t.after(() => hot.close());
  async function compare(count: number) {
    const rows = await hot.read();
    assert.equal(rows.length, count);
    const fresh = await open();
    try { assert.deepEqual(rows, await fresh.read(true)); } finally { await fresh.close(); }
    const writes = hot.writes();
    assert.deepEqual(await hot.read(), rows);
    assert.equal(hot.writes(), writes);
    return rows;
  }
  await mkdir(base, { recursive: true });
  await rewrite(file, line("base"));
  const original = await compare(4);
  const beforeTouch = hot.writes();
  await utimes(file, new Date(now + 1000), new Date(now + 1000));
  assert.deepEqual(await hot.read(), original);
  assert.equal(hot.writes(), beforeTouch);
  await mkdir(mirror, { recursive: true });
  await rewrite(other, contents("x"));
  await rewrite(meta, '{"info":');
  assert.deepEqual(await hot.read(), original);
  assert.equal(hot.writes(), beforeTouch); // The intact header belongs to another session.
  await rewrite(other, contents("s"));
  await summary("s", "a");
  const paired = await compare(5);
  assert.equal(paired.find(r => r.turn === "p")?.model, "a");
  await summary("s", "b");
  assert.equal((await compare(5)).find(r => r.turn === "p")?.model, "b");
  await summary("x", "b");
  assert.deepEqual(await compare(4), original);
  await summary("s", "a");
  assert.deepEqual(await compare(5), paired);
  await rm(meta);
  await compare(5);
  await rewrite(other, contents("x"));
  const transferred = await compare(8);
  assert.deepEqual(transferred.filter(r => r.session === "s"), original);
  assert.deepEqual(transferred.filter(r => r.session === "x").map(r => r.turn), ["base", "extra", "p", "shared"]);
  await rewrite(other, contents("s"));
  await compare(5);
  await rewrite(other, '{"params":');
  assert.ok((await hot.read()).some(r => r.turn === "extra"));
  await rewrite(other, contents("s"));
  await compare(5);

  // A broken tail or sidecar can add evidence but cannot evict missing IDs.
  for (const broken of ["tail", "sidecar"]) {
    await rewrite(other, line("partial") + (broken === "tail" ? "{" : ""));
    if (broken === "sidecar") await rewrite(meta, '{"info":');
    const writes = hot.writes();
    for (let i = 0; i < 2; i++) {
      const rows = await hot.read();
      assert.ok(rows.some(r => r.turn === "extra"));
      assert.ok(rows.some(r => r.turn === "partial"));
    }
    assert.equal(hot.writes(), writes + 2);
    if (broken === "sidecar") await rm(meta);
    await rewrite(other, contents("s"));
    await compare(5);
  }
  await rm(mirror, { recursive: true });
  assert.deepEqual(await compare(4), original);
  await rm(file);
  assert.deepEqual(await hot.read(), original); // All exports archived.
  await rewrite(file, JSON.stringify({ params: { sessionId: "s", update: { sessionUpdate: "turn_started" } } }));
  assert.deepEqual((await compare(3)).map(r => r.turn), ["direct", "p", "shared"]);
});

test("Grok mirrors share an event ID and prefer session evidence in either discovery order", async t => {
  const { createGrokReader } = await import("../plugins/ccusage-stats/server/grok-speed");
  const { readGrokRequests } = await import("../plugins/ccusage-stats/server/request-grok");
  const { createHash } = await import("node:crypto");
  t.mock.timers.enable({ apis: ["Date"], now });
  const dir = await mkdtemp(join(tmpdir(), "kit-grok-mirrors-"));
  const previous = process.env.GROK_HOME;
  t.after(async () => {
    if (previous === undefined) delete process.env.GROK_HOME; else process.env.GROK_HOME = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const a = { outputTokens: 20 }, b = { outputTokens: 80 };
  const hash = (s: string) => "grok:" + createHash("sha256").update(s).digest("hex");
  const requests = Object.entries({ a, b }).map(([model, raw]) => {
    const tokens = { input: null, cached: null, cacheWrite: null, output: raw.outputTokens };
    return hash("s\0" + now + ":" + JSON.stringify(tokens) + ":" + model + ":usage");
  }).sort();
  const id = hash(JSON.stringify(["s", now, now - 1000, 1000, 110, null, true,
    [["a", null, null, null, 20, null], ["b", null, null, null, 80, null]]]));
  const line = (update: object) => JSON.stringify({ params: { sessionId: "s", _meta: { agentTimestampMs: now }, update } });
  const samples = new Map<string, TurnSample>();
  for (const summaries of ["", "01", "0", "1"]) for (const order of ["01", "10", "both"]) {
    const root = await mkdtemp(join(dir, "case-"));
    process.env.GROK_HOME = root;
    const read = createGrokReader();
    let seenSummary = false;
    for (const i of order === "both" ? "01" : order) {
      const folder = join(root, "sessions", i), file = join(folder, "updates.jsonl");
      await mkdir(folder, { recursive: true });
      if (summaries.includes(i)) {
        seenSummary = true;
        await writeFile(join(folder, "summary.json"), JSON.stringify({ current_model_id: "b" }));
      }
      await writeFile(file, line({ sessionUpdate: "turn_completed", durationMs: 1000, ttftMs: 110,
        usage: { modelUsage: i === "0" ? { a, b } : { b, a } } }));
      const { rows } = await readGrokRequests(file, 0, new AbortController().signal);
      assert.deepEqual(rows.map(r => r.id).sort(), requests);
      if (order === "both" && i === "0") continue;
      t.mock.timers.tick(15001);
      const batch: TurnSample[] = [];
      await read("s", { async saveAll(turns) { batch.push(...turns); } });
      assert.deepEqual(batch.map(x => [x.id, x.model, x.modelSource]),
        [[id, seenSummary ? "b" : "a", seenSummary ? "session" : "alphabetical"]]);
      samples.set(batch[0].model!, batch[0]);
    }
  }

  // Incremental writers must retain the model source across a real SQLite
  // reopen, both before and after binding a Paseo observation.
  for (const paired of [false, true]) for (const order of ["ab", "ba"]) {
    const target = { provider: "grok", sessionId: order + paired };
    let history = createPerformanceHistory(dir, () => now);
    try {
      if (paired) await history.save(target, { id: "p", at: now, model: "snapshot", fallbackModel: true, values: {} });
      for (const model of order) {
        await history.save(target, samples.get(model)!);
        await history.close();
        history = createPerformanceHistory(dir, () => now);
      }
      const { turn } = await history.read(target);
      assert.equal(turn?.id, paired ? "p" : id);
      assert.equal(turn?.model, "b");
      const event = { ...samples.get("b")!, model: "z", modelSource: "event" as const };
      await history.save(target, event);
      await history.close();
      history = createPerformanceHistory(dir, () => now);
      await history.save(target, samples.get("b")!);
      assert.equal((await history.read(target)).turn?.model, "z");
    } finally { await history.close(); }
  }
});

test("unkeyed Grok neighbors pair once in every order, including partial Paseo history and replay", async t => {
  const { createGrokReader } = await import("../plugins/ccusage-stats/server/grok-speed");
  const { DatabaseSync } = await import("node:sqlite");
  const dir = await mkdtemp(join(tmpdir(), "kit-grok-neighbors-"));
  const previous = process.env.GROK_HOME;
  process.env.GROK_HOME = dir;
  const history = createPerformanceHistory(dir, () => now);
  t.after(async () => {
    if (previous === undefined) delete process.env.GROK_HOME; else process.env.GROK_HOME = previous;
    await history.close();
    await rm(dir, { recursive: true, force: true });
  });
  const folder = join(dir, "sessions", "s");
  await mkdir(folder, { recursive: true });
  const at = now - dayMs;
  const updates = [
    [100, { sessionUpdate: "turn_started" }],
    [300, { sessionUpdate: "turn_completed", durationMs: 250, ttftMs: 22, usage: { modelUsage: { m: { outputTokens: 20 } } } }],
    [0, { sessionUpdate: "turn_completed", durationMs: 200, ttftMs: 11, usage: { modelUsage: { m: { outputTokens: 10 } } } }],
  ] as const;
  await writeFile(join(folder, "updates.jsonl"), updates.map(([offset, update]) =>
    JSON.stringify({ params: { sessionId: "s", _meta: { agentTimestampMs: at + offset }, update } })).join("\n"));
  type Sample = Parameters<typeof history.save>[1];
  const native: Sample[] = [];
  await createGrokReader()("s", async turn => { native.push(turn); });
  assert.deepEqual(native.map(n => n.start), [at - 200, at + 100]);
  assert.deepEqual(native.map(n => n.grok), [
    { unkeyed: true, minMatchAt: at - 5000, maxMatchAt: at + 150 },
    { unkeyed: true, minMatchAt: at + 151, maxMatchAt: at + 5300 },
  ]);
  const paseo = (id: string, offset: number, ms: number): Sample => ({
    id, at: at + offset, model: "snapshot", fallbackModel: true, values: { toolTime: point(ms, "clientStream") },
  });
  const [first, second] = native, a = paseo("a", 50, 1), b = paseo("b", 250, 2);
  function orders(items: Sample[]): Sample[][] {
    return items.length ? items.flatMap(item => orders(items.filter(x => x !== item)).map(tail => [item, ...tail])) : [[]];
  }
  await history.hasTurn({ provider: "grok", sessionId: "s" });
  const db = new DatabaseSync(join(dir, (await readdir(dir)).find(name => name.endsWith(".sqlite"))!), { readOnly: true });
  t.after(() => db.close());
  const rows = (session: string) => db.prepare("SELECT turn,at,model,metrics FROM turns WHERE session=? ORDER BY at,turn")
    .all(session).map(r => {
      const metrics = JSON.parse(String(r.metrics));
      return [r.turn, r.at, r.model, metrics.first?.value, metrics.toolTime?.value, metrics._nativeId];
    });
  const snapshot = (session: string) => db.prepare("SELECT turn,at,model,metrics FROM turns WHERE session=? ORDER BY turn").all(session);
  const imports = new Map<string, ReturnType<typeof snapshot>>();
  let count = 0;
  for (const both of [true, false]) for (const order of orders(both ? [first, second, a, b] : [first, second, b])) {
    const sessionId = String(count++), target = { provider: "grok", sessionId };
    const expected = [
      both ? ["a", at + 50, "m", 11, 1, first.id] : [first.id, at, "m", 11, undefined, undefined],
      ["b", at + 300, "m", 22, 2, second.id],
    ];
    const seen: Sample[] = [];
    for (const sample of order) {
      await history.save(target, sample);
      seen.push(sample);
      const key = seen.map(s => s.id).sort().join(",");
      if (!imports.has(key)) {
        const reference = "batch-" + imports.size;
        await history.saveSamples({ ...target, sessionId: reference }, [...seen].reverse());
        imports.set(key, snapshot(reference));
      }
      assert.deepEqual(snapshot(sessionId), imports.get(key), key);
    }
    assert.deepEqual(rows(sessionId), expected, order.map(s => s.id).join(","));
    const before = snapshot(sessionId);
    for (const sample of [...order].reverse()) await history.save(target, sample);
    assert.deepEqual(snapshot(sessionId), before, "replay " + sessionId);
  }
  await history.save({ provider: "grok", sessionId: "today" }, { id: "today", at: now, model: "m", values: {} });
  const { baseline } = await history.read({ provider: "grok", sessionId: "today" });
  // Each native also occurs in half of the 16 possible reference subsets.
  assert.equal(imports.size, 15);
  assert.equal(baseline.first?.samples, count * 2 + 16);
  assert.equal(baseline.first?.value, 16.5);

  const separate = async (samples: Sample[]) => {
    const sessionId = String(count++);
    for (const sample of samples) await history.save({ provider: "grok", sessionId }, sample);
    assert.equal(rows(sessionId).length, 2, sessionId);
    return rows(sessionId);
  };
  const answer = row(50 - dayMs, { type: "assistant_message", text: "reply" });
  const prompt = row(1 - dayMs, { type: "user_message", text: "question" });
  const observation = { id: a.id, at: a.at, complete: true };
  assert.equal(diagnoseTurn([answer], undefined, observation).start, undefined);
  const late = { ...a, start: diagnoseTurn([prompt, answer], undefined, observation).start };
  assert.equal(late.start, at + 1);
  for (const pair of [[first, late], [first, paseo("early", -201, 3)], [second, paseo("far", 5301, 3)],
    [{ ...first, id: "keyed", grok: { unkeyed: false } }, a]] as const) {
    await separate([...pair]);
    await separate([...pair].reverse());
  }
  for (const order of orders([first, late, a])) {
    assert.deepEqual(await separate(order), [
      [first.id, at, "m", 11, undefined, undefined], ["a", at + 50, "snapshot", undefined, 1, undefined],
    ]);
  }
  // A closer completion takes over the time match even when discovered in another import.
  const other = { ...first, id: "other", at: at + 10, values: { first: point(99, "provider") } };
  assert.deepEqual(await separate([first, a, other, first]), [
    [first.id, at, "m", 11, undefined, undefined], ["a", at + 50, "m", 99, 1, other.id],
  ]);
  // Same-ms natives share the entire cell, with stable ties on both sides.
  const twin = { ...other, at };
  const tied = [first, twin, paseo("x", 50, 3), paseo("y", 50, 4)];
  for (const order of orders(tied)) {
    assert.deepEqual(await separate(order), [
      ["x", at + 50, "m", 11, 3, first.id], ["y", at + 50, "m", 99, 4, twin.id],
    ]);
  }
  // The closest Paseo completion is the only one the later start can use.
  const narrow = { ...twin, start: at - 10 };
  const early = paseo("early", -100, 3), close = paseo("close", 5, 4);
  for (const order of orders([first, narrow, early, close])) {
    assert.deepEqual(await separate(order), [
      ["early", at, "m", 11, 3, first.id], ["close", at + 5, "m", 99, 4, narrow.id],
    ]);
  }
  // With a third candidate, using both closest completions minimizes total skew.
  const extra = { provider: "grok", sessionId: "extra" };
  await history.saveSamples(extra, [early, narrow, first, close, paseo("near", -20, 5)]);
  assert.deepEqual(rows(extra.sessionId), [
    ["early", at - 100, "snapshot", undefined, 3, undefined],
    ["near", at, "m", 11, 5, first.id], ["close", at + 5, "m", 99, 4, narrow.id],
  ]);
  // Equal distances prefer the earlier Paseo completion. A later start must
  // restore the original client values, including the hidden tool observation.
  const target = { provider: "grok", sessionId: "restore" };
  const client = { ...paseo("client", 50, 7), values: { first: point(150, "clientStream"), toolTime: point(7, "clientStream") } };
  const footer = { ...client, values: { toolTime: point(30, "provider") }, missing: { thinking: "no-thinking" } as const };
  const earlier = paseo("earlier", -50, 2);
  await history.saveSamples(target, [first, footer, client]);
  assert.deepEqual(rows(target.sessionId), [["client", at + 50, "m", 11, 30, first.id]]);
  await history.save(target, earlier);
  assert.deepEqual(rows(target.sessionId), [
    ["earlier", at, "m", 11, 2, first.id], ["client", at + 50, "snapshot", 150, 30, undefined],
  ]);
  const restored = JSON.parse(String(snapshot(target.sessionId)[0].metrics));
  assert.deepEqual(restored._toolObservation, client.values.toolTime);
  assert.equal(restored._missing.thinking, "no-thinking");
  assert.equal(restored._fallbackModel, true);
  await history.save(target, { ...client, start: at + 1, sawQuestion: true, values: {} });
  const question = JSON.parse(String(snapshot(target.sessionId)[0].metrics));
  assert.equal(question._question, true);
  assert.equal(question._start, at + 1);
  assert.deepEqual(question.toolTime, client.values.toolTime);
  // An exact hash match can take the previously time-bound native regardless of causality.
  assert.deepEqual(await separate([first, a, { ...late, id: first.id }]), [
    [a.id, at + 50, "snapshot", undefined, 1, undefined], [first.id, at + 50, "m", 11, 1, first.id],
  ]);
  // An exact key discovered later must leave the unrelated native turn intact.
  const keyed = { ...second, id: a.id, grok: { unkeyed: false } as const };
  for (const order of orders([first, a, keyed])) {
    assert.deepEqual(await separate(order), [
      [first.id, at, "m", 11, undefined, undefined], ["a", at + 300, "m", 22, 1, "a"],
    ]);
  }
  for (const order of orders([first, { ...a, id: first.id }])) {
    const sessionId = String(count++);
    for (const sample of [...order, first]) await history.save({ provider: "grok", sessionId }, sample);
    assert.deepEqual(rows(sessionId), [[first.id, at + 50, "m", 11, 1, first.id]]);
  }
});

async function grokExportFixture(t: import("node:test").TestContext, model = "M") {
  const { DatabaseSync } = await import("node:sqlite");
  const dir = await mkdtemp(join(tmpdir(), "kit-grok-exports-"));
  const previous = process.env.GROK_HOME;
  process.env.GROK_HOME = dir;
  const folder = join(dir, "sessions", "export"), file = join(folder, "updates.jsonl"), meta = join(folder, "summary.json");
  await mkdir(folder, { recursive: true });
  const target = (sessionId: string) => ({ provider: "grok", sessionId });
  const completion = (eventId: string, sessionId?: string, modelId?: string, ttftMs = 125) =>
    JSON.stringify({ params: { sessionId, _meta: { agentTimestampMs: now, eventId },
      update: { sessionUpdate: "turn_completed", modelId, durationMs: 1000, ttftMs, usage: { outputTokens: 50 } } } }) + "\n";
  async function summary(id: string) {
    await writeFile(meta, JSON.stringify({ info: { id }, current_model_id: model }));
    await utimes(meta, new Date(now), new Date(now));
  }
  async function base(modelId: string | null, owner = "s") {
    const other = join(dir, "sessions", "base");
    await mkdir(other, { recursive: true });
    const started = JSON.stringify({ params: { sessionId: owner, _meta: { agentTimestampMs: now - 1000 },
      update: { sessionUpdate: "turn_started" } } });
    await writeFile(join(other, "updates.jsonl"), modelId ? completion("base", owner, modelId, 75) : started);
  }
  const active = new Set<() => Promise<void>>();
  t.after(async () => {
    for (const close of active) await close();
    if (previous === undefined) delete process.env.GROK_HOME; else process.env.GROK_HOME = previous;
    await rm(dir, { recursive: true, force: true });
  });
  async function open(name: string) {
    const root = join(dir, name);
    const history = createPerformanceHistory(root, () => now + dayMs);
    const today = target("today");
    if (!await history.hasTurn(today)) await history.save(today, { id: "probe", at: now + dayMs, model, values: {} });
    let writes = 0;
    const diagnostics = createSessionDiagnostics({ ...history, async saveSamples(...args) {
      writes++;
      return history.saveSamples(...args);
    } });
    const db = new DatabaseSync(join(root, (await readdir(root)).find(n => n.endsWith(".sqlite"))!), { readOnly: true });
    async function close() {
      active.delete(close);
      db.close();
      await diagnostics.stop();
    }
    active.add(close);
    async function snapshot() {
      const rows = db.prepare("SELECT * FROM turns WHERE session <> 'today' ORDER BY session,turn").all();
      const sources = db.prepare("SELECT * FROM grok_sources ORDER BY session,dir,turn").all();
      return { rows, sources, baseline: (await history.read(today)).baseline };
    }
    const version = () => [writes, db.prepare("PRAGMA data_version").get()!.data_version];
    async function unchanged(order: string) {
      const before = version(), expected = await snapshot();
      for (const session of order) assert.deepEqual(await read(session), expected);
      assert.deepEqual(version(), before);
    }
    async function read(session = "s") {
      await diagnostics.read({} as never, target(session));
      return snapshot();
    }
    return { close, snapshot, history, writes: () => writes, read, unchanged };
  }
  return { open, base, summary, completion, file, meta, folder, target };
}

for (const order of ["sx", "x", "s", "reopen"]) test("Grok sole export changes owner via " + order, async t => {
  const { open, summary, completion, file, meta, folder } = await grokExportFixture(t);
  await writeFile(file, completion("e"));
  await summary("s");
  let hot = await open("hot");
  const initial = await hot.read();
  assert.deepEqual(initial.rows.map(r => [r.session, r.turn]), [["s", "e"]]);
  const attrs = async () => {
    const { dev, ino, size, mtimeNs } = await stat(meta, { bigint: true });
    return { dev, ino, size, mtimeNs };
  };
  const before = await attrs();
  await summary("x");
  assert.deepEqual(await attrs(), before);
  if (order === "reopen") { await hot.close(); hot = await open("hot"); }
  const path = order === "reopen" ? "s" : order;
  const expected = await (await open("fresh")).read("x");
  assert.deepEqual(expected.rows.map(r => [r.session, r.turn]), [["x", "e"]]);
  assert.deepEqual(expected.baseline.first, point(125, "provider"));
  assert.deepEqual(expected.baseline.output, point(50, "whole-turn", 1000));
  for (const session of path) {
    assert.deepEqual(await hot.read(session), expected);
    const writes = hot.writes();
    assert.deepEqual(await hot.read(session), expected);
    assert.equal(hot.writes(), writes);
  }
  await hot.close();
  hot = await open("hot");
  assert.deepEqual(await hot.snapshot(), expected);
  await rm(folder, { recursive: true });
  assert.deepEqual(await hot.read("x"), expected);
});

test("Grok resolves long JSONL headers across directories without a summary", async t => {
  const { open, base, summary, completion, file, meta } = await grokExportFixture(t);
  await base("M");
  const chunk = (text: string) => JSON.stringify({ params: { sessionId: "s",
    update: { sessionUpdate: "agent_message_chunk", content: { text } } } });
  const hot = await open("hot");
  for (const size of [65535, 65536, 65537, 70000, 1024 * 1024]) {
    const first = chunk("a".repeat(size - Buffer.byteLength(chunk(""))));
    await writeFile(file, first + (size % 2 ? "\n" : "\r\n") + completion("extra", undefined, "M"));
    await summary("s");
    const full = await hot.read();
    assert.deepEqual(full.rows.map(r => r.turn), ["base", "extra"]);
    assert.deepEqual(full.baseline.first, { ...point(100, "provider", 2), samples: 2 });
    await rm(meta);
    assert.deepEqual(await hot.read(), full);
    const cold = await open("cold-" + size);
    assert.deepEqual(await cold.read(), full, String(size));
    await summary("s");
    assert.deepEqual(await cold.read(), full);
    await cold.close();
  }
});

for (const broken of ["summary", "empty"]) test("Grok preserves historical model and samples during " + broken + " rewrite", async t => {
  const { open, base, summary, completion, file, meta } = await grokExportFixture(t, "A");
  await base("B");
  await summary("s");
  await writeFile(file, completion("extra", "s"));
  const hot = await open("hot");
  const full = await hot.read();
  assert.equal(full.rows.find(r => r.turn === "extra")?.model, "A");
  assert.deepEqual(full.baseline.first, point(125, "provider"));
  assert.deepEqual(full.baseline.output, point(50, "whole-turn", 1000));
  if (broken === "summary") await writeFile(meta, '{"info":');
  else await writeFile(file, "");
  const during = await hot.read();
  assert.deepEqual(during.rows, full.rows);
  assert.deepEqual(during.baseline, full.baseline);
  assert.equal(JSON.parse(String(during.sources.find(r => r.turn === "extra")?.sample)).model, "A");
  await summary("s");
  await writeFile(file, completion("extra", "s"));
  assert.deepEqual(await hot.read(), await (await open("recovered")).read());
  await writeFile(file, JSON.stringify({ params: { sessionId: "s", update: { sessionUpdate: "turn_started" } } }));
  const fresh = await (await open("fresh")).read();
  assert.deepEqual(fresh.rows.map(r => r.turn), ["base"]);
  assert.deepEqual(await hot.read(), fresh);
});

test("Grok does not transfer a damaged export until the new owner has a complete log", async t => {
  const { open, summary, completion, file, meta } = await grokExportFixture(t);
  await summary("s");
  await writeFile(file, completion("e"));
  const hot = await open("hot");
  const original = await hot.read();
  await rm(meta);
  // A bad or oversized header still permits discovery of a later valid ID,
  // but cannot authorize a transfer, even when the new owner is read first.
  const valid = completion("e", "x", "M");
  for (const prefix of ["{\n", "a".repeat(1024 * 1024 + 1) + "\r\n"]) {
    await writeFile(file, prefix + valid);
    assert.deepEqual(await hot.read("x"), original);
    assert.deepEqual(await hot.read("s"), original);
    const fresh = await open("partial-" + prefix.length);
    assert.deepEqual((await fresh.read("x")).rows.map(r => r.session), ["x"]);
  }
  await summary("x");
  await writeFile(file, valid + "{");
  assert.deepEqual(await hot.read("s"), original);
  assert.deepEqual(await hot.read("x"), original);
  await writeFile(file, valid);
  assert.deepEqual(await hot.read("s"), await (await open("fresh")).read("x"));
});

test("Grok transfers only the claimed mirror after reopen, retaining Paseo and direct evidence", async t => {
  const { open, base, summary, completion, file, target } = await grokExportFixture(t);
  await base("B");
  await summary("s");
  await writeFile(file, completion("base", undefined, "A") + completion("shared") + completion("paired"));
  let hot = await open("hot");
  const seed: TurnSample[] = [
    { id: "paired", at: now, model: "client", values: { first: point(150, "clientStream") } },
    { id: "shared", at: now, model: "direct", grok: { unkeyed: false }, values: { cache: point(.5, "countedCache", 20) } },
  ];
  await hot.history.saveSamples(target("s"), seed);
  const before = await hot.read();
  assert.equal(before.rows.find(r => r.turn === "base")?.model, "A");
  await hot.close();
  await summary("x");
  hot = await open("hot");
  const moved = await hot.read("x");
  const fresh = await open("fresh");
  await fresh.history.saveSamples(target("s"), seed);
  await fresh.read("s");
  assert.deepEqual(moved, await fresh.read("x"));
  assert.deepEqual(moved.rows.filter(r => r.session === "s").map(r => [r.turn, r.model]),
    [["base", "B"], ["paired", "client"], ["shared", "direct"]]);
  await summary("s");
  assert.deepEqual(await hot.read("s"), before);
});

for (const via of ["summary", "log"]) for (const retained of ["B", null]) {
  test(`Grok partial transfer via ${via} with a retained ${retained ? "completion" : "start"}`, async t => {
    const { open, base, summary, completion, file, meta } = await grokExportFixture(t);
    await base(retained);
    const log = (id: string) => via === "summary" ? completion("e") : completion("e", id, "M");
    async function setOwner(id: string) {
      if (via === "summary") return summary(id);
      await writeFile(file, log(id));
      await utimes(file, new Date(now), new Date(now));
    }
    async function attrs() {
      const { dev, ino, size, mtimeNs } = await stat(via === "summary" ? meta : file, { bigint: true });
      return { dev, ino, size, mtimeNs };
    }
    await writeFile(file, log("x"));
    await setOwner("x");
    const fresh = await open("fresh");
    await fresh.read("s");
    const expected = await fresh.read("x");
    assert.deepEqual(expected.rows.map(r => [r.session, r.turn]), [...(retained ? [["s", "base"]] : []), ["x", "e"]]);
    assert.deepEqual(expected.baseline.first, point(125, "provider"));
    assert.deepEqual(expected.baseline.output, point(50, "whole-turn", 1000));
    const valid = log("x");
    const header = JSON.stringify({ params: { sessionId: "x", update: { sessionUpdate: "turn_started" } } });
    const broken = { head: "{\n" + valid, middle: header + "\n!\n" + valid, tail: valid + "{", empty: "" };
    for (const order of ["s", "x", "sx", "xs", "concurrent", ...Object.keys(broken)]) for (const reopen of [false, true]) {
      const name = order + reopen;
      await setOwner("s");
      let hot = await open(name);
      const initial = await hot.read();
      assert.equal(initial.rows.find(r => r.turn === "e")?.session, "s");
      const before = await attrs();
      await setOwner("x");
      assert.deepEqual(await attrs(), before);
      if (reopen) { await hot.close(); hot = await open(name); }
      if (order in broken) {
        await writeFile(file, broken[order as keyof typeof broken]);
        for (const session of "sxs") assert.deepEqual(await hot.read(session), initial, name);
        await writeFile(file, valid);
      }
      if (order === "concurrent") await Promise.all([hot.read("s"), hot.read("x")]);
      else for (const session of order in broken ? "s" : order) assert.deepEqual(await hot.read(session), expected, name);
      assert.deepEqual(await hot.snapshot(), expected, name);
      await hot.unchanged("sxxs");
      await hot.close();
      hot = await open(name);
      assert.deepEqual(await hot.snapshot(), expected);
      await hot.close();
    }
  });
}

test("Grok follows a two-way swap once and caches both final snapshots", async t => {
  const { open, base, summary, completion, file } = await grokExportFixture(t);
  await base("B", "x");
  await writeFile(file, completion("e"));
  await summary("s");
  const hot = await open("hot");
  await hot.read("s");
  await hot.read("x");
  await summary("x");
  await base("B", "s");
  const fresh = await open("fresh");
  await fresh.read("s");
  assert.deepEqual(await hot.read("s"), await fresh.read("x"));
  await hot.unchanged("xs");
});

const lineLimit = 1024 * 1024;
function paddedHeader(size: number, sessionId?: string) {
  const json = (padding: string) => JSON.stringify({ params: { sessionId }, padding: "字" + padding });
  return json("a".repeat(size - Buffer.byteLength(json(""))));
}

for (const size of [lineLimit - 2, lineLimit - 1, lineLimit]) for (const end of ["\n", "\r\n"]) {
  test(`Grok accepts ${size} JSON bytes before ${end.length === 1 ? "LF" : "CRLF"} during replacement and transfer`, async t => {
    const { open, base, completion, file } = await grokExportFixture(t);
    for (const multi of [false, true]) {
      if (multi) await base("B");
      for (const first of [false, true]) for (const path of ["replace", "s", "x"]) {
        const name = path + multi + first, owner = path === "replace" ? "s" : "x";
        const hot = await open("hot" + name);
        await writeFile(file, completion("previous", "s", "M", 250));
        assert.ok((await hot.read()).rows.some(r => r.turn === "previous"));
        const header = paddedHeader(size, first ? owner : undefined);
        await writeFile(file, header + end + completion("e", first ? undefined : owner, "M"));
        const fresh = await open("fresh" + name);
        await fresh.read("s");
        const expected = await fresh.read("x");
        assert.equal(expected.rows.find(r => r.turn === "e")?.session, owner);
        assert.deepEqual(expected.baseline.first, point(125, "provider"));
        assert.deepEqual(await hot.read(path === "x" ? "x" : "s"), expected, name);
        await hot.unchanged("sx");
        await fresh.close();
        await hot.close();
      }
    }
  });
}

test("Grok counts only JSON bytes at EOF and protects history on oversized lines", async t => {
  const { readRequestLines } = await import("../plugins/ccusage-stats/server/request-jsonl");
  const { open, base, completion, file } = await grokExportFixture(t);
  await base("B");
  const hot = await open("hot");
  await writeFile(file, completion("e", "s", "M"));
  const initial = await hot.read();
  for (const end of ["", "\r", "\n", "\r\n"]) for (const size of [lineLimit, lineLimit + 1]) {
    await writeFile(file, paddedHeader(size, "x") + end);
    let count = 0;
    const skipped = await readRequestLines(file, new AbortController().signal, () => count++);
    assert.deepEqual([count, skipped], size === lineLimit ? [1, 0] : [0, 1]);
    if (size > lineLimit) {
      assert.deepEqual(await hot.read("s"), initial);
      assert.deepEqual(await hot.read("x"), initial);
    }
  }
  await writeFile(file, completion("e", "x", "M"));
  assert.equal((await hot.read()).rows.find(r => r.turn === "e")?.session, "x");
  await hot.unchanged("sx");
});
