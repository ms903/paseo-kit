import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { AgentPhase, Measures } from "../shared/performance";
import { DEFAULT_CHARS_PER_TOKEN, REASONING_CHARS_PER_TOKEN } from "../shared/token-estimates";
import { measuredTool, point, type Row } from "./performance";

type Handle = ReturnType<PluginHandlerContext["paseo"]["agents"]["ref"]>;
type Event = Parameters<Parameters<Handle["timeline"]["subscribe"]>[0]>[0];
export type TurnObservation = ReturnType<typeof observeTurn>;

// A refetched timeline can fold several chunks or the lifetime of a tool into one row.
// Observe the original sequence on the daemon; keep counts, short text tails and boundaries only.
export function observeTurn(handle: Handle, id: string, arrival: number) {
  let start = arrival, first: { at: number; seq?: number } | undefined, phase: AgentPhase = "working";
  let epoch: string | undefined, gap = false, lastKey = "", lastSize = 0, lastTail = "", lastAt = 0;
  let chars = 0, ms = 0, thinkingChars = 0, thinkingMs = 0;
  const calls = new Map<string, { start?: number; end?: number }>();
  let toolOverflow = false;
  let opened = 0;
  const sub = handle.timeline.subscribe((message: Event) => {
    const ev = message.event;
    if (ev.type === "replacement" || ev.type === "subscription_restored" || ev.type === "error") { gap = true; return; }
    if (gap || ev.type !== "timeline" || ev.turnId && ev.turnId !== id || !("timestamp" in message)) return;
    const at = Date.parse(message.timestamp);
    if (!Number.isFinite(at)) return;
    if (epoch && message.epoch && epoch !== message.epoch) { gap = true; return; }
    epoch ??= message.epoch;
    const item = ev.item;
    if (item.type === "reasoning" || item.type === "assistant_message") {
      if (!item.text) return;
      first ??= { at, seq: message.seq };
      phase = "generating";
      const key = item.type === "reasoning" ? "reasoning" : "answer:" + (item.messageId ?? "");
      if (key === lastKey) {
        const snapshot = item.text.length >= lastSize && item.text.slice(lastSize - lastTail.length, lastSize) === lastTail;
        const growth = snapshot ? item.text.length - lastSize : item.text.length;
        if (growth === 0) return;
        const elapsed = at - lastAt;
        if (elapsed > 0 && elapsed <= 2000) {
          chars += growth; ms += elapsed;
          if (key === "reasoning") { thinkingChars += growth; thinkingMs += elapsed; }
        }
      }
      lastKey = key; lastAt = at; lastSize = item.text.length; lastTail = item.text.slice(-48);
    } else if (item.type === "tool_call" && item.callId && measuredTool(item)) {
      lastKey = ""; phase = "working";
      if (!calls.has(item.callId) && calls.size >= 4096) { toolOverflow = true; return; }
      const call = calls.get(item.callId) ?? {};
      if (item.status === "running" && call.start === undefined && call.end === undefined) { call.start = at; opened++; }
      if (item.status !== "running" && call.end === undefined) {
        if (call.start !== undefined) opened--; call.end = at;
      }
      calls.set(item.callId, call);
    }
  });
  void sub.ready.catch(() => { gap = true; });
  void handle.refresh().then(s => {
    const turn = s?.agent?.activeTurn;
    const at = turn?.startedAt && Date.parse(turn.startedAt);
    if (turn?.turnId === id && typeof at === "number" && Number.isFinite(at)) start = at;
  }).catch(() => {});

  let confirmed: number | undefined;
  function firstLatency(rows: Row[], complete: boolean) {
    if (gap || !first) return;
    const firstRow = rows.find(r => (r.item.type === "assistant_message" || r.item.type === "reasoning") && r.item.text);
    if (complete && firstRow) {
      confirmed = first.at >= start && first.seq !== undefined && first.seq === firstRow.seqStart ? first.at - start : undefined;
    }
    return confirmed;
  }
  function thinking() {
    return !gap && thinkingMs >= 100 ? point(thinkingChars * 1000 / (thinkingMs * REASONING_CHARS_PER_TOKEN), "estimated", thinkingMs) : null;
  }
  return { id, firstLatency, firstSeen: () => !gap && !!first, get start() { return start; }, phase: () => gap ? undefined : opened ? "tool" as const : phase, thinking,
    measures(rows: Row[], complete: boolean): Measures {
      if (gap) return {};
      const result: Measures = {};
      const firstMs = firstLatency(rows, complete);
      if (firstMs !== undefined) result.first = point(firstMs, "observed");
      if (ms >= 100 && chars > 0) result.output = point(chars * 1000 / (ms * DEFAULT_CHARS_PER_TOKEN), "estimated", ms);
      const rate = thinking();
      if (rate) result.thinking = rate;
      const expected = new Set(rows.flatMap(({ item }) => item.type === "tool_call" && measuredTool(item) ? [item.callId] : []));
      if (complete && !toolOverflow && calls.size && [...expected].every(key => calls.has(key))) {
        const windows = [...calls.values()];
        if (windows.every(c => c.start !== undefined && c.end !== undefined && c.end >= c.start)) {
          let union = 0, end = 0;
          for (const c of windows.sort((a, b) => a.start! - b.start!)) {
            union += Math.max(0, c.end! - Math.max(end, c.start!)); end = Math.max(end, c.end!);
          }
          result.toolTime = point(union, "observed");
        }
      }
      return result;
    },
    stop() { void sub.release().catch(() => {}); },
  };
}
