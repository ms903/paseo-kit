import { basename } from "node:path";
import type { NativeRequest } from "../shared/requests";
import { readRequestLines } from "./request-jsonl";
import { count, milliseconds, object, record, safeError, splitUsage, stamp, text } from "./request-record";

export type CodexThinking = { tokens: number | null; ms: number; streamingMs: number | null };

export async function readCodexRequests(file: string, since: number, signal: AbortSignal,
  visit?: (entry: Record<string, unknown>, line: number) => void,
  onRow?: (row: NativeRequest, line: number, thinking: CodexThinking) => void) {
  let session = /([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\.jsonl(?:\.zst)?$/i.exec(file)?.[1] ?? basename(file);
  let model: string | null = null, effort: string | null = null, tier: string | null = null;
  let sessionEstablished = session !== basename(file), isFork = false, isSubagent = false;
  let forkAt = 0, lastTotal = "";
  type Scope = { turnId: string | null; residual: boolean };
  let lastResponse: Scope & { id: string } | null = null;
  let lastCountScope: Scope | null = null;
  let lastTotalReasoning = 0;
  const rows = new Map<string, NativeRequest>(), compactions = new Set<string>();
  const knownResponses = new Map<string, { row: NativeRequest; turnId: string | null; residual: boolean }>();
  let stepStartMs: number | null = null, firstModelStartMs: number | null = null, lastModelEventMs: number | null = null;
  let reasoningMs = 0, reasoningEnd = 0;
  let hasStreamedReasoning = false, sawToolOutput = false;
  let turnRows: NativeRequest[] = [];
  let turnAborted = false, turnHadTool = false, turnOpen = false;
  let activeTurnId: string | null = null;
  const abortedTurns = new Set<string>();
  const details = new Map<NativeRequest, { explicit: boolean; silent: boolean }>();
  const resetStep = () => { reasoningMs = reasoningEnd = 0; stepStartMs = firstModelStartMs = lastModelEventMs = null; hasStreamedReasoning = sawToolOutput = false; };
  const start = (at: number | null) => { if (at !== null && firstModelStartMs === null && lastModelEventMs === null) stepStartMs = Math.max(stepStartMs ?? 0, at); };
  const beginTurn = (at: number | null, id: string | null = null) => {
    lastResponse = null; lastCountScope = null;
    activeTurnId = id; turnOpen = true; turnAborted = false; turnHadTool = false; turnRows = []; resetStep(); start(at);
  };
  const startFromMessage = (at: number | null, id: string | null) => {
    if (!turnOpen || turnAborted || id !== null && id !== activeTurnId) beginTurn(at, id);
    else if (!turnRows.length) start(at);
  };
  const guard = (row: NativeRequest) => {
    const ms = row.decodeMs ?? row.durationMs;
    const speed = ms && row.output ? row.output * 1000 / ms : null;
    if (speed !== null && (speed > 2000 || speed < 0.1 && (row.durationMs ?? Infinity) < 50)) {
      row.ttftMs = row.decodeMs = row.durationMs = null; row.timing = "unknown";
    }
  };
  let limited = false;
  const keep = (row: NativeRequest) => {
    if (row.at < Math.max(since, forkAt)) return;
    row.subagent = isSubagent;
    rows.set(row.id, row);
    if (rows.size > 50000) { rows.delete(rows.keys().next().value!); limited = true; }
  };
  const skipped = await readRequestLines(file, signal, (entry, line) => {
    visit?.(entry, line);
    const payload = object(entry.payload), at = stamp(entry.timestamp);
    if (entry.type === "session_meta") {
      if (!sessionEstablished && text(payload.id)) { session = text(payload.id)!; sessionEstablished = true; }
      isFork = Boolean(payload.forked_from_id);
      isSubagent = isFork || Boolean(object(payload.source).subagent || object(payload.source).thread_spawn || payload.subagent || text(payload.parent_thread_id) || payload.thread_source === "subagent");
      if (isFork) forkAt = Math.max(forkAt, at ?? 0);
      return;
    }
    const info = object(payload.info);
    const explicitModel = text(payload.model) ?? text(payload.model_name) ?? text(object(payload.metadata).model) ?? text(info.model) ?? text(info.model_name);
    const turnId = text(payload.turn_id) ?? text(entry.turn_id) ?? text(object(payload.item).turn_id);
    const lateAborted = turnId !== null && abortedTurns.has(turnId);
    if (lateAborted && (entry.type === "turn_context" || entry.type === "response_item" ||
        entry.type === "event_msg" && ["task_started", "item_completed", "task_complete"].includes(String(payload.type)))) return;
    if (entry.type === "turn_context") {
      startFromMessage(at, turnId);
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
    if (entry.type === "event_msg" && payload.type === "task_started") beginTurn(at, turnId);
    if (entry.type === "response_item") {
      const type = String(payload.type);
      if (payload.role === "user") startFromMessage(at, turnId);
      if (turnAborted) return;
      if (type === "function_call" || type === "custom_tool_call" || type.endsWith("_output")) turnHadTool = true;
      if (type.endsWith("_output")) { sawToolOutput = true; start(at); }
      else if (type === "reasoning" || type === "message" && payload.role === "assistant" || type === "function_call" || type === "custom_tool_call") { lastModelEventMs = Math.max(lastModelEventMs ?? 0, at); if (sawToolOutput) lastResponse = null; sawToolOutput = false; }
    }
    if (entry.type === "event_msg" && payload.type === "item_completed") {
      const item = object(payload.item);
      if (["CommandExecution", "McpToolCall", "DynamicToolCall", "CollabAgentToolCall", "FileChange"].includes(String(item.type))) turnHadTool = true;
      if (item.type === "UserMessage") startFromMessage(at, turnId);
      const began = payload.started_at_ms ?? item.started_at_ms, ended = payload.completed_at_ms ?? item.completed_at_ms;
      if (["Reasoning", "AgentMessage"].includes(String(item.type)) && typeof began === "number" && began > 0 &&
          (ended === null || typeof ended === "number" && ended >= began && ended > 0) &&
          stepStartMs !== null && began >= stepStartMs - 50 && began <= at + 5000) {
        const s = Math.max(stepStartMs, began);
        firstModelStartMs = firstModelStartMs === null ? s : Math.min(firstModelStartMs, s);
        if (item.type === "Reasoning" && typeof ended === "number") {
          if (ended - s >= 250) hasStreamedReasoning = true;
          if (ended <= at + 5000 && ended > s) {
            reasoningMs += Math.max(0, ended - Math.max(s, reasoningEnd));
            reasoningEnd = Math.max(reasoningEnd, ended);
          }
        }
        lastModelEventMs = Math.max(lastModelEventMs ?? 0, typeof ended === "number" ? ended : at);
        if (sawToolOutput) lastResponse = null;
        sawToolOutput = false;
      }
    }
    if (entry.type === "event_msg" && payload.type === "task_complete") {
      const calls = (turnAborted ? [] : turnRows).filter(row => row.kind !== "compaction" && row.status !== "error");
      for (const row of calls) row.status = "success";
      const dur = milliseconds(payload.duration_ms), first = milliseconds(payload.time_to_first_token_ms);
      const row = calls[0];
      if (row && calls.length === 1 && !turnHadTool && !details.get(row)?.explicit) {
        if (dur !== null) row.durationMs = dur;
        if (first !== null) row.ttftMs = first;
        row.decodeMs = !details.get(row)?.silent && row.durationMs !== null && row.ttftMs !== null && row.durationMs > row.ttftMs ? row.durationMs - row.ttftMs : null;
        if (dur !== null || first !== null) row.timing = "provider";
        guard(row);
      } else if (row && row.ttftMs === null && first !== null && (row.durationMs === null || first <= row.durationMs)) {
        row.ttftMs = first;
        if (!details.get(row)?.silent && row.durationMs !== null && row.durationMs > first) row.decodeMs = row.durationMs - first;
        guard(row);
      }
      lastResponse = null; lastCountScope = null; turnRows = []; turnOpen = false; activeTurnId = null; resetStep();
    }
    if (entry.type === "compacted") {
      const response = text(payload.compaction_response_id);
      if (response) compactions.add(response);
      const previous = response ? knownResponses.get(response)?.row : undefined;
      if (previous) { previous.kind = "compaction"; keep(previous); }
      else keep(record("codex", session, "compaction:" + (response ?? line), at, { kind: "compaction" }));
      return;
    }
    if (entry.type === "event_msg" && ["error", "turn_aborted", "turn_failed"].includes(String(payload.type))) {
      const failedId = turnId ?? activeTurnId;
      if (failedId !== null) {
        abortedTurns.add(failedId);
        if (abortedTurns.size > 512) abortedTurns.delete(abortedTurns.values().next().value!);
      }
      if (!lateAborted && (!turnOpen || activeTurnId === null || failedId === activeTurnId)) {
        activeTurnId = failedId; turnAborted = true; turnOpen = false; turnRows = []; resetStep();
        lastResponse = null; lastCountScope = null;
      }
      keep(record("codex", session, "error:" + line, at, { status: "error", model, effort, tier,
        modelBasis: model ? "session" : "unknown", error: safeError(payload.error ?? payload.message ?? payload.reason) }));
      return;
    }
    if (entry.type !== "token_usage_record" && !(entry.type === "event_msg" && payload.type === "token_count")) return;
    const direct = entry.type === "token_usage_record";
    const precedingResponse = !direct ? lastResponse : null;
    if (!direct) lastResponse = null;
    const responseId = text(payload.response_id);
    const response = direct ? responseId : null;
    const usageTurn = turnId ?? activeTurnId;
    const residual = turnAborted || lateAborted;
    const sameScope = (s: Scope) => s.residual === residual && (usageTurn === null || s.turnId === null || s.turnId === usageTurn);
    const byId = !direct && responseId ? knownResponses.get(responseId) : undefined;
    const previous = (byId && sameScope(byId) ? byId.row : undefined) ??
      (!direct && precedingResponse && sameScope(precedingResponse) &&
        (responseId === null || responseId === precedingResponse.id) ? knownResponses.get(precedingResponse.id)?.row : undefined);
    const total = object(direct ? payload.thread_token_usage : info.total_token_usage);
    const cumulative = Object.keys(total).length ? splitUsage(total) : null;
    const totalKey = cumulative ? JSON.stringify(cumulative) : "";
    const raw = object(direct ? payload.usage : info.last_token_usage);
    let usage = Object.keys(raw).length ? splitUsage(raw) : null;
    const totalCount = count(total.reasoning_output_tokens ?? object(total.output_tokens_details).reasoning_tokens);
    const rawCount = count(raw.reasoning_output_tokens ?? object(raw.output_tokens_details).reasoning_tokens);
    const totalReasoning = totalCount ?? 0;
    const reported = (usage ? rawCount : totalCount) !== null;
    let reasoning = rawCount ?? 0;
    const repeatedTotal = !direct && Boolean(totalKey) && totalKey === lastTotal &&
      (!usage || Boolean(previous) || Boolean(lastCountScope && sameScope(lastCountScope)));
    if (repeatedTotal) { lastCountScope = { turnId: usageTurn, residual }; return; }
    if (!usage && cumulative && isFork && !lastTotal) {
      lastTotal = totalKey; lastTotalReasoning = totalReasoning; lastCountScope = { turnId: usageTurn, residual }; return;
    }
    if (!usage && cumulative) {
      const previous = lastTotal ? JSON.parse(lastTotal) as typeof cumulative : null;
      const reset = previous && ["input", "cached", "cacheWrite", "output"].some(key =>
        cumulative[key as keyof typeof cumulative] !== null && cumulative[key as keyof typeof cumulative]! < (previous[key as keyof typeof previous] ?? 0));
      reasoning = Math.max(0, totalReasoning - (reset ? 0 : lastTotalReasoning));
      usage = { ...cumulative };
      for (const key of ["input", "cached", "cacheWrite", "output"] as const)
        usage[key] = cumulative[key] === null ? null : Math.max(0, cumulative[key]! - (reset ? 0 : previous?.[key] ?? 0));
    }
    if (totalKey) { lastTotal = totalKey; lastTotalReasoning = totalReasoning; lastCountScope = { turnId: usageTurn, residual }; }
    else if (direct && usage) {
      lastCountScope = { turnId: usageTurn, residual };
      lastTotalReasoning += reasoning;
      const previous = lastTotal ? JSON.parse(lastTotal) as typeof usage : null;
      lastTotal = JSON.stringify(Object.fromEntries(Object.entries(usage).map(([key, value]) =>
        [key, value === null ? null : value + (previous?.[key as keyof typeof usage] ?? 0)])));
    }
    if (!usage || !Object.values(usage).some(value => value !== null && value > 0)) return;
    const current = explicitModel ?? model;
    const mirrored = previous && ["input", "cached", "cacheWrite", "output"].every(key =>
      previous[key as keyof typeof usage] === usage![key as keyof typeof usage]);
    // token_count mirrors carry fewer fields. Keep the response's own model,
    // timestamp and timings rather than replacing them with the mirror.
    if (mirrored) return;
    const row = record("codex", session, response ??
      ["tokens", at, current, totalKey || JSON.stringify(usage)].join(":"), at, {
      ...usage, model: current, modelBasis: explicitModel ? "response" : current ? "session" : "unknown", effort, tier,
      kind: response && compactions.has(response) ? "compaction" : "request",
      ttftMs: milliseconds(payload.ttft_ms ?? object(payload.timings).ttft_ms),
      decodeMs: milliseconds(payload.streaming_ms ?? object(payload.timings).streaming_ms),
      durationMs: milliseconds(payload.duration_ms ?? object(payload.timings).duration_ms),
    });
    if (row.ttftMs !== null || row.decodeMs !== null || row.durationMs !== null) row.timing = "provider";
    const explicit = row.timing === "provider" || Object.keys(object(payload.timings)).length > 0;
    const silent = reasoning > 0 && (residual || !hasStreamedReasoning) && (usage.output ?? 0) > 0 && reasoning / usage.output! >= 0.15;
    if (!residual && !explicit && stepStartMs !== null) {
      const end = !direct && sawToolOutput && lastModelEventMs !== null ? lastModelEventMs : at;
      if (end > stepStartMs && end - stepStartMs <= 3_600_000) {
        row.durationMs = milliseconds(end - stepStartMs);
        row.ttftMs = firstModelStartMs !== null && firstModelStartMs <= end ? milliseconds(firstModelStartMs - stepStartMs) : null;
        row.decodeMs = !silent && firstModelStartMs !== null && end > firstModelStartMs ? milliseconds(end - firstModelStartMs) : null;
        row.timing = firstModelStartMs !== null ? "provider" : "turn";
      }
    }
    // Apply the same physical bounds to provider metadata and inferred intervals.
    if (row.durationMs === null && row.ttftMs !== null && row.decodeMs !== null) row.durationMs = milliseconds(row.ttftMs + row.decodeMs);
    // Preserve explicit streaming time for single-step thinking diagnostics only.
    const thinking = { tokens: reported ? reasoning : null, ms: reasoningMs, streamingMs: explicit ? row.decodeMs : null };
    if (silent) row.decodeMs = null;
    guard(row);
    if (!residual) {
      if (direct && response && row.kind !== "compaction") row.status = "success";
      details.set(row, { explicit, silent });
      turnRows.push(row);
      resetStep();
    }
    if (direct && response) {
      if (compactions.has(response)) rows.delete(record("codex", session, "compaction:" + response, at).id);
      lastResponse = { id: response, turnId: usageTurn, residual }; knownResponses.set(response, { row, turnId: usageTurn, residual });
      // Token-usage metadata and token_count can mirror the same response.
      if (knownResponses.size > 512) knownResponses.delete(knownResponses.keys().next().value!);
    }
    keep(row); onRow?.(row, line, thinking);
  });
  return { rows: [...rows.values()], skipped: skipped + Number(limited) };
}
