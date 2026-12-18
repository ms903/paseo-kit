import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { AgentPhase, Measures, MetricId, Point, RequestMeta, TurnPerformance } from "../shared/performance";
import { DEFAULT_CHARS_PER_TOKEN, REASONING_CHARS_PER_TOKEN } from "../shared/token-estimates";
import { durationMs, recordedTurnSpeeds } from "./speed-history";
import type { UsageObservation } from "./antigravity-attribution";

type Handle = ReturnType<PluginHandlerContext["paseo"]["agents"]["ref"]>;
export type Page = Awaited<ReturnType<Handle["timeline"]["refetch"]>>;
export type Row = Page["entries"][number];
export const dayMs = 86_400_000;
export const utcDay = (at: number) => Math.floor(at / dayMs) * dayMs;
export function point(value: number, basis: Point["basis"], weight = 1, samples = 1): Point {
  return { value, basis, weight, samples };
}
function merge(values: Measures, id: MetricId, next: Point) {
  const prev = values[id];
  if (!prev) { values[id] = next; return; }
  const weight = prev.weight + next.weight;
  values[id] = point((prev.value * prev.weight + next.value * next.weight) / weight, next.basis, weight, prev.samples + next.samples);
}

export function measuredTool(item: Pick<Row, "item">["item"]) {
  return item.type === "tool_call" && !/^(ask_question|AskUserQuestion|request_user_input)$/i.test(item.name);
}
type ToolWindow = { start?: number; end?: number; inferred?: boolean };
export function toolDuration(calls: ToolWindow[], partial = false) {
  const windows = calls.filter((c): c is ToolWindow & { start: number; end: number } =>
    c.start !== undefined && c.end !== undefined && c.end >= c.start);
  if (!windows.length) return;
  let union = 0, end = -Infinity;
  for (const c of windows.sort((a, b) => a.start - b.start)) {
    union += Math.max(0, c.end - Math.max(c.start, end));
    end = Math.max(end, c.end);
  }
  const result = point(union, "observed");
  if (partial || windows.length !== calls.length || windows.some(c => c.inferred)) result.approximate = true;
  return result;
}

function toolCalls(rows: readonly Pick<Row, "timestamp" | "item">[]) {
  const calls = new Map<string, ToolWindow & { status: string }>();
  for (const [index, { item, timestamp }] of rows.entries()) {
    if (item.type !== "tool_call" || !item.callId || !measuredTool(item)) continue;
    const time = Date.parse(timestamp);
    const call = calls.get(item.callId) ?? { status: "running" };
    if (call.status !== "running") continue;
    call.status = item.status;
    if (Number.isFinite(time)) {
      if (item.status === "running") call.start ??= time;
      else {
        call.end = time;
        const prev = rows[index - 1];
        if (call.start === undefined && prev && prev.item.type !== "tool_call" && (item.status === "completed" || item.status === "failed")) {
          const start = Date.parse(prev.timestamp);
          if (time > start && time - start <= 600_000) { call.start = start; call.inferred = true; }
        }
      }
    }
    calls.set(item.callId, call);
  }
  return [...calls.values()];
}
export function activityPhase(status: string, pending: boolean, rows: readonly Pick<Row, "timestamp" | "item">[]): AgentPhase {
  if (status !== "running") return "idle";
  if (pending) return "waiting";
  if (toolCalls(rows).some(call => call.status === "running")) return "tool";
  const last = rows.at(-1)?.item;
  return last?.type === "assistant_message" || last?.type === "reasoning" ? "generating" : "working";
}

// Retain numbers only. Handle both provider snapshots and individual streamed chunks.
// Delimit reasoning spans at tools, visible output and stalls so waits never enter thinking speed.
function textTiming(rows: readonly Pick<Row, "timestamp" | "item">[]) {
  let first: number | undefined, last: number | undefined, previous = "", key = "", at = 0;
  let reasonChars = 0, reasonMs = 0, streamChars = 0, streamMs = 0;
  for (const row of rows) {
    const item = row.item;
    if (item.type !== "assistant_message" && item.type !== "reasoning") { key = ""; continue; }
    const time = Date.parse(row.timestamp);
    if (!Number.isFinite(time) || !item.text) continue;
    const id = item.type === "reasoning" ? "reasoning" : "answer:" + (item.messageId ?? "");
    first ??= time;
    last = time;
    if (key === id) {
      const delta = item.text.startsWith(previous) ? item.text.length - previous.length : item.text.length;
      if (delta === 0) continue;
      const elapsed = time - at;
      if (elapsed > 0 && elapsed <= 15_000) {
        if (elapsed <= 2000) { streamChars += delta; streamMs += elapsed; }
        if (id === "reasoning") { reasonChars += delta; reasonMs += elapsed; }
      }
    }
    key = id; previous = item.text; at = time;
  }
  const rate = (chars: number, ms: number, ratio: number) => ms >= 100 && chars > 0
    ? point(chars * 1000 / (ratio * ms), "estimated", ms) : undefined;
  return { first, last, thinking: rate(reasonChars, reasonMs, REASONING_CHARS_PER_TOKEN),
    output: rate(streamChars, streamMs, DEFAULT_CHARS_PER_TOKEN) };
}

export function thinkingSpeed(rows: readonly Pick<Row, "timestamp" | "item">[]) { return textTiming(rows).thinking ?? null; }

export function diagnoseTurn(rows: readonly Pick<Row, "timestamp" | "item">[], footer: Row | undefined, info: {
  id: string; at: number; model?: string | null; start?: number; complete: boolean;
}): TurnPerformance {
  const values: Measures = {};
  const metrics = new Map(footer?.turnMetrics?.map(m => [m.label, m.value]));
  const first = durationMs(metrics.get("TTFT"));
  const avg = durationMs(metrics.get("Average TTFT"));
  if (first !== undefined) values.first = point(first, "provider");
  if (avg !== undefined) values.stepFirst = point(avg, "provider", Number(metrics.get("Steps")) || 1);
  const time = textTiming(rows);
  const firstRow = rows.find(r => (r.item.type === "assistant_message" || r.item.type === "reasoning") && r.item.text);
  const merged = firstRow && "seqStart" in firstRow && "seqEnd" in firstRow && firstRow.seqStart !== firstRow.seqEnd;
  if (!values.first && !merged && info.complete && info.start !== undefined && time.first !== undefined && time.first >= info.start) {
    values.first = point(time.first - info.start, "observed");
  }
  const rate = footer && recordedTurnSpeeds(footer, "").sort((a, b) =>
    Number(a.basis === "whole-turn") - Number(b.basis === "whole-turn"))[0];
  if (rate) values.output = { ...point(rate.tokensPerSecond, rate.basis), approximate: rate.approximate };
  else if (time.output) values.output = time.output;
  if (time.thinking) values.thinking = time.thinking;
  const thinking = /^(\d+(?:\.\d+)?) tok\/s$/.exec(metrics.get("Thinking speed") ?? "");
  if (thinking) values.thinking = point(Number(thinking[1]), "provider");
  const missing: NonNullable<TurnPerformance["missing"]> = {};
  const toolTime = durationMs(metrics.get("Tool time"));
  if (toolTime !== undefined) values.toolTime = point(toolTime, "provider");
  const calls = toolCalls(rows);
  const duration = toolDuration(calls, !info.complete || rows.some(({ item }) =>
    item.type === "tool_call" && !item.callId && measuredTool(item)));
  if (duration && !values.toolTime) values.toolTime = duration;
  if (info.complete) {
    const decided = calls.filter(c => c.status === "completed" || c.status === "failed");
    if (decided.length) values.success = point(decided.filter(c => c.status === "completed").length / decided.length, "observed", decided.length, decided.length);
    if (!calls.length && !values.toolTime?.value) {
      delete values.toolTime;
      missing.toolTime = missing.success = "no-tools";
    }
    if (!values.thinking && !rows.some(r => r.item.type === "reasoning")) missing.thinking = "no-thinking";
  }
  const pct = /^(\d+(?:\.\d+)?)%$/.exec(metrics.get("Cache") ?? "");
  if (pct && Number(pct[1]) <= 100) values.cache = point(Number(pct[1]) / 100, "reportedCache");
  return { id: info.id, at: info.at, model: metrics.get("Model") || info.model || null, values,
    ...(Object.keys(missing).length ? { missing } : {}) };
}

export const agyWindow = 600_000;
export type AgyTurn = Pick<TurnPerformance, "at" | "model"> & { allowNewer?: boolean };

// The request view follows the session. A turn follows its own model, even if only
// historical samples are available. Only a history read may switch to a newer AGY turn.
export function agyRequestPerformance(observations: readonly UsageObservation[], session: string, now: number, turn?: AgyTurn) {
  let latest: UsageObservation | undefined, nearest: UsageObservation | undefined;
  let distance = agyWindow;
  for (const o of observations) {
    if (o.conversation !== session || o.last > now) continue;
    if (!latest || o.last > latest.last) latest = o;
    if (!turn || turn.model && (o.sourceModel ?? o.model) !== turn.model) continue;
    const delta = Math.abs(o.last - turn.at);
    if (delta < distance || delta === distance && (!nearest || o.last > nearest.last)) {
      nearest = o;
      distance = delta;
    }
  }
  const useLatest = !turn || (turn.allowNewer && latest && latest.last > turn.at + agyWindow);
  const bucket = useLatest ? latest : nearest;
  const model = bucket ? bucket.sourceModel ?? bucket.model : turn?.model;
  // With no matching bucket, keep the turn's timestamp and return only its baseline.
  const at = bucket?.last ?? turn?.at;
  if (at === undefined || model == null) return null;
  const values: Measures = {}, baseline: Measures = {};
  const end = utcDay(now), start = end - 14 * dayMs;
  let requests = 0, mode: string | null = null, modeAt = 0;
  for (const o of observations) {
    if ((o.sourceModel ?? o.model) !== model) continue;
    const current = o.conversation === session && o.hour === bucket?.hour;
    if (!current && (!model || o.hour < start || o.hour >= end)) continue;
    if (o.last > now) continue;
    const into = current ? values : baseline;
    if (current) requests += o.requests;
    if (current && o.tier && o.tierAt && o.tierAt >= modeAt) {
      mode = /^(fast|priority)$/i.test(o.tier) ? "Fast" : o.tier; modeAt = o.tierAt;
    }
    if (o.thinkingMs && o.thinkingTokens && o.thinkingSamples) merge(into, "thinking",
      point(o.thinkingTokens * 1000 / o.thinkingMs, "requests", o.thinkingMs, o.thinkingSamples));
    if (o.firstSamples > 0) merge(into, "first", point(o.firstSeconds * 1000 / o.firstSamples, "requests", o.firstSamples, o.firstSamples));
    if (o.decodeSeconds > 0 && o.decodedTokens > 0) merge(into, "output", point(o.decodedTokens / o.decodeSeconds, "decode", o.decodeSeconds, o.decodeSamples ?? 1));
    if (o.input + o.cached > 0) merge(into, "cache", point(o.cached / (o.input + o.cached), "countedCache", o.input + o.cached, o.requests || 1));
  }
  return { model: model || bucket?.model || "", at, mode, requests, values, baseline };
}

export function latestRequestMeta(observations: readonly UsageObservation[], now: number) {
  const latest = new Map<string, RequestMeta>();
  for (const o of observations) {
    const prior = latest.get(o.conversation);
    if (o.last > now || prior && prior.at >= o.last) continue;
    const tier = o.tier?.trim();
    latest.set(o.conversation, { model: o.sourceModel || o.model, at: o.last,
      mode: tier ? /^(priority|fast)$/i.test(tier) ? "Fast" : tier : null,
      thinking: o.thinkingMs && o.thinkingTokens && o.thinkingSamples ?
        point(o.thinkingTokens * 1000 / o.thinkingMs, "requests", o.thinkingMs, o.thinkingSamples) : null });
  }
  return latest;
}
