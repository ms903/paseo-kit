import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

const rate = z.number().min(0).max(10000);
export const modelRates = z.object({
  input: rate, cached: rate, cacheWrite: rate.optional(), output: rate,
  longContextThreshold: z.number().int().min(1).max(10_000_000).optional(),
  longInput: rate.optional(), longCached: rate.optional(), longOutput: rate.optional(), longCacheWrite: rate.optional(),
});
export const rateTable = z.record(z.string().regex(/^[a-z0-9][a-z0-9._:/-]{0,159}$/i), modelRates);
export type AgyRates = z.infer<typeof rateTable>;

export const agyPricing = defineSettings({
  id: "agy-pricing", scope: "host", version: 1,
  schema: z.object({ overrides: rateTable.optional() }),
});
