import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { NativeRequest } from "../shared/requests";
import { readRequestLines } from "./request-jsonl";
import { usdTicks, milliseconds, object, record, safeError, splitUsage, stamp, text } from "./request-record";

// Request rows keep their original model and hash. Only diagnostics need to
// distinguish a declared response model from the mutable session context.
export type GrokModel = {
  hasModels: boolean;
  explicitModel: string | null;
  sessionModel: string | null;
};

export async function readGrokSummary(file: string, size?: number) {
  try {
    if ((size ?? (await stat(file)).size) <= 64 * 1024) {
      const saved = object(JSON.parse(await readFile(file, "utf8")));
      return { session: text(object(saved.info).id), model: text(saved.current_model_id) };
    }
  } catch { /* Summary metadata is optional. */ }
  return null;
}

export type GrokSummary = Awaited<ReturnType<typeof readGrokSummary>>;

/** Grok Build's updates.jsonl is authoritative at turn/model granularity. */
export async function readGrokRequests(file: string, since: number, signal: AbortSignal,
  onTurn?: (rows: NativeRequest[], main: NativeRequest, turnId: string | null,
    start: number | undefined, context: GrokModel) => void, summary?: GrokSummary) {
  if (summary === undefined) summary = await readGrokSummary(join(dirname(file), "summary.json"));
  const session = summary?.session ?? basename(dirname(file));
  let model = summary?.model ?? null;
  let started: number | null = null, first: number | null = null;
  const rows = new Map<string, NativeRequest>();
  let limited = false;
  const skipped = await readRequestLines(file, signal, entry => {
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
    const hasModels = Object.keys(models).length > 0;
    const entries = hasModels ? Object.entries(models).map(([id, data]) => [id, object(data)] as const) : [[model, usage] as const];
    const duration = milliseconds(update.durationMs ?? object(update.timings).durationMs) ??
      (started !== null ? milliseconds(at - started) : null);
    const ttft = milliseconds(update.ttftMs ?? object(update.timings).ttftMs) ??
      (started !== null && first !== null ? milliseconds(first - started) : null);
    const turn: NativeRequest[] | undefined = onTurn && name === "turn_completed" && at >= since ? [] : undefined;
    for (const [id, raw] of entries) {
      const tokens = Object.keys(raw).length ? splitUsage(raw, true) : { input: null, cached: null, cacheWrite: null, output: null };
      if (!failed && !compact && !Object.values(tokens).some(value => value !== null && value > 0)) continue;
      const eventId = text(meta.eventId) ?? [at, JSON.stringify(tokens)].join(":");
      const cost = usdTicks(raw.costUsdTicks);
      const row = record("grok", currentSession, eventId + ":" + (id ?? "unknown") + ":" + (compact ? "compact" : failed ? "error" : "usage"), at, {
        ...tokens, model: id, modelBasis: hasModels ? "response" : id ? "session" : "unknown",
        kind: compact ? "compaction" : "turn", status: failed ? "error" : compact ? "recorded" : "success",
        durationMs: duration, ttftMs: ttft, timing: duration !== null || ttft !== null ? "turn" : "unknown",
        recordedCost: cost,
        error: failed ? safeError(update.error ?? update.message) : null,
      });
      // Two completions may share a request hash. Keep each event intact.
      turn?.push(row);
      if (at >= since && !rows.has(row.id)) rows.set(row.id, row);
    }
    if (turn?.length) {
      const turnId = text(meta.eventId) ?? text(update.turnId) ?? text(params.turnId);
      const start = started !== null && started < at ? started : duration ? at - duration : undefined;
      turn.sort((a, b) => {
        const left = a.model ?? "", right = b.model ?? "";
        return left < right ? -1 : left > right ? 1 : 0;
      });
      const byModel = (id: string | null) => turn.find(r => r.model === id);
      const modelId = text(update.modelId), response = text(update.model);
      const declared = hasModels ? byModel(modelId) ?? byModel(response) : undefined;
      const contextual = model ? byModel(model) : undefined;
      onTurn?.(turn, declared ?? contextual ?? turn[0], turnId, start, {
        hasModels, explicitModel: declared?.model ?? modelId ?? response, sessionModel: contextual?.model ?? null,
      });
    }
    while (rows.size > 50000) { rows.delete(rows.keys().next().value!); limited = true; }
    if (name === "turn_completed" || failed) { started = null; first = null; }
  });
  return { rows: [...rows.values()], skipped: skipped + Number(limited) };
}
