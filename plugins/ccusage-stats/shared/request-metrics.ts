// Adapted from WhiteBr1ck/agy-powertools, lib/dashboard.mjs (MIT), commit
// 8042a511385aaa97b8b912504720a3bd071d212d. See server/licenses/agy-powertools-MIT.txt.
import type { CacheAnomaly, NativeRequest } from "./requests";

export function cacheHit(row: Pick<NativeRequest, "input" | "cached" | "cacheWrite">): number | null {
  if (row.input === null || row.cached === null || row.cacheWrite === null) return null;
  const prompt = row.input + row.cached + row.cacheWrite;
  return prompt > 0 ? row.cached / prompt * 100 : null;
}

export function requestSpeed(row: Pick<NativeRequest, "kind" | "output" | "decodeMs" | "ttftMs" | "durationMs">) {
  const duration = row.durationMs ?? (row.ttftMs !== null && row.decodeMs !== null ? row.ttftMs + row.decodeMs : null);
  const out = row.output ?? 0;
  const buffered = duration !== null && duration > 0 && row.decodeMs !== null &&
    row.decodeMs < 1500 && row.decodeMs / duration < 0.06 && out >= 500;
  const streamed = row.kind === "request" && row.decodeMs !== null && row.decodeMs >= 500 && out >= 20 && !buffered;
  const elapsed = streamed ? row.decodeMs : duration;
  return { speed: out > 0 && elapsed !== null && elapsed > 0 ? out * 1000 / elapsed : null,
    speedBasis: elapsed === null || elapsed <= 0 || out <= 0 ? null :
      row.kind === "turn" ? "turn" as const : streamed ? "decode" as const : "whole" as const };
}

/** Compare complete chronological streams before applying a UI filter or page boundary. */
export function annotateCacheAnomalies(rows: readonly NativeRequest[]) {
  const anomalies = new Map<string, CacheAnomaly>();
  const ordered = rows.filter(row => row.status !== "error").slice().sort((a, b) => a.at - b.at ||
    (a.kind === "compaction" ? -1 : 0) - (b.kind === "compaction" ? -1 : 0) || a.id.localeCompare(b.id));
  const keyFor = (row: NativeRequest) => JSON.stringify([row.provider, row.account, row.session, row.model, row.effort, row.kind === "turn"]);
  // A zero cache read is meaningful only for a model that demonstrably supports caching.
  const cachedModels = new Set<string>();
  const previous = new Map<string, { at: number; cache: number; hit: number; total: number; anomalous: boolean }>();
  for (const row of ordered) {
    if (row.kind === "compaction") {
      for (const key of new Set([...previous.keys(), ...cachedModels])) {
        const [provider, , session] = JSON.parse(key);
        if (provider === row.provider && session === row.session) {
          previous.delete(key); cachedModels.delete(key);
        }
      }
      continue;
    }
    if (!row.model || /^unknown(?: model)?$/i.test(row.model)) continue;
    const key = keyFor(row), hit = cacheHit(row), cached = row.cached ?? 0;
    if (cached > 0) cachedModels.add(key);
    const total = (row.input ?? 0) + cached + (row.cacheWrite ?? 0);
    const prev = previous.get(key);
    let result: CacheAnomaly["kind"] | undefined;
    if (hit !== null && prev && total >= 4000 && total >= prev.total * 0.6) {
      const gap = row.at - prev.at;
      if (gap >= 0 && gap <= 180_000) {
        if (prev.cache >= 4000 && prev.hit >= 50) {
          if (cached === 0) result = "cleared";
          else if (prev.hit - hit >= 40 && hit < 20 && cached < prev.cache * 0.5) result = "dropped";
        } else if (cached === 0 && cachedModels.has(key) && (prev.anomalous || prev.total >= 16000)) result = "missed";
      }
      if (result) anomalies.set(row.id, { kind: result, gapMs: gap, previousHit: prev.hit,
        hit, previousCache: prev.cache, previousInput: prev.total });
    }
    if (total >= 2000 && hit !== null) previous.set(key, { at: row.at, cache: cached, hit, total, anomalous: !!result });
  }
  return anomalies;
}
