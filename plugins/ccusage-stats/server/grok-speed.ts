import { createHash } from "node:crypto";
import { lstat, open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { Point } from "../shared/performance";
import type { NativeRequest } from "../shared/requests";
import { pricingDeadline } from "./price-catalog";
import { point, type TurnSample } from "./performance";
import { readGrokRequests, type GrokModel, type GrokSummary } from "./request-grok";
import { object, text } from "./request-record";

// A project folder may only expose the session ID on update events.
async function headerSession(file: string) {
  const handle = await open(file, "r");
  try {
    const limit = 1024 * 1024;
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let pending = Buffer.alloc(0), dropping = false, damaged = false;
    function parse(line: Buffer) {
      try {
        const entry = object(JSON.parse(line.toString()));
        return text(object(entry.params).sessionId);
      } catch { damaged = true; }
    }
    let budget = 256 * limit;
    while (budget) {
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, budget));
      if (!bytesRead) break;
      budget -= bytesRead;
      let start = 0;
      while (start < bytesRead) {
        const end = chunk.subarray(0, bytesRead).indexOf(10, start);
        const part = chunk.subarray(start, end < 0 ? bytesRead : end);
        // Allow a trailing CR at the byte limit, even across a chunk boundary.
        if (!dropping && pending.length + part.length <= limit + 1) {
          pending = Buffer.concat([pending, part]);
          if (pending.length > limit && pending[limit] !== 13) dropping = true;
        } else dropping = true;
        if (dropping) damaged = true;
        if (end < 0) break;
        const id = !dropping && parse(pending);
        if (id) return { id, damaged };
        pending = Buffer.alloc(0);
        dropping = false;
        start = end + 1;
      }
    }
    if (!budget && (await handle.stat()).size > 256 * limit) return { damaged: true };
    const id = !dropping && pending.length ? parse(pending) : undefined;
    return { id, damaged };
  } finally { await handle.close(); }
}

// Retain only the bounded summary, never the log. Parse exactly the bytes
// that contributed to the digest, even if the sidecar is replaced meanwhile.
async function fingerprint(file: string, summary = false) {
  const handle = await open(file, "r");
  try {
    const meta = await handle.stat();
    if (!meta.isFile()) throw new Error("Invalid Grok export");
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let size = 0;
    const retain = summary && meta.size <= buffer.length;
    while (size < meta.size) {
      const offset = retain ? size : 0;
      const { bytesRead } = await handle.read(buffer, offset, Math.min(buffer.length - offset, meta.size - size));
      if (!bytesRead) throw new Error("Truncated Grok export");
      hash.update(buffer.subarray(offset, offset + bytesRead));
      size += bytesRead;
    }
    if ((await handle.stat()).size !== size) throw new Error("Grok export changed during read");
    const digest = size + ":" + hash.digest("hex");
    let saved: GrokSummary = null;
    if (retain) {
      try {
        const data = JSON.parse(buffer.toString("utf8", 0, size));
        if (data && typeof data === "object" && !Array.isArray(data))
          saved = { session: text(object(data.info).id), model: text(data.current_model_id) };
      } catch { /* A partial summary cannot authorize a replacement. */ }
    }
    return { digest, saved, size };
  } finally { await handle.close(); }
}

// Resolve ownership before reading the body. Only logs belonging to the
// requested session or its previous exports need full content validation.
type ExportFile = { dir: string; file: string; owner: string; saved: GrokSummary; summary?: string; damaged: boolean };

async function discover(root: string) {
  const files: ExportFile[] = [];
  let visited = 0, complete = true;
  async function walk(dir: string, depth: number) {
    if (depth > 8 || ++visited > 10000) { complete = false; return; }
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) await walk(join(dir, entry.name), depth + 1).catch(() => { complete = false; });
    }
    const updates = entries.find(e => e.name === "updates.jsonl");
    if (!updates) return;
    const file = join(dir, "updates.jsonl");
    const sidecar = entries.find(e => e.name === "summary.json");
    if (!updates.isFile() || sidecar && !sidecar.isFile()) { complete = false; return; }
    const summary = sidecar && await fingerprint(join(dir, sidecar.name), true);
    const saved = summary?.saved ?? null;
    const header = saved?.session ? undefined : await headerSession(file);
    const owner = saved?.session ?? header?.id ?? basename(dir);
    files.push({ dir: createHash("sha256").update(dir).digest("hex"), file, owner,
      saved: { session: owner, model: saved?.model ?? null }, summary: summary?.digest,
      damaged: !!(summary && !saved || header?.damaged) });
  }
  if ((await lstat(root).catch(() => null))?.isDirectory()) await walk(root, 0).catch(() => { complete = false; });
  files.sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
  return { files, complete };
}

export const grokWindow = 5000;

export function compareTurns(a: TurnSample, b: TurnSample) {
  return a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

// Equal timestamps share one cell. Only distinct completion times contribute
// boundaries, and an integer midpoint always belongs to the earlier cell.
export function grokNeighborhoods(samples: TurnSample[]) {
  samples.sort(compareTurns);
  for (let i = 0; i < samples.length;) {
    const at = samples[i].at;
    let end = i + 1;
    while (end < samples.length && samples[end].at === at) end++;
    const minMatchAt = Math.max(at - grokWindow, i ? Math.floor((samples[i - 1].at + at) / 2) + 1 : -Infinity);
    const maxMatchAt = Math.min(at + grokWindow, end < samples.length ? Math.floor((at + samples[end].at) / 2) : Infinity);
    for (; i < end; i++) {
      if (samples[i].grok?.unkeyed) samples[i].grok = { unkeyed: true, minMatchAt, maxMatchAt };
    }
  }
  return samples;
}

// The reader supplies all valid model rows in model-name order. Fixed tuples
// keep both object enumeration and request-table deduplication out of the ID.
function completionId(rows: NativeRequest[], { hasModels, explicitModel }: GrokModel, start?: number) {
  const { session, at, durationMs, ttftMs } = rows[0];
  const usage = rows.map(r => [hasModels ? r.model : null, r.input, r.cached, r.cacheWrite, r.output, r.recordedCost]);
  const signature = [session, at, start, durationMs, ttftMs, explicitModel, hasModels, usage];
  return "grok:" + createHash("sha256").update(JSON.stringify(signature)).digest("hex");
}

function modelRank(turn: TurnSample) {
  if (!turn.model || turn.fallbackModel) return 0;
  if (turn.modelSource === "alphabetical") return 1;
  if (turn.modelSource === "session") return 2;
  return 3; // Explicit response or authoritative Paseo footer.
}

export function grokModelSource(a: TurnSample, b: TurnSample) {
  const diff = modelRank(a) - modelRank(b);
  if (diff) return diff > 0 ? a : b;
  if (!a.model || !b.model) return a.model ? a : b;
  if (a.model === b.model) return a.modelSource ? a : b;
  return a.model < b.model ? a : b;
}

export function preferGrokMeasurement(prev: Point, next: Point) {
  if (next.basis !== prev.basis) return next.basis < prev.basis;
  if (next.samples !== prev.samples) return next.samples > prev.samples;
  if (next.weight !== prev.weight) return next.weight > prev.weight;
  return JSON.stringify(next) < JSON.stringify(prev);
}

// Mirrors of an unkeyed event only differ in their model evidence. Keyed
// exports can also supply complementary timings for the same turn.
function mergeExports(a: TurnSample, b: TurnSample): TurnSample {
  const source = grokModelSource(a, b);
  if (a.grok?.unkeyed && b.grok?.unkeyed) return source;
  const values: TurnSample["values"] = {};
  for (const key of ["first", "output", "cache"] as const) {
    const prev = a.values[key], next = b.values[key];
    if (prev || next) values[key] = next && (!prev || preferGrokMeasurement(prev, next)) ? next : prev;
  }
  const start = a.start === undefined || b.start === undefined ? a.start ?? b.start : Math.max(a.start, b.start);
  return { ...source, at: Math.max(a.at, b.at), start, grok: { unkeyed: false }, values };
}

export type GrokExport = { dir: string; healthy: boolean; turns: TurnSample[] };

export function combineExports(turns: Iterable<TurnSample>) {
  const samples = new Map<string, TurnSample>();
  for (const turn of turns) {
    const prior = samples.get(turn.id);
    samples.set(turn.id, prior ? mergeExports(prior, turn) : turn);
  }
  return [...samples.values()].sort(compareTurns);
}

type GrokSink = ((turn: TurnSample) => Promise<void>) | {
  directories?(session: string): Promise<Set<string>>;
  saveAll(turns: TurnSample[], complete: boolean, session: string, sources: GrokExport[]): Promise<void>;
};

export function createGrokReader() {
  const signatures = new Map<string, { digest: string; dirs: Set<string> }>();
  function remember(session: string, digest: string, dirs: Set<string>) {
    signatures.set(session, { digest, dirs });
    if (signatures.size > 1024) signatures.delete(signatures.keys().next().value!);
  }

  async function scan(session: string, save: GrokSink) {
    const root = join(process.env.GROK_HOME?.trim() || join(homedir(), ".grok"), "sessions");
    const snapshot = await discover(root);
    await ingest(session, save, snapshot);
  }

  async function ingest(session: string, save: GrokSink, snapshot: Awaited<ReturnType<typeof discover>>) {
    const cached = signatures.get(session);
    const previous = cached?.dirs ?? (typeof save === "object" ? await save.directories?.(session) : undefined);
    const moved = new Set(snapshot.files.filter(f => f.owner !== session && previous?.has(f.dir)));
    if (!snapshot.files.some(f => f.owner === session)) {
      // A missing directory is an archive. Follow a surviving export to its
      // new owner so even a lookup of just the old session transfers it once.
      if (!moved.size && cached?.digest === "[]") return;
      signatures.delete(session);
      const owners = new Set([...moved].filter(f => !f.damaged).map(f => f.owner));
      for (const owner of owners) await ingest(owner, save, snapshot);
      // Each destination has at least one file in this snapshot. Retain
      // archived directory IDs to detect a later reappearance under a new ID.
      const dirs = moved.size && typeof save === "object" ? await save.directories?.(session) : previous;
      if (snapshot.complete && ![...moved].some(f => dirs?.has(f.dir))) remember(session, "[]", dirs ?? new Set());
      return;
    }
    const files = [];
    let complete = snapshot.complete;
    for (const entry of snapshot.files) {
      if (entry.owner !== session && !moved.has(entry)) continue;
      const log = await fingerprint(entry.file);
      if (!log.size || entry.damaged) complete = false;
      files.push({ ...entry, log: log.digest, empty: !log.size });
    }
    const signature = JSON.stringify(files.filter(f => f.owner === session));
    if (complete && !moved.size && cached?.digest === signature) return;
    signatures.delete(session);
    const sources: GrokExport[] = [];
    for (const { dir, file, saved, owner, log, empty, damaged } of files) {
      const turns: TurnSample[] = [];
      const result = await readGrokRequests(file, 0, pricingDeadline(new AbortController().signal), (rows, main, turnId, start, context) => {
        if (owner !== session || main.session !== session) return;
        const id = turnId ?? completionId(rows, context, start);
        let prompt = 0, cached = 0, output = 0;
        for (const row of rows) {
          prompt += (row.input ?? 0) + (row.cached ?? 0) + (row.cacheWrite ?? 0);
          cached += row.cached ?? 0;
          output += row.output ?? 0;
        }
        const values: TurnSample["values"] = {};
        if (main.ttftMs !== null) values.first = point(main.ttftMs, "provider");
        if (output && main.durationMs) {
          const rate = output * 1000 / main.durationMs;
          if (rate <= 5000) values.output = point(rate, "whole-turn", main.durationMs);
        }
        if (prompt) values.cache = point(cached / prompt, "countedCache", prompt);
        const unkeyed = turnId === null;
        const grok: TurnSample["grok"] = unkeyed
          ? { unkeyed, minMatchAt: main.at - grokWindow, maxMatchAt: main.at + grokWindow }
          : { unkeyed };
        const { explicitModel, sessionModel } = context;
        const model = explicitModel ?? sessionModel ?? main.model;
        const modelSource = explicitModel ? "event" : sessionModel ? "session" : model ? "alphabetical" : undefined;
        const sample: TurnSample = { id, at: main.at, start, grok, model, modelSource, fallbackModel: !model, values };
        turns.push(sample);
      }, saved).catch(() => null);
      // The requests reader opens its own stream. A concurrent rewrite must
      // not authorize deletion of earlier turns or poison the signature.
      const healthy = !damaged && !empty && !!result && !result.skipped &&
        (await fingerprint(file).catch(() => null))?.digest === log;
      if (!healthy) complete = false;
      if (owner === session) sources.push({ dir, healthy, turns: combineExports(turns) });
    }
    const turns = combineExports(sources.flatMap(s => s.turns));
    if (typeof save === "function") {
      for (const sample of grokNeighborhoods(turns)) await save(sample);
    } else await save.saveAll(turns, complete, session, sources);
    // A transfer can change a cached session without ever reading it.
    const claimed = sources.filter(s => s.healthy).map(s => s.dir);
    for (const [owner, signature] of signatures) {
      if (claimed.some(dir => signature.dirs.has(dir))) signatures.delete(owner);
    }
    if (complete) remember(session, signature, new Set(claimed));
  }

  // Hook, backfill and interactive reads may race for the same session.
  const pending = new Map<string, Promise<void>>();
  return async (session: string, save: GrokSink) => {
    const previous = pending.get(session);
    const job = previous ? previous.catch(() => {}).then(() => scan(session, save)) : scan(session, save);
    pending.set(session, job);
    try { await job; }
    finally { if (pending.get(session) === job) pending.delete(session); }
  };
}
