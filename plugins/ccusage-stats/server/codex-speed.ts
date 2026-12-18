import { stat } from "node:fs/promises";
import type { SessionSpeedSample } from "../shared/speed";
import type { TurnPerformance } from "../shared/performance";
import type { NativeRequest } from "../shared/requests";
import { findCodexRollout } from "./codex-session";
import { readCodexRequests, type CodexThinking } from "./request-codex";
import { object, stamp, text } from "./request-record";
import { point } from "./performance";

interface RolloutSpeed { turns: SessionSpeedSample[]; performances: TurnPerformance[]; turn?: TurnPerformance }
const cache = new Map<string, { signature: string; value: RolloutSpeed }>();
const empty = (): RolloutSpeed => ({ turns: [], performances: [] });

/** Cache parsed measurements by file identity; stat alone validates an unchanged file. */
export async function readCodexRolloutSpeed(sessionId: string, createdAt?: string): Promise<RolloutSpeed> {
  const file = await findCodexRollout(sessionId, createdAt);
  if (!file) return empty();
  const metadata = await stat(file).catch(() => undefined);
  if (!metadata) return empty();
  const signature = `${metadata.size}:${metadata.mtimeMs}:${metadata.ino}`;
  const previous = cache.get(file);
  if (previous?.signature === signature) { cache.delete(file); cache.set(file, previous); return previous.value; }
  const groups: { id: string; end: number | null; rows: NativeRequest[]; ok: number; decided: number; tools: boolean }[] = [];
  const thinking = new Map<NativeRequest, CodexThinking>();
  let current: typeof groups[number] | undefined;
  const result = await readCodexRequests(file, 0, new AbortController().signal, (entry, line) => {
    const p = object(entry.payload), at = stamp(entry.timestamp);
    if (entry.type === "event_msg" && p.type === "task_started" || entry.type === "turn_context" && text(p.turn_id) && current?.id !== p.turn_id) {
      current = { id: text(p.turn_id) ?? `turn:${line}`, end: null, rows: [], ok: 0, decided: 0, tools: false }; groups.push(current);
    }
    if (current) {
      const item = object(p.item);
      const tool = ["CommandExecution", "McpToolCall", "DynamicToolCall", "CollabAgentToolCall", "FileChange", "WebSearch", "ImageGeneration"].includes(String(item.type));
      if (entry.type === "response_item" && /_call(_output)?$/.test(String(p.type)) ||
          entry.type === "event_msg" && tool && (p.type === "item_started" || p.type === "item_completed")) current.tools = true;
      if (entry.type === "event_msg" && p.type === "item_completed" && tool &&
          ["completed", "failed", "declined"].includes(String(item.status))) {
        current.decided++;
        if (item.status === "completed") current.ok++;
      }
      if (entry.type === "event_msg" && p.type === "task_complete") { current.end = at; current = undefined; }
      if (entry.type === "event_msg" && ["error", "turn_aborted", "turn_failed"].includes(String(p.type))) current = undefined;
    }
  }, (row, _line, detail) => {
    thinking.set(row, detail);
    let group = current;
    if (!group) { group = { id: row.id, end: null, rows: [], ok: 0, decided: 0, tools: false }; groups.push(group); }
    group.rows.push(row);
  });
  const valid = new Set(result.rows);
  const turns: SessionSpeedSample[] = [], performances: TurnPerformance[] = [];
  for (const group of groups) {
    const rows = group.rows.filter(row => valid.has(row) && row.kind === "request" && row.status === "success");
    if (!rows.length) continue;
    const multi = rows.length > 1;
    const output = rows.reduce((n, row) => n + (row.output ?? 0), 0);
    const durations = rows.map(row => multi ? row.durationMs : row.decodeMs ?? row.durationMs);
    const duration = durations.every(ms => ms !== null && ms > 0) ? durations.reduce<number>((n, ms) => n + ms!, 0) : 0;
    const speed = duration > 0 ? output * 1000 / duration : 0;
    const at = group.end ?? rows.at(-1)!.at, first = rows[0].ttftMs;
    const basis = multi || rows[0].decodeMs === null ? "model-time" : "decode";
    const values: TurnPerformance["values"] = {};
    if (speed > 0 && speed <= 2000) {
      turns.push({ turnId: group.id, measuredAt: new Date(at).toISOString(), tokensPerSecond: speed,
        basis, source: "provider", approximate: false, outputTokens: output, durationMs: duration,
        ...(first !== null ? { ttftMs: first } : {}) });
      values.output = point(speed, basis, duration);
    }
    if (first !== null) values.first = point(first, "provider");
    const firsts = rows.flatMap(row => row.ttftMs === null ? [] : [row.ttftMs]);
    if (firsts.length) values.stepFirst = point(firsts.reduce((n, v) => n + v, 0) / firsts.length, "provider", firsts.length);
    const prompt = rows.reduce((n, row) => n + (row.input ?? 0) + (row.cached ?? 0) + (row.cacheWrite ?? 0), 0);
    if (prompt) values.cache = point(rows.reduce((n, row) => n + (row.cached ?? 0), 0) / prompt, "countedCache", prompt);
    const missing: NonNullable<TurnPerformance["missing"]> = {};
    const details = rows.map(row => thinking.get(row)!);
    const tokens = details.reduce((sum, d) => sum + (d.tokens ?? 0), 0);
    if (tokens && details.every(d => d.tokens !== null && (!d.tokens || d.ms > 0))) {
      const ms = details.reduce((sum, d) => sum + (d.tokens ? d.ms : 0), 0);
      const rate = tokens * 1000 / ms;
      if (rate >= 0.1 && rate <= 2000) values.thinking = point(rate, "provider", ms);
    } else if (tokens && !multi && !group.tools) {
      const ms = rows[0].decodeMs ?? details[0].streamingMs;
      const rate = ms ? tokens * 1000 / ms : 0;
      if (ms && rate >= 0.1 && rate <= 2000) values.thinking = { ...point(rate, "decode", ms), approximate: true };
    } else if (group.end && details.every(d => d.tokens === 0)) missing.thinking = "no-thinking";
    if (tokens && !values.thinking) missing.thinking = "unreported";
    if (group.end && !group.tools && !group.decided) missing.toolTime = missing.success = "no-tools";
    if (group.tools && multi && rows.every(row => row.durationMs !== null)) {
      const toolMs = rows.slice(1).reduce((n, row, i) => n + Math.max(0, row.at - row.durationMs! - rows[i].at), 0);
      values.toolTime = point(toolMs, "provider");
    }
    if (group.decided > 0) values.success = point(group.ok / group.decided, "observed", group.decided, group.decided);
    performances.push({ id: group.id, at, model: rows.at(-1)!.model, values, missing });
  }
  performances.sort((a, b) => b.at - a.at); turns.sort((a, b) => Date.parse(b.measuredAt) - Date.parse(a.measuredAt));
  const value = { turns: turns.slice(0, 24), performances, turn: performances[0] };
  cache.delete(file); cache.set(file, { signature, value });
  if (cache.size > 64) cache.delete(cache.keys().next().value!);
  return value;
}
