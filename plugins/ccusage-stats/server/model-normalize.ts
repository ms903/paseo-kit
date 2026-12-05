import type { AgyRates } from "../shared/pricing";
import type { TokenCounts } from "./price-catalog";
export function normalizeModel(model: string): string {
  let id = model.trim().toLowerCase().replace(/^(?:(?:google|anthropic|antigravity|openai|codex|xai|x-ai)\/)+/, "");
  for (;;) {
    const next = id.replace(/(?:-trial|-exp(?:-\d{4}|-\d{2}-\d{2})?|-experimental|-latest|-beta|-alpha|-preview(?:-\d{2}-\d{2})?|-tiered|-(?:minimal|low|medium|high|xhigh|max|extra|thinking)|-(?:fast|ultrafast|priority|flex)|-build|-\d{4}-\d{2}-\d{2}|-\d{8})$/, "");
    if (next === id) return id;
    id = next;
  }
}
export const modelOverride = (rates: AgyRates, model: string) => rates[model] ?? rates[normalizeModel(model)];
export function overrideCost(tokens: TokenCounts, rate: AgyRates[string], context = 0): number {
  const long = context > (rate.longContextThreshold ?? 200_000);
  return (tokens.inputTokens * ((long ? rate.longInput : undefined) ?? rate.input) +
    tokens.cacheReadTokens * ((long ? rate.longCached : undefined) ?? rate.cached) +
    tokens.cacheCreationTokens * ((long ? rate.longCacheWrite : undefined) ?? rate.cacheWrite ?? rate.input) +
    tokens.outputTokens * ((long ? rate.longOutput : undefined) ?? rate.output)) / 1_000_000;
}
