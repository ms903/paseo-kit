import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createPerformanceHistory } from "../plugins/ccusage-stats/server/performance-history";
import { activityPhase, agyRequestPerformance, dayMs, diagnoseTurn, point, type Row } from "../plugins/ccusage-stats/server/performance";
import { createAgentRoster, executionMode } from "../plugins/ccusage-stats/server/agent-roster";
import { observeTurn } from "../plugins/ccusage-stats/server/turn-observation";
import type { UsageObservation } from "../plugins/ccusage-stats/server/antigravity-attribution";
import { recordSessionSpeedRpc } from "../plugins/ccusage-stats/shared/speed";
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
  const chunks = [row(200,{type:"reasoning",text:"a"},2),row(500,{type:"reasoning",text:"abc"},3)];
  await Promise.resolve();
  for (const r of chunks) receive({event:{type:"timeline",item:r.item,turnId:"turn"},timestamp:r.timestamp,seq:r.seqStart} as Message);
  const merged = [{...chunks[1],seqStart:2,seqEnd:3}];
  assert.equal(probe.measures(merged,true).first?.value,200);
  assert.ok(probe.thinking()!.value>0);
  assert.equal(probe.measures([{...merged[0],seqStart:1}],true).first,undefined);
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

test("AGY request history uses the latest session/model hour, with token/time rather than percentage averages", () => {
  const make=(conversation:string,at:number,partial:Partial<UsageObservation> = {}):UsageObservation=>({
    conversation,hour:Math.floor(at/3600000)*3600000,first:at,last:at,day:"",file:"",model:"m",requests:1,cost:0,
    input:90,cached:10,output:10,firstSamples:1,firstSeconds:0.4,decodeSeconds:1,decodedTokens:10,decodeSamples:1,...partial
  } as UsageObservation);
  const agy=agyRequestPerformance([make("here",now,{thinkingTokens:60,thinkingMs:2000,thinkingSamples:1,tier:"priority",tierAt:now}),
    make("other",now-dayMs),make("older",now-2*dayMs,{cached:90,input:810,decodeSeconds:4,decodedTokens:90,firstSamples:3,firstSeconds:3}),
    make("ignore",now-dayMs,{model:"other"})],"here",now)!;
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
  const { createSessionDiagnostics } = await import("../plugins/ccusage-stats/server/performance-history");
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
