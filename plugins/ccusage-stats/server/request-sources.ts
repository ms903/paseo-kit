import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, opendir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import type { NativeRequest, RequestProvider } from "../shared/requests";
import { conversationFiles } from "./antigravity";
import { ANTIGRAVITY_READER } from "./antigravity-reader";
import { modelName } from "./antigravity-prices";
import { codexHomes } from "./codex-prices";
import { EMPTY_CATALOG, type PriceCatalog } from "./price-catalog";
import { readCodexRequests } from "./request-codex";
import { readGrokRequests } from "./request-grok";
import { record, safeError } from "./request-record";
import { accountData, parentsOf } from "./antigravity-attribution";

export interface RequestSource { file: string; provider: RequestProvider; signature: string; modifiedAt?: number }
const retention = 90 * 86_400_000;

export async function discoverRequestSources(now: number, signal: AbortSignal) {
  const sources: RequestSource[] = [];
  let visited = 0, skipped = 0;
  const unavailable = (error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") skipped++;
    return null;
  };
  async function walk(root: string, provider: "codex" | "grok", depth = 0): Promise<void> {
    if (signal.aborted) throw new Error("Request discovery cancelled");
    if (depth > 8 || ++visited > 10000 || sources.length >= 10000) { skipped++; return; }
    // Never follow links into unrelated trees or loop through profile mirrors.
    const meta = await lstat(root).catch(unavailable);
    if (!meta) return;
    if (meta.isSymbolicLink() || !meta.isDirectory()) { skipped++; return; }
    const entries = await opendir(root).catch(unavailable);
    if (!entries) return;
    for await (const entry of entries) {
      if (entry.isSymbolicLink()) { skipped++; continue; }
      const file = join(root, entry.name);
      if (entry.isDirectory()) await walk(file, provider, depth + 1);
      else if (entry.isFile() && (provider === "codex" ? /^rollout-.*\.jsonl(?:\.zst)?$/.test(entry.name) : entry.name === "updates.jsonl")) {
        if (sources.length >= 10000) { skipped++; break; }
        const current = await stat(file).catch(unavailable);
        if (!current || current.mtimeMs < now - retention) continue;
        const summary = provider === "grok" ? await stat(join(root, "summary.json")).catch(() => null) : null;
        sources.push({ file, provider, modifiedAt: current.mtimeMs, signature: JSON.stringify([current.dev, current.ino, current.size, current.mtimeMs,
          current.ctimeMs, summary?.size, summary?.mtimeMs]) });
      } else if (!(entry.isFile() && provider === "grok" && entry.name === "summary.json")) skipped++;
    }
  }
  for (const root of codexHomes()) {
    await walk(join(root, "sessions"), "codex");
    await walk(join(root, "archived_sessions"), "codex");
  }
  await walk(join(process.env.GROK_HOME?.trim() || join(homedir(), ".grok"), "sessions"), "grok");
  const agy = await conversationFiles(process.env.GEMINI_DIR || join(homedir(), ".gemini")).catch(() => { skipped++; return new Map(); });
  for (const { file, signature } of agy.values()) {
    if (sources.length >= 10000) { skipped++; break; }
    sources.push({ file, provider: "antigravity", signature, modifiedAt: Number(JSON.parse(signature)[1]) });
  }
  // Recent, actively written logs appear first while a cold index is building.
  sources.sort((a, b) => (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0) || b.file.localeCompare(a.file));
  return { sources, skipped };
}

const rawAgy = z.object({ file: z.string(), error: z.string().optional(), limited: z.boolean().optional(),
  activity: z.object({ parent: z.string() }).optional(),
  requests: z.array(z.object({ id: z.string(), at: z.number(), modelId: z.string(), label: z.string(), kind: z.literal("compaction").optional(),
    input: z.number().nullable(), cached: z.number().nullable(), output: z.number().nullable(),
    ttftMs: z.number().nullable(), decodeMs: z.number().nullable(), error: z.string().nullable(),
  })).optional(),
});

export async function readAgyRequests(file: string, since: number, signal: AbortSignal, catalog: PriceCatalog = EMPTY_CATALOG) {
  const output = await new Promise<string>((resolve, reject) => {
    const child = execFile(process.execPath, ["--input-type=module", "-e", ANTIGRAVITY_READER], {
      signal, timeout: 55_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true,
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin!.end(JSON.stringify({ files: [file], timezone: "UTC", contextBounds: [], details: true, since }));
  });
  const result = z.array(rawAgy).parse(JSON.parse(output))[0];
  if (!result || result.error) throw new Error("Could not read Antigravity requests");
  const session = basename(file, ".db");
  const rows = (result.requests ?? []).map(value => {
    const model = value.modelId || value.label ? modelName(value.modelId, value.label, catalog) : null;
    const error = safeError(value.error);
    return record("antigravity", session, value.id, value.at, { model, modelBasis: model ? "response" : "unknown",
      effort: /\((minimal|low|medium|high|xhigh|max|extra)\)/i.exec(value.label)?.[1].toLowerCase() ?? null,
      kind: value.kind ?? "request", status: error ? "error" : value.kind ? "recorded" : "success",
      input: value.input, cached: value.cached, cacheWrite: value.input === null ? null : 0, output: value.output,
      ttftMs: value.ttftMs, decodeMs: value.decodeMs, timing: value.ttftMs !== null || value.decodeMs !== null ? "provider" : "unknown",
      durationMs: value.ttftMs !== null && value.decodeMs !== null ? value.ttftMs + value.decodeMs : null, error });
  });
  return { rows, skipped: Number(!!result.limited), parent: result.activity?.parent };
}

export async function requestAttribution() {
  const { byId, labels } = await accountData();
  const parents = new Map<string, string | null | undefined>();
  const brainCache = new Map<string, Map<string, string>>();
  const findSpans = (id: string) => byId.get(id) ?? byId.get(id.toLowerCase());
  const apply = async (source: RequestSource, rows: NativeRequest[], parent?: string) => {
    if (source.provider !== "antigravity") return rows;
    let conversation: string | null | undefined = basename(source.file, ".db");
    if (!parent) parent = await parentsOf({ conversation, file: source.file }, brainCache) ?? undefined;
    rows = rows.map(row => ({ ...row, subagent: Boolean(parent) }));
    if (parent) parents.set(conversation, parent);
    const seen = new Set<string>();
    while (conversation && !findSpans(conversation) && !seen.has(conversation) && seen.size < 16) {
      seen.add(conversation);
      if (!parents.has(conversation)) parents.set(conversation, await parentsOf({ conversation,
        file: join(dirname(source.file), conversation + ".db") }, brainCache));
      conversation = parents.get(conversation);
    }
    const spans = conversation ? findSpans(conversation) : undefined;
    if (!spans) return rows;
    return rows.map(row => {
      const span = spans.findLast(span => span.since <= row.at);
      return span ? { ...row, account: span.accountId,
        accountLabel: labels.get(span.accountId) ?? (span.accountId === "default" ? "System sign-in" : span.accountId) } : row;
    });
  };
  return Object.assign(apply, { revision: createHash("sha256").update(JSON.stringify(["attr2", [...byId], [...labels]])).digest("hex") });
}

export function readRequestSource(source: RequestSource, since: number, signal: AbortSignal, catalog: PriceCatalog = EMPTY_CATALOG):
  Promise<{ rows: NativeRequest[]; skipped: number; parent?: string }> {
  return source.provider === "antigravity" ? readAgyRequests(source.file, since, signal, catalog) :
    source.provider === "codex" ? readCodexRequests(source.file, since, signal) : readGrokRequests(source.file, since, signal);
}
