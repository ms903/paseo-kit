import { lstat, open, opendir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { TurnPerformance } from "../shared/performance";
import { pricingDeadline } from "./price-catalog";
import { point } from "./performance";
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

export function createGrokReader() {
  let index: ReturnType<typeof discover> | undefined, until = 0;
  const signatures = new Map<string, string>();
  return async (session: string, save: (turn: TurnPerformance) => Promise<void>) => {
    if (!index || Date.now() >= until) {
      index = discover(join(process.env.GROK_HOME?.trim() || join(homedir(), ".grok"), "sessions"));
      until = Date.now() + 15_000;
    }
    for (const dir of (await index).get(session) ?? []) {
      const file = join(dir, "updates.jsonl");
      const meta = await lstat(file).catch(() => null);
      const summary = await lstat(join(dir, "summary.json")).catch(() => null);
      if (!meta?.isFile() || summary && !summary.isFile()) continue;
      const signature = [meta.dev, meta.ino, meta.size, meta.mtimeMs, meta.ctimeMs, summary?.mtimeMs].join(":");
      if (signatures.get(file) === signature) continue;
      const { rows } = await readGrokRequests(file, 0, pricingDeadline(new AbortController().signal));
      for (const row of rows) {
        if (row.session !== session || row.kind !== "turn" || row.status !== "success") continue;
        const values: TurnPerformance["values"] = {};
        if (row.ttftMs !== null) values.first = point(row.ttftMs, "provider");
        if (row.output && row.durationMs) {
          const rate = row.output * 1000 / row.durationMs;
          if (rate <= 5000) values.output = point(rate, "whole-turn", row.durationMs);
        }
        if (row.input !== null && row.cached !== null && row.input + row.cached > 0) {
          const prompt = row.input + row.cached;
          values.cache = point(row.cached / prompt, "countedCache", prompt);
        }
        await save({ id: row.id, at: row.at, model: row.model, values });
      }
      signatures.set(file, signature);
      if (signatures.size > 1024) signatures.delete(signatures.keys().next().value!);
    }
  };
}
