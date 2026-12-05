import { createHash } from "node:crypto";
import type { NativeRequest, RequestProvider } from "../shared/requests";

export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
export function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 1000) : null;
}
export function count(value: unknown): number | null {
  const n = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
}
export function usdTicks(value: unknown): number | null {
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const ticks = BigInt(value);
    const usd = Number(ticks / 10_000_000_000n) + Number(ticks % 10_000_000_000n) / 1e10;
    return Number.isFinite(usd) ? usd : null;
  }
  const ticks = count(value);
  return ticks !== null ? ticks / 1e10 : null;
}
export function milliseconds(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 86_400_000 ? value : null;
}
export function stamp(value: unknown, unit: "s" | "ms" = "ms"): number | null {
  const at = typeof value === "string" && !/^\d+(?:\.\d+)?$/.test(value) ? Date.parse(value) :
    typeof value === "number" || typeof value === "string" ? Number(value) * (unit === "s" ? 1000 : 1) : NaN;
  return Number.isFinite(at) && at > 0 && at < 4_102_444_800_000 ? at : null;
}
export function safeError(value: unknown): string | null {
  const raw = text(value) ?? text(object(value).message);
  return raw?.replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/([?&](?:key|token|code|access_token|api_key)=)[^\s&#]+/gi, "$1[redacted]")
    .replace(/\b(?:sk-|xai-)[a-zA-Z0-9_-]{16,}/g, "[redacted]").slice(0, 600) ?? null;
}
export function record(provider: RequestProvider, session: string, id: string, at: number,
  patch: Partial<NativeRequest> = {}): NativeRequest {
  return { id: provider + ":" + createHash("sha256").update(session + "\0" + id).digest("hex"),
    provider, session, at, model: null, modelBasis: "unknown", effort: null, tier: null, account: null, accountLabel: null,
    kind: "request", status: "recorded", input: null, cached: null, cacheWrite: null, output: null,
    ttftMs: null, decodeMs: null, durationMs: null, timing: "unknown", recordedCost: null, error: null, ...patch };
}

/** OpenAI and Grok input counters already include cache reads/writes. */
export function splitUsage(raw: Record<string, unknown>, grok = false) {
  const input = count(grok ? raw.inputTokens : raw.input_tokens ?? raw.prompt_tokens ?? raw.input);
  const cached = count(grok ? raw.cachedReadTokens : raw.cached_input_tokens ?? raw.cache_read_input_tokens ??
    raw.cached_tokens ?? object(raw.input_tokens_details).cached_tokens ?? object(raw.prompt_tokens_details).cached_tokens) ?? (input === null ? null : 0);
  const write = count(grok ? raw.cacheCreationTokens : raw.cache_write_input_tokens ?? raw.cache_creation_input_tokens) ?? (input === null ? null : 0);
  const cache = input === null || cached === null ? null : Math.min(input, cached);
  const creation = input === null || write === null ? null : Math.min(input - (cache ?? 0), write);
  return { input: input === null ? null : input - (cache ?? 0) - (creation ?? 0), cached: cache, cacheWrite: creation,
    output: count(grok ? raw.outputTokens : raw.output_tokens ?? raw.completion_tokens ?? raw.output) };
}
