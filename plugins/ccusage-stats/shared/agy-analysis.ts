import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const agyFilters = z.object({
  range: z.enum(["24h", "7d", "30d"]),
  scope: z.enum(["all", "main", "subagent"]),
  account: z.string().max(120).optional(),
  model: z.string().max(160).optional(),
});
export type AgyFilters = z.infer<typeof agyFilters>;
const metrics = z.object({
  input: z.number(), cached: z.number(), output: z.number(), requests: z.number(), cost: z.number().nullable(),
  decodeSeconds: z.number(), decodedTokens: z.number(), firstSeconds: z.number(), firstSamples: z.number(),
});
export type AgyMetrics = z.infer<typeof metrics>;
export const agyAnalysis = defineRpc({
  name: "usage.antigravity.analysis",
  input: agyFilters,
  output: z.object({
    totals: metrics,
    intervals: z.array(metrics.extend({ key: z.string() })),
    daily: z.array(z.object({ day: z.iso.date(), sources: z.array(z.object({ agent: z.string(), tokens: z.number() })) })),
    models: z.array(metrics.extend({ key: z.string() })),
    accounts: z.array(z.object({ id: z.string(), label: z.string() })),
    byAccount: z.array(metrics.extend({ id: z.string(), label: z.string() })),
    sessions: z.array(metrics.extend({ id: z.string(), key: z.string(), agentId: z.string().nullable(), title: z.string().nullable() })),
  }),
});

const rate = z.number().min(0).max(10000);
export const modelRates = z.object({
  input: rate, cached: rate, output: rate,
  longContextThreshold: z.number().int().min(1).max(10_000_000).optional(),
  longInput: rate.optional(), longCached: rate.optional(), longOutput: rate.optional(),
});
export const rateTable = z.record(z.string().regex(/^[a-z0-9][a-z0-9._:/-]{0,159}$/i), modelRates);
export type AgyRates = z.infer<typeof rateTable>;

export const agyPricing = defineSettings({
  id: "agy-pricing", scope: "host", version: 1,
  schema: z.object({ overrides: rateTable.optional() }),
});
