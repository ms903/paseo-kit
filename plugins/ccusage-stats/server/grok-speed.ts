import { lstat, open, opendir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { NativeRequest } from "../shared/requests";
import { pricingDeadline } from "./price-catalog";
import { point, type TurnSample } from "./performance";
import { readGrokRequests } from "./request-grok";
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
      let id: string | null = null;
      const summary = join(dir, "summary.json");
      const meta = await lstat(summary).catch(() => null);
      if (meta && !meta.isFile()) continue;
      if (meta && meta.size <= 65536) {
        try { id = text(object(JSON.parse(await readFile(summary, "utf8")).info).id); }
        catch { /* A partially written summary can be retried on refresh. */ }
      }
      id ??= await headerSession(join(dir, entry.name)).catch(() => undefined) ?? basename(dir);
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
    const files = new Map<string, string>();
    for (const dir of dirs) {
      const file = join(dir, "updates.jsonl");
      const meta = await lstat(file).catch(() => null);
      const summary = await lstat(join(dir, "summary.json")).catch(() => null);
      if (!meta?.isFile() || summary && !summary.isFile()) continue;
      const signature = [meta.dev, meta.ino, meta.size, meta.mtimeMs, meta.ctimeMs, summary?.mtimeMs].join(":");
      files.set(file, signature);
    }
    if ([...files].every(([file, signature]) => signatures.get(file) === signature)) return;
    // Neighboring completions may be in different exports of the same session.
    const samples: TurnSample[] = [];
    for (const file of files.keys()) {
      const metadata = new WeakMap<NativeRequest, { id: string; primary: boolean; unkeyed: boolean; start?: number }>();
      const { rows } = await readGrokRequests(file, 0, pricingDeadline(new AbortController().signal),
        (row, id, primary, unkeyed, start) => metadata.set(row, { id, primary, unkeyed, start }));
      const turns = new Map<string, { main: NativeRequest; prompt: number; cached: number; output: number }>();
      for (const row of rows) {
        if (row.session !== session || row.kind !== "turn" || row.status !== "success") continue;
        const { id, primary } = metadata.get(row)!;
        const turn = turns.get(id) ?? { main: row, prompt: 0, cached: 0, output: 0 };
        if (primary) turn.main = row;
        turn.prompt += (row.input ?? 0) + (row.cached ?? 0) + (row.cacheWrite ?? 0);
        turn.cached += row.cached ?? 0;
        turn.output += row.output ?? 0;
        turns.set(id, turn);
      }
      // Each model row repeats the same turn timing. Count that interval only once.
      for (const [id, { main, prompt, cached, output }] of turns) {
        const values: TurnSample["values"] = {};
        if (main.ttftMs !== null) values.first = point(main.ttftMs, "provider");
        if (output && main.durationMs) {
          const rate = output * 1000 / main.durationMs;
          if (rate <= 5000) values.output = point(rate, "whole-turn", main.durationMs);
        }
        if (prompt) values.cache = point(cached / prompt, "countedCache", prompt);
        const { unkeyed, start } = metadata.get(main)!;
        const grok: TurnSample["grok"] = unkeyed
          ? { unkeyed, minMatchAt: main.at - grokWindow, maxMatchAt: main.at + grokWindow }
          : { unkeyed };
        samples.push({ id, at: main.at, start, grok, model: main.model, fallbackModel: main.modelBasis === "unknown", values });
      }
    }
    // History computes boundaries with previously persisted exports in one transaction.
    if (typeof save === "function") {
      const distinct = new Map(samples.map(sample => [sample.id, sample]));
      for (const sample of grokNeighborhoods([...distinct.values()])) await save(sample);
    } else await save.saveAll(samples);
    for (const [file, signature] of files) {
      signatures.set(file, signature);
      if (signatures.size > 1024) signatures.delete(signatures.keys().next().value!);
    }
  };
}
