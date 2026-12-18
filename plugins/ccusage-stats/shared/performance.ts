import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const metricIds = ["first", "stepFirst", "output", "thinking", "toolTime", "success", "cache"] as const;
export type MetricId = typeof metricIds[number];
const basis = z.enum(["provider", "clientStream", "clientEstimate", "observed", "decode", "response", "model-time", "whole-turn", "estimated", "requests", "reportedCache", "countedCache"]);
export const pointSchema = z.object({
  value: z.number().nonnegative(), weight: z.number().positive(), samples: z.number().int().positive(), basis, approximate: z.boolean().optional(),
});
export type Point = z.infer<typeof pointSchema>;
export type Measures = Partial<Record<MetricId, Point>>;
const measures = z.partialRecord(z.enum(metricIds), pointSchema);
const agentId = z.string().min(1).max(200);
const target = z.union([z.object({ agentId }).strict(), z.object({
  provider: z.string().min(1).max(120), sessionId: z.string().min(1).max(1024),
}).strict()]);
export type PerformanceTarget = z.infer<typeof target>;
const turn = z.object({ id: z.string(), at: z.number(), model: z.string().nullable(), values: measures,
  missing: z.partialRecord(z.enum(metricIds), z.enum(["no-tools", "no-thinking", "unreported"])).optional(),
});
export type TurnPerformance = z.infer<typeof turn>;

export const diagnosticsRpc = defineRpc({
  name: "usage.session.diagnostics", input: z.object({ target, backfill: z.boolean().optional() }),
  output: z.object({ turn: turn.nullable(), baseline: measures, backfilling: z.boolean().optional(), liveFirst: z.object({ id: z.string(), ms: z.number().nonnegative() }).optional() }),
});
export const agyPerformanceRpc = defineRpc({
  name: "usage.session.diagnostics.agy", input: target,
  output: z.object({ model: z.string(), at: z.number(), mode: z.string().nullable(), requests: z.number(), values: measures, baseline: measures }).nullable(),
});
export const phases = ["generating", "tool", "waiting", "working", "idle", "archived"] as const;
export type AgentPhase = typeof phases[number];
const requestMeta = z.object({ model: z.string(), at: z.number(), mode: z.string().nullable(), thinking: pointSchema.nullable() });
export type RequestMeta = z.infer<typeof requestMeta>;
const member = z.object({
  id: z.string(), parent: z.string().nullable(), title: z.string(), phase: z.enum(phases), provider: z.string(),
  model: z.string().nullable(), mode: z.string().nullable(), effort: z.string().nullable(),
  thinking: pointSchema.nullable(), request: requestMeta.optional(),
});
export type Member = z.infer<typeof member>;
export const rosterRpc = defineRpc({
  name: "usage.session.agents", input: z.object({ agentId, scope: z.enum(["session", "active"]).default("session") }),
  output: z.object({ members: z.array(member), partial: z.boolean() }),
});
