import { basename } from "node:path";
import type { NativeRequest } from "../shared/requests";
import { readRequestLines } from "./request-jsonl";
import { milliseconds, object, record, safeError, splitUsage, stamp, text } from "./request-record";

export async function readCodexRequests(file: string, since: number, signal: AbortSignal) {
  let session = /([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\.jsonl(?:\.zst)?$/i.exec(file)?.[1] ?? basename(file);
  let model: string | null = null, effort: string | null = null, tier: string | null = null;
  let sessionEstablished = session !== basename(file), forked = false;
  let forkAt = 0, lastTotal = "", lastResponse: string | null = null;
  const rows = new Map<string, NativeRequest>(), compactions = new Set<string>();
  const knownResponses = new Map<string, NativeRequest>();
  let limited = false;
  const keep = (row: NativeRequest) => {
    if (row.at < Math.max(since, forkAt)) return;
    row.subagent = forked;
    rows.set(row.id, row);
    if (rows.size > 50000) { rows.delete(rows.keys().next().value!); limited = true; }
  };
  const skipped = await readRequestLines(file, signal, (entry, line) => {
    const payload = object(entry.payload), at = stamp(entry.timestamp);
    if (entry.type === "session_meta") {
      if (!sessionEstablished && text(payload.id)) { session = text(payload.id)!; sessionEstablished = true; }
      if (object(payload.source).subagent || payload.subagent) forked = true;
      if (payload.forked_from_id) { forked = true; forkAt = Math.max(forkAt, at ?? 0); }
      return;
    }
    const info = object(payload.info);
    const explicitModel = text(payload.model) ?? text(payload.model_name) ?? text(object(payload.metadata).model) ?? text(info.model) ?? text(info.model_name);
    if (entry.type === "turn_context") {
      model = explicitModel ?? model;
      effort = text(payload.reasoning_effort) ?? text(payload.effort);
      tier = text(payload.service_tier) ?? tier;
      return;
    }
    if (entry.type === "event_msg" && payload.type === "thread_settings_applied") {
      const settings = object(payload.thread_settings);
      if (Object.hasOwn(settings, "service_tier") && settings.service_tier === null) tier = null;
      else tier = text(settings.service_tier) ?? tier;
      return;
    }
    if (!at) return;
    if (entry.type === "compacted") {
      const response = text(payload.compaction_response_id);
      if (response) compactions.add(response);
      const previous = response ? knownResponses.get(response) : undefined;
      if (previous) { previous.kind = "compaction"; keep(previous); }
      else keep(record("codex", session, "compaction:" + (response ?? line), at, { kind: "compaction" }));
      return;
    }
    if (entry.type === "event_msg" && ["error", "turn_aborted", "turn_failed"].includes(String(payload.type))) {
      keep(record("codex", session, "error:" + line, at, { status: "error", model, effort, tier,
        modelBasis: model ? "session" : "unknown", error: safeError(payload.error ?? payload.message ?? payload.reason) }));
      return;
    }
    if (entry.type !== "token_usage_record" && !(entry.type === "event_msg" && payload.type === "token_count")) return;
    const direct = entry.type === "token_usage_record";
    const response = direct ? text(payload.response_id) : null;
    const total = object(direct ? payload.thread_token_usage : info.total_token_usage);
    const cumulative = Object.keys(total).length ? splitUsage(total) : null;
    const totalKey = cumulative ? JSON.stringify(cumulative) : "";
    const raw = object(direct ? payload.usage : info.last_token_usage);
    let usage = Object.keys(raw).length ? splitUsage(raw) : null;
    if (!direct && totalKey && totalKey === lastTotal) { lastResponse = null; return; }
    if (!usage && cumulative && forked && !lastTotal) { lastTotal = totalKey; return; }
    if (!usage && cumulative) {
      const previous = lastTotal ? JSON.parse(lastTotal) as typeof cumulative : null;
      const reset = previous && ["input", "cached", "cacheWrite", "output"].some(key =>
        cumulative[key as keyof typeof cumulative] !== null && cumulative[key as keyof typeof cumulative]! < (previous[key as keyof typeof previous] ?? 0));
      usage = { ...cumulative };
      for (const key of ["input", "cached", "cacheWrite", "output"] as const)
        usage[key] = cumulative[key] === null ? null : Math.max(0, cumulative[key]! - (reset ? 0 : previous?.[key] ?? 0));
    }
    if (totalKey) lastTotal = totalKey;
    else if (direct && usage) {
      const previous = lastTotal ? JSON.parse(lastTotal) as typeof usage : null;
      lastTotal = JSON.stringify(Object.fromEntries(Object.entries(usage).map(([key, value]) =>
        [key, value === null ? null : value + (previous?.[key as keyof typeof usage] ?? 0)])));
    }
    if (!usage || !Object.values(usage).some(value => value !== null && value > 0)) return;
    const current = explicitModel ?? model;
    const previous = !direct && lastResponse ? knownResponses.get(lastResponse) : undefined;
    const mirrored = previous && ["input", "cached", "cacheWrite", "output"].every(key =>
      previous[key as keyof typeof usage] === usage![key as keyof typeof usage]);
    // token_count mirrors carry fewer fields. Keep the response's own model,
    // timestamp and timings rather than replacing them with the mirror.
    if (mirrored) { lastResponse = null; return; }
    const row = record("codex", session, response ??
      ["tokens", at, current, totalKey || JSON.stringify(usage)].join(":"), at, {
      ...usage, model: current, modelBasis: explicitModel ? "response" : current ? "session" : "unknown", effort, tier,
      kind: response && compactions.has(response) ? "compaction" : "request",
      ttftMs: milliseconds(payload.ttft_ms ?? object(payload.timings).ttft_ms),
      decodeMs: milliseconds(payload.streaming_ms ?? object(payload.timings).streaming_ms),
      durationMs: milliseconds(payload.duration_ms ?? object(payload.timings).duration_ms),
    });
    if (row.ttftMs !== null || row.decodeMs !== null || row.durationMs !== null) row.timing = "provider";
    if (direct && response) {
      if (compactions.has(response)) rows.delete(record("codex", session, "compaction:" + response, at).id);
      lastResponse = response; knownResponses.set(response, row);
      // Token-usage metadata and token_count can mirror the same response.
      if (knownResponses.size > 512) knownResponses.delete(knownResponses.keys().next().value!);
    }
    keep(row);
    if (!direct) lastResponse = null;
  });
  return { rows: [...rows.values()], skipped: skipped + Number(limited) };
}
