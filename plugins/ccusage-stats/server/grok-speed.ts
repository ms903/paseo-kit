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
    const header = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    let damaged = false;
    for (const line of header.toString("utf8", 0, bytesRead).split("\n")) {
      if (!line) continue;
      try {
        const id = text(object(JSON.parse(line).params).sessionId);
        if (id) return { id, damaged: false };
      } catch { damaged = true; }
    }
    return { id: undefined, damaged };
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
    return { digest, saved };
  } finally { await handle.close(); }
}

// Directory timestamps can tie too. Validate membership from directory
// entries and bounded ownership metadata on every lookup, including misses.
// Only stream full logs for the requested session.
async function discover(root: string, session: string, owners: Map<string, string>) {
  const files: { file: string; saved: GrokSummary; summary?: string; log: string }[] = [];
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
    const id = saved?.session ?? header?.id ?? basename(dir);
    // A damaged ownership record cannot prove that a mirror moved. Protect
    // both its last known owner and its fallback owner, or all if unknown.
    if (summary && !saved || header?.damaged) {
      const previous = owners.get(dir) ?? header?.id;
      if (!previous || previous === session || id === session) complete = false;
    } else {
      owners.set(dir, id);
      if (owners.size > 10000) owners.delete(owners.keys().next().value!);
    }
    if (id !== session) return;
    const { digest: log } = await fingerprint(file);
    files.push({ file, saved, summary: summary?.digest, log });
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

type GrokSink = ((turn: TurnSample) => Promise<void>) | { saveAll(turns: TurnSample[], complete: boolean): Promise<void> };

export function createGrokReader() {
  const owners = new Map<string, string>();
  const signatures = new Map<string, string>();
  async function scan(session: string, save: GrokSink) {
    const root = join(process.env.GROK_HOME?.trim() || join(homedir(), ".grok"), "sessions");
    const snapshot = await discover(root, session, owners);
    const { files } = snapshot;
    let complete = snapshot.complete;
    if (!files.length) { signatures.delete(session); return; }
    const signature = JSON.stringify(files);
    if (complete && signatures.get(session) === signature) return;
    // Partial imports can change the database even if a later scan returns
    // to the last known good bytes.
    signatures.delete(session);
    // Neighboring completions may be in different exports of the same session.
    const samples = new Map<string, TurnSample>();
    for (const { file, saved, log } of files) {
      const result = await readGrokRequests(file, 0, pricingDeadline(new AbortController().signal), (rows, main, turnId, start, context) => {
        if (main.session !== session) return;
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
        const prior = samples.get(id);
        samples.set(id, prior ? mergeExports(prior, sample) : sample);
      }, saved).catch(() => null);
      // The requests reader opens its own stream. A concurrent rewrite must
      // not authorize deletion of earlier turns or poison the signature.
      if (!result || result.skipped || (await fingerprint(file).catch(() => null))?.digest !== log) complete = false;
    }
    // History computes boundaries with previously persisted exports in one transaction.
    const turns = [...samples.values()];
    if (typeof save === "function") {
      for (const sample of grokNeighborhoods(turns)) await save(sample);
    } else await save.saveAll(turns.sort(compareTurns), complete);
    if (!complete) return;
    signatures.set(session, signature);
    if (signatures.size > 1024) signatures.delete(signatures.keys().next().value!);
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
