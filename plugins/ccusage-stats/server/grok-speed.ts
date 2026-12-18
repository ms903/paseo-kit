import { createHash } from "node:crypto";
import { lstat, open, opendir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { Point } from "../shared/performance";
import type { NativeRequest } from "../shared/requests";
import { pricingDeadline } from "./price-catalog";
import { point, type TurnSample } from "./performance";
import { readGrokRequests, readGrokSummary, type GrokModel, type GrokSummary } from "./request-grok";
import { object, text } from "./request-record";

// A project folder may only expose the session ID on update events.
async function headerSession(file: string) {
  const handle = await open(file, "r");
  try {
    const header = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    for (const line of header.toString("utf8", 0, bytesRead).split("\n")) {
      try {
        const id = text(object(JSON.parse(line).params).sessionId);
        if (id) return id;
      } catch { /* Ignore malformed and truncated lines. */ }
    }
  } finally { await handle.close(); }
}

// Build the lookup from disk, never from a path supplied by an RPC caller.
async function discover(root: string) {
  const folders = new Map<string, string[]>();
  let visited = 0;
  async function walk(dir: string, depth: number) {
    if (depth > 8 || ++visited > 10000) return;
    const entries = await opendir(dir).catch(() => null);
    if (!entries) return;
    for await (const entry of entries) {
      if (entry.isDirectory()) await walk(join(dir, entry.name), depth + 1);
      if (!entry.isFile() || entry.name !== "updates.jsonl") continue;
      const summary = join(dir, "summary.json");
      const meta = await lstat(summary).catch(() => null);
      if (meta && !meta.isFile()) continue;
      const saved = meta && await readGrokSummary(summary, meta.size);
      const id = saved?.session ?? await headerSession(join(dir, entry.name)).catch(() => undefined) ?? basename(dir);
      folders.set(id, [...folders.get(id) ?? [], dir]);
    }
  }
  if ((await lstat(root).catch(() => null))?.isDirectory()) await walk(root, 0);
  return folders;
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

type GrokSink = ((turn: TurnSample) => Promise<void>) | { saveAll(turns: TurnSample[]): Promise<void> };

export function createGrokReader() {
  let index: ReturnType<typeof discover> | undefined, until = 0;
  const signatures = new Map<string, string>();
  return async (session: string, save: GrokSink) => {
    if (!index || Date.now() >= until) {
      index = discover(join(process.env.GROK_HOME?.trim() || join(homedir(), ".grok"), "sessions"));
      until = Date.now() + 15_000;
    }
    const dirs = (await index).get(session) ?? [];
    const files: { file: string; signature: string; saved: GrokSummary }[] = [];
    for (const dir of [...dirs].sort()) {
      const file = join(dir, "updates.jsonl");
      const meta = await lstat(file).catch(() => null);
      const path = join(dir, "summary.json");
      const summary = await lstat(path).catch(() => null);
      if (!meta?.isFile() || summary && !summary.isFile()) continue;
      const signature = [meta.dev, meta.ino, meta.size, meta.mtimeMs, meta.ctimeMs,
        summary?.dev, summary?.ino, summary?.size, summary?.mtimeMs, summary?.ctimeMs].join(":");
      // Same-size rewrites can share both timestamps. Include the parsed
      // context and use that exact snapshot when reading the completions.
      files.push({ file, signature, saved: summary && await readGrokSummary(path, summary.size) });
    }
    if (!files.length) { signatures.delete(session); return; }
    const signature = JSON.stringify(files);
    if (signatures.get(session) === signature) return;
    // Neighboring completions may be in different exports of the same session.
    const samples = new Map<string, TurnSample>();
    for (const { file, saved } of files) {
      await readGrokRequests(file, 0, pricingDeadline(new AbortController().signal), (rows, main, turnId, start, context) => {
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
      }, saved);
    }
    // History computes boundaries with previously persisted exports in one transaction.
    const turns = [...samples.values()];
    if (typeof save === "function") {
      for (const sample of grokNeighborhoods(turns)) await save(sample);
    } else await save.saveAll(turns.sort(compareTurns));
    signatures.set(session, signature);
    if (signatures.size > 1024) signatures.delete(signatures.keys().next().value!);
  };
}
