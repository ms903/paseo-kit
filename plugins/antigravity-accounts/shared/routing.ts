import { z } from "zod";

export const routingSettings = z.object({
  enabled: z.boolean(),
  retries: z.number().int().min(0).max(3),
  strategy: z.enum(["order", "quota", "reset"]),
  threshold: z.number().min(0).max(0.20),
});
export type RoutingSettings = z.infer<typeof routingSettings>;
export const defaultRouting: RoutingSettings = { enabled: false, retries: 2, strategy: "order", threshold: 0 };

export const failureReason = z.enum(["quota", "auth", "transient", "low-quota"]);
export type FailureReason = z.infer<typeof failureReason>;
const pool = z.enum(["gemini", "third-party", "all"]);
export type Pool = z.infer<typeof pool>;
export const cooldown = z.object({ pool, reason: failureReason, until: z.iso.datetime({ offset: true }) });
export const routingNote = z.object({
  action: z.enum(["retry", "switch"]),
  reason: failureReason,
  from: z.string(),
  to: z.string(),
  attempt: z.number().int().min(0),
});
export const routingNoteKind = "kit-agy-account-routing";

export function quotaPool(value: string | null | undefined): Pool {
  if (/claude|gpt|anthropic|openai|third[ _-]party/i.test(value ?? "")) return "third-party";
  return /gemini/i.test(value ?? "") ? "gemini" : "all";
}
