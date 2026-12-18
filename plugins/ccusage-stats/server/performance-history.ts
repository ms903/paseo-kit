import type { ReportCache } from "./report";
import { createGrokReader, grokWindow } from "./grok-speed";
import { readCodexRolloutSpeed } from "./codex-speed";
import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { observeTurn, type TurnObservation } from "./turn-observation";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { RpcInput } from "@getpaseo/plugin";
import type { recordSessionSpeedRpc } from "../shared/speed";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { metricIds, type Measures, type MetricId, type PerformanceTarget, type Point, type TurnPerformance } from "../shared/performance";
import { paseoHome } from "./ccusage";
import { agyDistance, agyWindow, dayMs, diagnoseTurn, point, utcDay, type AgyTurn, type Page, type Row, type TurnSample } from "./performance";
import { findAgent, indexedSession, type ObservationInfo } from "./session-speed";
import { speedSession, type SpeedSession } from "./speed-history";

type Paseo = PluginHandlerContext["paseo"];
type Handle = ReturnType<Paseo["agents"]["ref"]>;
type DbRow = { turn: string; at: number; model: string | null; metrics: string };
const empty = () => ({ turn: null, baseline: {} as Measures });
type Agy = Awaited<ReturnType<ReportCache["agyPerformance"]>>;
type AgySample = Pick<NonNullable<Agy>, "at" | "first" | "model" | "values">;
function agySample({ at, first, model, values }: AgySample): AgySample {
  return { at, first, model, values };
}
type Missing = NonNullable<TurnPerformance["missing"]>;
const rank: Record<Point["basis"], number> = {
  provider: 6, response: 6, "model-time": 6, "whole-turn": 5, decode: 5, requests: 5, countedCache: 5,
  reportedCache: 4, clientStream: 4, observed: 3, clientEstimate: 2, estimated: 1,
};

function preferMeasurement(id: MetricId, prev: Point, next: Point) {
  // Compare tool coverage before source rank, regardless of which writer arrived first.
  if (id === "toolTime" && (prev.basis === "observed" || prev.basis === "clientStream") &&
      (next.basis === "observed" || next.basis === "clientStream") && !!prev.approximate !== !!next.approximate)
    return !next.approximate;
  return rank[next.basis] > rank[prev.basis] || next.basis === prev.basis && prev.approximate && !next.approximate;
}

function mergeValues(turn: TurnPerformance, incoming: Measures) {
  for (const id of metricIds) {
    const next = incoming[id], prev = turn.values[id];
    if (next && (!prev || preferMeasurement(id, prev, next))) turn.values[id] = next;
    if (turn.values[id] && turn.missing) delete turn.missing[id];
  }
  if (turn.missing && (turn.values.toolTime || turn.values.success)) {
    if (turn.missing.success === "no-tools") delete turn.missing.success;
    if (turn.missing.toolTime === "no-tools") delete turn.missing.toolTime;
  }
}

// Keep the v1 database and its existing metric keys. Metadata never participates in aggregation.
type Stored = TurnSample & {
  archive?: AgySample;
  toolObservation?: Point;
  native?: TurnSample;
  paseo?: TurnSample;
};
function unpack(row: DbRow): Stored {
  const data = JSON.parse(row.metrics) as Measures & {
    _missing?: Missing; _agy?: AgySample; _fallbackModel?: boolean; _question?: boolean; _toolObservation?: Point;
    _start?: number; _nativeId?: string; _unkeyed?: TurnSample["grok"]; _native?: TurnSample; _paseo?: TurnSample;
  };
  const values: Measures = {};
  for (const id of metricIds) if (data[id]) values[id] = data[id];
  return { id: row.turn, at: row.at, model: row.model, values, missing: data._missing, archive: data._agy,
    fallbackModel: data._fallbackModel, sawQuestion: data._question, toolObservation: data._toolObservation,
    start: data._start, native: data._native, paseo: data._paseo,
    grok: data._unkeyed ?? (data._nativeId && !data._native ? { unkeyed: false } : undefined) };
}

function compatible(native: TurnSample, paseo: TurnSample) {
  const range = native.grok;
  return !!range?.unkeyed && paseo.at >= range.minMatchAt && paseo.at <= range.maxMatchAt &&
    (paseo.start === undefined || paseo.start <= native.at) && (native.start === undefined || native.start <= paseo.at);
}

// Called under BEGIN IMMEDIATE. A hash row is temporary until we have a Paseo ID.
// Look up an existing binding before consulting time, even on a full log replay.
function resolveGrok(db: DatabaseSync, session: string, sample: TurnSample, prior?: Stored) {
  function nearest(at: number, accept: (turn: Stored) => boolean) {
    const rows = db.prepare(`SELECT turn,at,model,metrics FROM turns WHERE provider='grok' AND session=?
      AND at BETWEEN ? AND ? AND turn<>? AND json_extract(metrics,'$._nativeId') IS NULL
      ORDER BY abs(at-?),turn`).all(session, at - grokWindow, at + grokWindow, sample.id, at) as DbRow[];
    for (const row of rows) {
      const turn = unpack(row);
      if (accept(turn)) return turn;
    }
  }
  function remove(id: string) {
    db.prepare("DELETE FROM turns WHERE provider='grok' AND session=? AND turn=?").run(session, id);
  }
  if (sample.grok) {
    if (sample.grok.unkeyed && (!prior || prior.grok?.unkeyed)) {
      const pending = prior;
      const bound = db.prepare(`SELECT turn,at,model,metrics FROM turns WHERE provider='grok' AND session=?
        AND json_extract(metrics,'$._nativeId')=?`).get(session, sample.id) as DbRow | undefined;
      prior = bound ? unpack(bound) : nearest(sample.at, p => !p.grok && compatible(sample, p));
      if (prior && pending) remove(pending.id);
    }
    if (!prior || prior.grok) return { sample, prior, native: undefined };
    return { sample: prior.paseo ?? prior, prior: undefined, native: sample };
  }
  const native = prior?.grok ? prior : prior?.native;
  const paseo = prior?.grok ? undefined : prior?.paseo ?? prior;
  if (native) return { sample, prior: paseo, native };
  const candidate = { ...sample, start: sample.start ?? paseo?.start, at: Math.max(sample.at, paseo?.at ?? sample.at) };
  const pending = nearest(candidate.at, n => compatible(n, candidate));
  if (pending) remove(pending.id);
  return { sample, prior: paseo, native: pending };
}

function preferBaseline(current: Point | undefined, prev: Point | undefined, next: Point) {
  if (!prev) return true;
  if (current?.basis === prev.basis) return false;
  if (current?.basis === next.basis) return true;
  return rank[next.basis] > rank[prev.basis] || rank[next.basis] === rank[prev.basis] && next.samples > prev.samples;
}

// Request buckets have no Paseo turn ID. Only associate nearby observations on the same model.
function lookupAgy(target: SpeedSession, lookup?: ReportCache["agyPerformance"], turn?: AgyTurn) {
  if (target.provider === "antigravity") return lookup?.(target.sessionId, turn).catch(() => null);
}
function matchesAgy(turn: TurnPerformance, native: AgySample) {
  return (!turn.model || turn.model === native.model) && agyDistance(turn.at, native.first ?? native.at, native.at) <= agyWindow;
}
function enrichAgy(turn: TurnPerformance, native: AgySample) {
  if (!matchesAgy(turn, native)) return;
  turn.model ||= native.model;
  mergeValues(turn, native.values);
}

export function createPerformanceHistory(dir = join(paseoHome(), "cache", "ccusage-stats"), now = Date.now) {
  let opened: Promise<DatabaseSync> | undefined;
  let lastPruned = -1, closed = false;
  function open() {
    if (closed) throw new Error("Performance history has closed.");
    opened ??= import("node:sqlite").then(({ DatabaseSync }) => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const db = new DatabaseSync(join(dir, "performance-" + createHash("sha256").update(hostname()).digest("hex").slice(0, 16) + "-v1.sqlite"));
      db.exec(`PRAGMA busy_timeout=2000;
        CREATE TABLE IF NOT EXISTS turns(provider TEXT NOT NULL, session TEXT NOT NULL, turn TEXT NOT NULL,
          at INTEGER NOT NULL, model TEXT, metrics TEXT NOT NULL, PRIMARY KEY(provider,session,turn));
        CREATE INDEX IF NOT EXISTS model_days ON turns(provider,model,at);
        CREATE INDEX IF NOT EXISTS latest_session ON turns(provider,session,at DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS grok_binding ON turns(session,json_extract(metrics,'$._nativeId'))
          WHERE provider='grok';`);
      return db;
    }).catch(error => { opened = undefined; throw error; });
    return opened;
  }
  function write(db: DatabaseSync, target: SpeedSession, turn: Stored, native?: TurnSample) {
    const model = native?.model || turn.model;
    const fallback = native?.model ? native.fallbackModel : turn.fallbackModel;
    // Preserve the separate evidence for late starts and replay. Only the combined
    // measurements are visible to reads and the baseline aggregate.
    const metrics = JSON.stringify({ ...turn.values, ...native?.values, _missing: turn.missing,
      _question: turn.sawQuestion, _toolObservation: turn.toolObservation, _agy: turn.archive,
      _fallbackModel: model && fallback ? true : undefined,
      _start: target.provider === "grok" ? turn.start : undefined,
      _unkeyed: turn.grok?.unkeyed ? turn.grok : undefined,
      _nativeId: native?.id ?? (turn.grok && !turn.grok.unkeyed ? turn.id : undefined),
      _native: native, _paseo: native && native.id !== turn.id ? turn : undefined });
    const at = Math.max(turn.at, native?.at ?? turn.at);
    db.prepare(`INSERT INTO turns VALUES(?,?,?,?,?,?) ON CONFLICT(provider,session,turn)
      DO UPDATE SET at=excluded.at,model=excluded.model,metrics=excluded.metrics`)
      .run(target.provider, target.sessionId, turn.id, Math.trunc(at), model, metrics);
  }
  async function save(target: SpeedSession, sample: TurnSample, archive?: AgySample) {
    const day = utcDay(now());
    if (sample.at < day - 45 * dayMs || sample.at > now() + 60_000) return;
    // A model-only footer can still correct a previous snapshot and its archive.
    const turnModel = sample.model && !sample.fallbackModel;
    if (!archive && !turnModel && !sample.sawQuestion && !Object.keys(sample.values).length && !Object.keys(sample.missing ?? {}).length) return;
    const db = await open();
    if (lastPruned !== day) {
      db.prepare("DELETE FROM turns WHERE at < ?").run(day - 45 * dayMs);
      lastPruned = day;
    }
    // The first full observation wins ties. Provider measurements supersede estimates,
    // irrespective of whether the phone, desktop or completion hook arrives first.
    db.exec("BEGIN IMMEDIATE");
    try {
      const old = db.prepare("SELECT turn,at,model,metrics FROM turns WHERE provider=? AND session=? AND turn=?")
        .get(target.provider, target.sessionId, sample.id) as DbRow | undefined;
      let prior = old && unpack(old), native: TurnSample | undefined;
      if (target.provider === "grok") {
        // An exact key can arrive after a time match. Restore the unrelated hash row first.
        if (sample.grok && prior?.native && prior.native.id !== sample.id) write(db, target, prior.native);
        ({ sample, prior, native } = resolveGrok(db, target.sessionId, sample, prior));
      }
      // A snapshot can fill an empty model, but only turn-level evidence can replace one.
      const source = prior?.model && (!sample.model || sample.fallbackModel) ? prior : sample;
      const model = source.model || null, fallbackModel = source.fallbackModel;
      const turn = { ...sample, values: prior?.values ?? {}, missing: { ...prior?.missing, ...sample.missing } };
      // A footer can arrive before the tool rows. Keep the best individual timing
      // behind it until we know whether the aggregate includes a question.
      const sawQuestion = prior?.sawQuestion || sample.sawQuestion;
      const incoming = { ...sample.values };
      const prev = turn.values.toolTime, next = incoming.toolTime;
      let observed = prev?.basis === "provider" ? prior?.toolObservation : prev;
      if (next && next.basis !== "provider" && (!observed || preferMeasurement("toolTime", observed, next))) observed = next;
      if (sawQuestion) {
        // Only a rollout that itself filtered questions can supply a clean provider gap.
        if (prev?.basis === "provider" && !prior?.sawQuestion) delete turn.values.toolTime;
        if (next?.basis === "provider" && !sample.sawQuestion) delete incoming.toolTime;
        if (observed && incoming.toolTime?.basis !== "provider") incoming.toolTime = observed;
      }
      mergeValues(turn, incoming);
      const merged: Stored = {
        id: sample.id, at: Math.max(sample.at, prior?.at ?? sample.at), model, fallbackModel, values: turn.values,
        missing: Object.keys(turn.missing).length ? turn.missing : undefined, sawQuestion: sawQuestion || undefined,
        toolObservation: !sawQuestion && turn.values.toolTime?.basis === "provider" ? observed : undefined,
        archive: [archive, prior?.archive].find(a => a && (!model || a.model === model)),
        start: sample.start !== undefined && sample.start < sample.at ? sample.start : prior?.start, grok: sample.grok,
      };
      if (native && native.id !== merged.id && !compatible(native, merged)) {
        // A client report can precede the hook that proves these intervals are disjoint.
        write(db, target, native);
        native = undefined;
      }
      write(db, target, merged, native);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  async function hasTurn(target: SpeedSession) {
    const db = await open();
    return !!db.prepare("SELECT 1 FROM turns WHERE provider=? AND session=? LIMIT 1").get(target.provider, target.sessionId);
  }
  async function read(target: SpeedSession, lookup?: ReportCache["agyPerformance"] | Agy) {
    const db = await open();
    const row = db.prepare(`SELECT turn,at,model,metrics FROM turns WHERE provider=? AND session=?
      ORDER BY at DESC, (model IS NOT NULL AND json_extract(metrics,'$._fallbackModel') IS NOT TRUE) DESC LIMIT 1`)
      .get(target.provider, target.sessionId) as DbRow | undefined;
    const native = typeof lookup === "function"
      ? await lookupAgy(target, lookup, row && { at: row.at, model: row.model, allowNewer: true })
      : lookup;
    let turn: TurnPerformance;
    if (row && (!native || native.at <= row.at + agyWindow)) {
      const { values, missing, archive } = unpack(row);
      turn = { id: row.turn, at: row.at, model: row.model, values, missing };
      if (native?.requests) enrichAgy(turn, native);
      if (archive) enrichAgy(turn, archive);
    } else if (native) {
      turn = { id: "agy:" + native.at, at: native.at, model: native.model, values: { ...native.values } };
    } else return empty();
    const baseline: Measures = {};
    if (turn.model) {
      const end = utcDay(now());
      const rows = db.prepare(`SELECT j.key AS metric, json_extract(j.value,'$.basis') AS basis,
        1.0 * SUM(json_extract(j.value,'$.value') * json_extract(j.value,'$.weight')) / SUM(json_extract(j.value,'$.weight')) AS value,
        MAX(json_extract(j.value,'$.approximate')) AS approximate, SUM(json_extract(j.value,'$.weight')) AS weight, SUM(json_extract(j.value,'$.samples')) AS samples
        FROM turns, json_each(turns.metrics) j WHERE provider=? AND model=? AND at>=? AND at<?
          AND j.key NOT GLOB '_*' AND NOT (session=? AND turn=?) GROUP BY j.key,basis`)
        .all(target.provider, turn.model, end - 14 * dayMs, end, target.sessionId, turn.id);
      for (const r of rows) {
        const id = r.metric as MetricId;
        if (!metricIds.includes(id)) continue;
        const candidate = {
          value: Number(r.value), weight: Number(r.weight), samples: Number(r.samples), basis: r.basis as Point["basis"], ...(r.approximate ? { approximate: true } : {}),
        };
        if (preferBaseline(turn.values[id], baseline[id], candidate)) baseline[id] = candidate;
      }
      if (native?.model === turn.model) for (const id of metricIds) {
        const candidate = native.baseline[id];
        if (candidate && candidate.basis !== baseline[id]?.basis && preferBaseline(turn.values[id], baseline[id], candidate))
          baseline[id] = candidate;
      }
    }
    // v1 rows and sources without event detail cannot establish why a metric is absent.
    for (const id of metricIds) {
      if (id !== "stepFirst" && !turn.values[id]) (turn.missing ??= {})[id] ??= "unreported";
    }
    return { turn, baseline };
  }
  return { save, read, hasTurn, async close() { closed = true; const previous = opened; opened = undefined; (await previous)?.close(); } };
}

type Recovery = { target: SpeedSession; page: Page; cursor: Page["startCursor"] };

function validPage(page: Page, cursor: Page["startCursor"], epoch?: string, expected?: SpeedSession) {
  if (expected) {
    const actual = speedSession(page.agent);
    if (actual?.provider !== expected.provider || actual.sessionId !== expected.sessionId) return false;
  }
  if ((expected || epoch !== undefined) && (page.reset || page.staleCursor || page.gap)) return false;
  if (epoch !== undefined && page.epoch !== epoch) return false;
  return !cursor || !page.startCursor || page.startCursor.seq < cursor.seq;
}

async function turnRows(ref: Handle, id: string, recovery?: Recovery) {
  // Replay the page containing the completed turn, leaving the full page budget for its own rows.
  let cursor = recovery?.cursor ?? null, epoch = recovery?.page.epoch;
  const rows: Row[] = [];
  for (let page = 0; page < 6; page++) {
    const result: Page = await ref.timeline.refetch({ projection: "canonical", direction: cursor ? "before" : "tail",
      ...(cursor ? { cursor } : {}), limit: 128 });
    if (!validPage(result, cursor, epoch, recovery?.target)) return { rows: [], complete: false, epoch: null };
    epoch = result.epoch;
    const matching = result.entries.filter(row => row.turnId === id);
    rows.unshift(...matching);
    const first = result.entries.findIndex(row => row.turnId === id);
    if (!result.hasOlder || first > 0 || matching.some(r => r.item.type === "user_message") ||
      (!matching.length && rows.length)) return { rows, complete: true, epoch };
    if (!result.startCursor) break;
    cursor = result.startCursor;
  }
  return { rows, complete: false, epoch };
}

export async function performanceTarget(paseo: Paseo, input: PerformanceTarget) {
  if ("agentId" in input) return speedSession((await paseo.agents.ref(input.agentId).refresh())?.agent);
  return indexedSession(input.provider, input.sessionId);
}

export function createSessionDiagnostics(history = createPerformanceHistory(), agyPerformance?: ReportCache["agyPerformance"]) {
  const starts = new Map<string, TurnObservation>();
  const jobs = new Set<Promise<void>>();
  let epoch = 0;
  function begin(paseo: Paseo, agentId: string, id: string | null) {
    if (!id || starts.get(agentId)?.id === id) return;
    starts.get(agentId)?.stop();
    if (starts.size >= 2048) {
      const oldest = starts.keys().next().value!;
      starts.get(oldest)?.stop(); starts.delete(oldest);
    }
    starts.set(agentId, observeTurn(paseo.agents.ref(agentId), id, Date.now()));
  }
  async function capture(ref: Handle, id: string, observation?: TurnObservation, recovery?: Recovery) {
    const generation = epoch;
    const [tail, canonical] = await Promise.all([
      recovery?.page ?? ref.timeline.refetch({ direction: "tail", limit: 32 }), turnRows(ref, id, recovery),
    ]);
    const target = speedSession(tail.agent);
    if (!target || generation !== epoch || canonical.epoch !== tail.epoch) return;
    const rows = canonical.rows;
    const footer = tail.entries.find(r => r.turnId === id && r.turnMetrics?.length)
      ?? rows.find(r => r.turnMetrics?.length);
    const at = Date.parse(rows.at(-1)?.timestamp ?? footer?.timestamp ?? "");
    const model = recovery ? null : tail.agent?.runtimeInfo?.model ?? tail.agent?.model ?? null;
    if (!Number.isFinite(at)) {
      if (recovery) return;
      const native = await lookupAgy(target, agyPerformance, { at: Date.now(), model });
      if (native?.requests && generation === epoch && native.at >= (observation?.start ?? Date.now() - agyWindow))
        await history.save(target, { id, at: native.at, model: native.model, fallbackModel: true, values: {} },
          agySample(native));
      return;
    }
    const prompt = rows.find(row => row.item.type === "user_message");
    const promptAt = prompt && Date.parse(prompt.timestamp);
    const turn = diagnoseTurn(rows, footer, { id, at, start: observation?.start ?? promptAt, complete: canonical.complete,
      model, sawTools: observation?.sawTools, sawQuestion: observation?.sawQuestion });
    if (observation) {
      const streamed = observation.measures(rows, canonical.complete);
      for (const key of metricIds) {
        const v = streamed[key], prev = turn.values[key];
        if (v && (!prev || prev.basis === "observed" && (!v.approximate || prev.approximate) || prev.basis === "estimated")) {
          turn.values[key] = v;
          if (turn.missing) delete turn.missing[key];
        }
      }
    }
    const native = await lookupAgy(target, agyPerformance, turn);
    const nearby = native?.requests && matchesAgy(turn, native)
      ? agySample(native) : undefined;
    if (nearby) turn.model ||= nearby.model;
    if (generation === epoch) await history.save(target, turn, nearby);
    if (nearby) enrichAgy(turn, nearby);
    const { fallbackModel, sawQuestion, start, ...result } = turn;
    return result;
  }
  let grok = createGrokReader();
  let imported = new WeakSet<Awaited<ReturnType<typeof readCodexRolloutSpeed>>>();
  async function rollout(target: SpeedSession, createdAt?: string) {
    const generation = epoch;
    if (target.provider === "grok") {
      await grok(target.sessionId, async turn => {
        if (generation === epoch) await history.save(target, turn);
      }).catch(() => {});
    } else if (target.provider === "codex") {
      const native = await readCodexRolloutSpeed(target.sessionId, createdAt).catch(() => null);
      if (!native || imported.has(native)) return;
      for (const turn of native.performances) {
        if (generation !== epoch) return;
        await history.save(target, turn);
      }
      imported.add(native);
    }
  }
  function end(paseo: Paseo, agentId: string, id: string | null) {
    const start = starts.get(agentId);
    if (start?.id === id) { start.stop(); starts.delete(agentId); }
    if (!id) return;
    const ref = paseo.agents.ref(agentId);
    const job = Promise.allSettled([
      capture(ref, id, start?.id === id ? start : undefined),
      ref.refresh().then(async snapshot => { const target = speedSession(snapshot?.agent); if (target) await rollout(target, snapshot?.agent?.createdAt); }),
    ]).then(() => {});
    jobs.add(job);
    void job.catch(() => {}).finally(() => jobs.delete(job));
  }
  const scans = new Map<string, { running: boolean; until: number }>();
  async function backfill(paseo: Paseo, provider: string, generation: number) {
    const since = utcDay(Date.now()) - 14 * dayMs;
    const deadline = Date.now() + 45_000;
    const live = () => epoch === generation && Date.now() < deadline;
    let cursor: string | undefined;
    for (let page = 0; page < 8 && live(); page++) {
      const agents = await paseo.agents.list({ filter: { includeArchived: true, includeBackground: true },
        sort: [{ key: "updated_at", direction: "desc" }], page: { limit: 64, cursor }, timeout: 3000 });
      for (const { agent } of agents.entries) {
        if (!live() || Date.parse(agent.updatedAt) < since) return;
        const expected = speedSession(agent);
        if (!expected || expected.provider !== provider) continue;
        await rollout(expected, agent.createdAt);
        const ref = paseo.agents.ref(agent.id);
        let before: Page["startCursor"] = null, epochSeen: string | undefined;
        for (let n = 0; n < 4 && live(); n++) {
          const tail: Page = await ref.timeline.refetch({ direction: before ? "before" : "tail",
            ...(before ? { cursor: before } : {}), limit: 96 });
          const actual = speedSession(tail.agent);
          if (actual?.provider !== provider || actual.sessionId !== expected.sessionId || tail.gap || tail.staleCursor ||
            epochSeen && tail.epoch !== epochSeen) break;
          epochSeen = tail.epoch;
          for (const row of tail.entries) {
            if (!live()) return;
            const at = Date.parse(row.timestamp);
            if (at < since || !row.turnId || !row.turnMetrics?.some(m => m.label === "Model" && m.value)) continue;
            const sample = diagnoseTurn([], row, { id: row.turnId, at, complete: false });
            await history.save(expected, sample);
          }
          if (!tail.hasOlder || !tail.startCursor || before?.seq === tail.startCursor.seq ||
            Date.parse(tail.entries[0]?.timestamp ?? "") < since) break;
          before = tail.startCursor;
        }
      }
      if (!agents.pageInfo.nextCursor || cursor === agents.pageInfo.nextCursor) break;
      cursor = agents.pageInfo.nextCursor;
    }
  }
  function startScan(paseo: Paseo, provider: string) {
    const prev = scans.get(provider);
    if (prev && (prev.running || prev.until > Date.now())) return prev.running;
    const state = { running: true, until: Date.now() + 6 * 3600_000 };
    scans.set(provider, state);
    const job = backfill(paseo, provider, epoch).catch(() => { state.until = Date.now() + 60_000; });
    jobs.add(job);
    void job.finally(() => { state.running = false; jobs.delete(job); });
    return true;
  }
  async function recover(paseo: Paseo, input: PerformanceTarget, target: SpeedSession) {
    const generation = epoch;
    const id = "agentId" in input ? input.agentId : (await findAgent(paseo, target))?.id;
    if (!id) return;
    const ref = paseo.agents.ref(id);
    let cursor: Page["startCursor"] = null, epochSeen: string | undefined, active: string | undefined;
    for (let n = 0; n < 16; n++) {
      const page: Page = await ref.timeline.refetch(cursor
        ? { direction: "before", cursor, limit: 128 } : { direction: "tail", limit: 64 });
      if (generation !== epoch || !validPage(page, cursor, epochSeen, target)) return;
      epochSeen = page.epoch;
      const current = page.agent?.activeTurn?.turnId;
      if (n === 0) active = current;
      const last = page.entries.findLast(row => row.turnId && row.turnId !== active && row.turnId !== current);
      if (last?.turnId) return capture(ref, last.turnId, undefined, { target, page, cursor });
      if (!page.hasOlder || !page.startCursor) return;
      cursor = page.startCursor;
    }
  }
  async function read(paseo: Paseo, input: PerformanceTarget, scan = false) {
    const snapshot = "agentId" in input ? (await paseo.agents.ref(input.agentId).refresh())?.agent : undefined;
    const target = "agentId" in input ? speedSession(snapshot) : indexedSession(input.provider, input.sessionId);
    let liveFirst: { id: string; ms: number } | undefined;
    if ("agentId" in input) {
      const probe = starts.get(input.agentId);
      if (probe?.firstSeen()) {
        let ms = probe.firstLatency([], false);
        if (ms === undefined) {
          const page = await turnRows(paseo.agents.ref(input.agentId), probe.id);
          ms = probe.firstLatency(page.rows, page.complete);
        }
        if (ms !== undefined) liveFirst = { id: probe.id, ms };
      }
    }
    if (!target) return { ...empty(), liveFirst };
    await rollout(target, snapshot?.createdAt);
    // A synthetic AGY result must not prevent recovery of a real Paseo turn.
    const sample = await history.hasTurn(target) ? undefined : await recover(paseo, input, target).catch(() => undefined);
    const saved = await history.read(target, agyPerformance);
    if (!saved.turn && sample) return { turn: sample, baseline: {}, liveFirst };
    return { ...saved, liveFirst, backfilling: scan && !!saved.turn?.model && startScan(paseo, target.provider) };
  }
  async function observed(target: SpeedSession, info: ObservationInfo, input: RpcInput<typeof recordSessionSpeedRpc>) {
    const o = input.observation;
    if (!o) return;
    const values: Measures = {};
    if (o.toolMs !== undefined) {
      values.toolTime = point(o.toolMs, "clientStream");
      if (o.toolApproximate) values.toolTime.approximate = true;
    }
    if (o.thinkingRate !== undefined) values.thinking = { ...point(o.thinkingRate, "clientStream", o.thinkingMs ?? 1), approximate: true };
    if (o.firstMs !== undefined) values.first = point(o.firstMs, "clientStream");
    if (o.prompt && o.cached !== undefined && o.cached <= o.prompt) values.cache = point(o.cached / o.prompt, "countedCache", o.prompt);
    const decode = input.samples.find(s => s.basis === "decode");
    if (decode) values.output = point(decode.tokensPerSecond, decode.approximate ? "clientEstimate" : "decode", decode.durationMs ?? 1);
    await history.save(target, { id: o.turnId, at: info.at, model: info.model, fallbackModel: !info.authoritativeModel, values });
  }
  function clear() {
    epoch++;
    grok = createGrokReader();
    imported = new WeakSet();
    scans.clear();
    for (const obs of starts.values()) obs.stop();
    starts.clear();
  }
  return { begin, end, read, observed, live(agentId: string, turnId?: string) {
    const live = starts.get(agentId); return live?.id === turnId ? live : undefined;
  }, clear, async stop() {
    clear(); await Promise.allSettled(jobs); await history.close();
  } };
}
