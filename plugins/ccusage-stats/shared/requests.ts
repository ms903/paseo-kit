import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const requestProvider = z.enum(["antigravity", "codex", "grok"]);
export type RequestProvider = z.infer<typeof requestProvider>;
export function canonicalRequestSession(provider: string, session: string): string {
  return provider === "codex" && session.includes("rollout-")
    ? /([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?:\.jsonl(?:\.zst)?)?$/i.exec(session)?.[1] ?? session : session;
}
const count = z.number().int().nonnegative().nullable();
const time = z.number().nonnegative().nullable();
export const nativeRequest = z.object({
  id: z.string(), provider: requestProvider, session: z.string(), at: z.number().positive(),
  model: z.string().nullable(), effort: z.string().nullable(), tier: z.string().nullable(),
  modelBasis: z.enum(["response", "session", "unknown"]),
  account: z.string().nullable(), accountLabel: z.string().nullable(),
  kind: z.enum(["request", "turn", "compaction"]), status: z.enum(["success", "error", "recorded"]),
  input: count, cached: count, cacheWrite: count, output: count,
  ttftMs: time, decodeMs: time, durationMs: time, timing: z.enum(["provider", "turn", "unknown"]),
  subagent: z.boolean().optional(),
  recordedCost: time, error: z.string().nullable(),
});
export type NativeRequest = z.infer<typeof nativeRequest>;
export const anomaly = z.object({
  kind: z.enum(["cleared", "dropped", "missed"]), gapMs: z.number(), previousHit: z.number(),
  hit: z.number(), previousCache: z.number(), previousInput: z.number(),
});
export type CacheAnomaly = z.infer<typeof anomaly>;
export const requestRow = nativeRequest.extend({
  agentId: z.string().nullable(), title: z.string().nullable(),
  cost: time, costKind: z.enum(["recorded", "estimated", "unknown"]),
  speed: time, speedBasis: z.enum(["decode", "whole", "turn"]).nullable(),
  cacheHit: time, anomaly: anomaly.nullable(),
});
export type RequestRow = z.infer<typeof requestRow>;
export const requestFilters = z.object({
  treeAgentId: z.string().max(200).optional(),
  scope: z.enum(["all", "main", "subagent"]).default("all"),
  provider: requestProvider.optional(), range: z.enum(["24h", "7d", "30d", "90d"]),
  model: z.string().max(200).optional(), account: z.string().max(200).optional(), session: z.string().max(1024).optional(),
  result: z.enum(["all", "success", "error", "recorded", "cache"]).default("all"),
  search: z.string().max(200).optional(), order: z.enum(["newest", "oldest", "cache"]).default("newest"),
  offset: z.number().int().min(0).default(0), refresh: z.boolean().optional(),
});
export type RequestFilters = Omit<z.infer<typeof requestFilters>, "scope"> & { scope?: "all" | "main" | "subagent" };
const timingSummary = {
  avgSpeed: time, avgTtftMs: time,
  speedSamples: z.int().nonnegative().optional(), ttftSamples: z.int().nonnegative().optional(),
};
const accountSummary = z.object({ id: z.string(), label: z.string(), requests: z.number(), totalTokens: z.number(), cost: time,
  unpricedRequests: z.number(), ...timingSummary });
const requestSummary = z.object({ totals: z.object({ requests: z.number(), inputTokens: z.number(), cachedTokens: z.number(),
  cacheWriteTokens: z.number(), outputTokens: z.number(), totalTokens: z.number(), cost: time, unpricedRequests: z.number(),
  ...timingSummary, cacheHitRate: time }), byAccount: z.array(accountSummary) });
export const requestPage = z.object({
  tree: z.object({ agentId: z.string(), title: z.string().nullable(), sessionCount: z.number().int().nonnegative(), subagentCount: z.number().int().nonnegative() }).nullable().optional(),
  summary: requestSummary,
  rows: z.array(requestRow), total: z.number(), offset: z.number(), pageSize: z.number(),
  providers: z.array(requestProvider), models: z.array(z.string()),
  accounts: z.array(z.object({ id: z.string(), label: z.string() })),
  sessions: z.array(z.object({ provider: requestProvider, id: z.string(), label: z.string() })),
  indexing: z.boolean(), scanned: z.number(), sources: z.number(), skipped: z.number(),
  updatedAt: z.number().nullable(),
});
export type RequestPage = z.infer<typeof requestPage>;
export const requestsRpc = defineRpc({ name: "usage.requests", input: requestFilters, output: requestPage });
