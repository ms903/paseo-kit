import { stat } from "node:fs/promises";
import type { SessionSpeedSample } from "../shared/speed";
import type { TurnPerformance } from "../shared/performance";
import type { NativeRequest } from "../shared/requests";
import { findCodexRollout } from "./codex-session";
import { readCodexRequests, type CodexThinking } from "./request-codex";
import { object, stamp, text } from "./request-record";
import { point, questionTool, type TurnSample } from "./performance";

interface RolloutSpeed { turns: SessionSpeedSample[]; performances: TurnSample[]; turn?: TurnPerformance }
const cache = new Map<string, { signature: string; value: RolloutSpeed }>();
const empty = (): RolloutSpeed => ({ turns: [], performances: [] });

const toolItems = new Set(["CommandExecution", "McpToolCall", "DynamicToolCall", "CollabAgentToolCall",
  "FileChange", "WebSearch", "ImageGeneration", "FunctionCall", "CustomToolCall"]);

type Call = { question: boolean; after?: NativeRequest; at: number | null; finished: boolean; ok?: boolean };
function newGroup(id: string) {
  return { id, end: null as number | null, rows: [] as NativeRequest[],
    calls: new Map<string | symbol, Call>(), anonymous: { response: [] as symbol[], event: [] as symbol[] } };
}
type Group = ReturnType<typeof newGroup>;

function recordTool(group: Group, type: unknown, p: Record<string, unknown>, at: number | null) {
  const response = type === "response_item" && /_call(_output)?$/.test(String(p.type));
  const item = response ? p : object(p.item);
  if (!response && !(type === "event_msg" && toolItems.has(String(item.type)) &&
      (p.type === "item_started" || p.type === "item_completed"))) return;
  const finished = response ? String(p.type).endsWith("_output") : p.type === "item_completed";
  const name = text(item.name) ?? text(item.tool_name) ?? text(item.toolName) ?? text(item.tool) ??
    text(object(item.tool).name) ?? text(p.name);
  const id = text(item.call_id) ?? text(item.callId) ?? text(p.call_id) ?? text(p.callId) ?? (response ? null : text(item.id));
  const pending = response ? group.anonymous.response : group.anonymous.event;
  const key = id ?? (finished ? pending.shift() : undefined) ?? Symbol();
  if (typeof key === "symbol" && !finished) pending.push(key);
  const previous = group.calls.get(key);
  // The declaration can precede its own usage record. The output/completion
  // anchors the execution after that request, even when it omits the name.
  const call: Call = { question: !!previous?.question || questionTool(name ?? ""),
    after: group.rows.at(-1), at, finished, ok: previous?.ok };
  if (!response && finished && ["completed", "failed", "declined"].includes(String(item.status)))
    call.ok = item.status === "completed";
  group.calls.set(key, call);
}

function summarizeTools(group: Group, rows: NativeRequest[]) {
  const tools = new Set<number>(), questions = new Set<number>();
  const indices = new Map(rows.map((row, i) => [row, i]));
  let ok = 0, decided = 0;
  for (const call of group.calls.values()) {
    let gap = call.after ? (indices.get(call.after) ?? -1) + 1 : 0;
    // For declarations without an output, check whether the next model
    // request was already running when the declaration was emitted.
    const next = rows[gap];
    if (!call.finished && next && next.durationMs !== null && call.at !== null && call.at >= next.at - next.durationMs) gap++;
    (call.question ? questions : tools).add(Math.max(1, gap));
    if (!call.question && call.ok !== undefined) { decided++; if (call.ok) ok++; }
  }
  let ms: number | undefined = 0;
  for (const gap of tools) {
    const next = rows[gap];
    if (questions.has(gap) || !next || next.durationMs === null) { ms = undefined; break; }
    ms += Math.max(0, next.at - next.durationMs - rows[gap - 1].at);
  }
  return { tools: tools.size > 0, sawQuestion: questions.size > 0, ok, decided, ms };
}

/** Cache parsed measurements by file identity; stat alone validates an unchanged file. */
export async function readCodexRolloutSpeed(sessionId: string, createdAt?: string): Promise<RolloutSpeed> {
  const file = await findCodexRollout(sessionId, createdAt);
  if (!file) return empty();
  const metadata = await stat(file).catch(() => undefined);
  if (!metadata) return empty();
  const signature = `${metadata.size}:${metadata.mtimeMs}:${metadata.ino}`;
  const previous = cache.get(file);
  if (previous?.signature === signature) { cache.delete(file); cache.set(file, previous); return previous.value; }
  const groups: Group[] = [];
  const thinking = new Map<NativeRequest, CodexThinking>();
  let current: Group | undefined;
  const result = await readCodexRequests(file, 0, new AbortController().signal, (entry, line) => {
    const p = object(entry.payload), at = stamp(entry.timestamp);
    if (entry.type === "event_msg" && p.type === "task_started" || entry.type === "turn_context" && text(p.turn_id) && current?.id !== p.turn_id) {
      current = newGroup(text(p.turn_id) ?? `turn:${line}`);
      groups.push(current);
    }
    if (current) {
      recordTool(current, entry.type, p, at);
      if (entry.type === "event_msg" && p.type === "task_complete") { current.end = at; current = undefined; }
      if (entry.type === "event_msg" && ["error", "turn_aborted", "turn_failed"].includes(String(p.type))) current = undefined;
    }
  }, (row, _line, detail) => {
    thinking.set(row, detail);
    let group = current;
    if (!group) { group = newGroup(row.id); groups.push(group); }
    group.rows.push(row);
  });
  const valid = new Set(result.rows);
  const turns: SessionSpeedSample[] = [], performances: TurnSample[] = [];
  for (const group of groups) {
    const rows = group.rows.filter(row => valid.has(row) && row.kind === "request" && row.status === "success");
    if (!rows.length) continue;
    const { tools, sawQuestion, ok, decided, ms: toolMs } = summarizeTools(group, rows);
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
    } else if (tokens && !multi && !tools) {
      const ms = rows[0].decodeMs ?? details[0].streamingMs;
      const rate = ms ? tokens * 1000 / ms : 0;
      if (ms && rate >= 0.1 && rate <= 2000) values.thinking = { ...point(rate, "decode", ms), approximate: true };
    } else if (group.end && details.every(d => d.tokens === 0)) missing.thinking = "no-thinking";
    if (tokens && !values.thinking) missing.thinking = "unreported";
    if (group.end && !tools) missing.toolTime = missing.success = "no-tools";
    if (tools && multi && toolMs !== undefined) values.toolTime = point(toolMs, "provider");
    if (decided > 0) values.success = point(ok / decided, "observed", decided, decided);
    performances.push({ id: group.id, at, model: rows.at(-1)!.model, values, missing, ...(sawQuestion ? { sawQuestion } : {}) });
  }
  performances.sort((a, b) => b.at - a.at); turns.sort((a, b) => Date.parse(b.measuredAt) - Date.parse(a.measuredAt));
  const value = { turns: turns.slice(0, 24), performances, turn: performances[0] };
  cache.delete(file); cache.set(file, { signature, value });
  if (cache.size > 64) cache.delete(cache.keys().next().value!);
  return value;
}
