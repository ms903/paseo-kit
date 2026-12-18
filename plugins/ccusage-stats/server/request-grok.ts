import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { NativeRequest } from "../shared/requests";
import { readRequestLines } from "./request-jsonl";
import { usdTicks, milliseconds, object, record, safeError, splitUsage, stamp, text } from "./request-record";

/** Grok Build's updates.jsonl is authoritative at turn/model granularity. */
export async function readGrokRequests(file: string, since: number, signal: AbortSignal,
  onRow?: (row: NativeRequest, turnId: string, primary: boolean, unkeyed: boolean, start?: number) => void) {
  let session = basename(dirname(file)), model: string | null = null;
  try {
    const summary = join(dirname(file), "summary.json");
    if ((await stat(summary)).size <= 64 * 1024) {
      const saved = object(JSON.parse(await readFile(summary, "utf8")));
      session = text(object(saved.info).id) ?? session;
      model = text(saved.current_model_id);
    }
  } catch { /* Summary metadata is optional. */ }
  let started: number | null = null, first: number | null = null;
  const rows = new Map<string, NativeRequest>();
  let limited = false;
  const skipped = await readRequestLines(file, signal, (entry, line) => {
    const params = object(entry.params), update = object(params.update), meta = object(params._meta);
    const at = stamp(meta.agentTimestampMs) ?? stamp(entry.timestamp, "s");
    if (!at) return;
    const name = String(update.sessionUpdate ?? ""), currentSession = text(params.sessionId) ?? session;
    if (name === "turn_started") { started = at; first = null; return; }
    if (name === "agent_message_chunk" && first === null && text(object(update.content).text)) first = at;
    if (name === "current_model_update") { model = text(update.currentModelId) ?? model; return; }
    const compact = name === "context_compacted" || name === "compacted";
    const failed = ["turn_failed", "turn_error", "turn_cancelled", "turn_canceled", "turn_aborted", "error"].includes(name);
    if (name !== "turn_completed" && !failed && !compact) return;
    const usage = object(update.usage), models = object(usage.modelUsage);
    const entries = Object.keys(models).length ? Object.entries(models).map(([id, data]) => [id, object(data)] as const) : [[model, usage] as const];
    let turnId = text(meta.eventId) ?? text(update.turnId) ?? text(params.turnId);
    const unkeyed = turnId === null;
    const primary = text(update.modelId) ?? text(update.model) ?? model;
    for (const [id, raw] of entries) {
      const tokens = Object.keys(raw).length ? splitUsage(raw, true) : { input: null, cached: null, cacheWrite: null, output: null };
      if (!failed && !compact && !Object.values(tokens).some(value => value !== null && value > 0)) continue;
      const eventId = text(meta.eventId) ?? [at, JSON.stringify(tokens)].join(":");
      const nativeDuration = milliseconds(update.durationMs ?? object(update.timings).durationMs);
      const duration = nativeDuration ?? (started !== null ? milliseconds(at - started) : null);
      const ttft = milliseconds(update.ttftMs ?? object(update.timings).ttftMs) ??
        (started !== null && first !== null ? milliseconds(first - started) : null);
      const cost = usdTicks(raw.costUsdTicks);
      const row = record("grok", currentSession, eventId + ":" + (id ?? "unknown") + ":" + (compact ? "compact" : failed ? "error" : "usage"), at, {
        ...tokens, model: id, modelBasis: Object.keys(models).length ? "response" : id ? "session" : "unknown",
        kind: compact ? "compaction" : "turn", status: failed ? "error" : compact ? "recorded" : "success",
        durationMs: duration, ttftMs: ttft, timing: duration !== null || ttft !== null ? "turn" : "unknown",
        recordedCost: cost,
        error: failed ? safeError(update.error ?? update.message) : null,
      });
      // Keep the request table's per-model hash independent of the turn key.
      turnId ??= row.id;
      if (at >= since && !rows.has(row.id)) {
        rows.set(row.id, row);
        const start = started !== null && started < at ? started : duration ? at - duration : undefined;
        onRow?.(row, turnId, id === primary, unkeyed, start);
      }
    }
    while (rows.size > 50000) { rows.delete(rows.keys().next().value!); limited = true; }
    if (name === "turn_completed" || failed) { started = null; first = null; }
  });
  return { rows: [...rows.values()], skipped: skipped + Number(limited) };
}
