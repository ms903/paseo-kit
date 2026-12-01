import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { entityId } from "./accounts";

const prompt = z.string().trim().min(1).max(6000);
export const toolKind = "kit-agy-tool";
const state = z.enum(["running", "completed", "canceled", "failed"]);
export const step = z.object({ title: prompt, status: z.enum(["pending", "in_progress", "done", "skipped", "failed"]) });
export const toolCard = z.object({
  name: z.enum(["update_steps", "schedule", "run_workflow", "send_message"]), status: state,
  steps: z.array(step).max(100).nullable(), detail: z.string().nullable(),
});
export type Step = z.infer<typeof step>;

type UnknownTool = {
  name: string; callId: string; status: string;
  detail: { type: string; input?: unknown; output?: unknown };
};

function jsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  if (value.length > 128_000) return null;
  try { return JSON.parse(value); } catch { return null; }
}

export function toolOutput(output: unknown) {
  const value = typeof output === "string" ? output : z.object({ output: z.string() }).safeParse(output).data?.output;
  return value?.replace(/^(?:(?:Created|Completed) At: [^\r\n]+\r?\n)+/, "").trim().slice(0, 8000) || null;
}

export function compactTool(item: UnknownTool): z.infer<typeof toolCard> | null {
  if (item.detail.type !== "unknown") return null;
  const name = toolCard.shape.name.safeParse(item.name).data;
  if (!name) return null;
  const steps = name === "update_steps" ?
    z.array(step).max(100).safeParse(jsonValue(z.object({ steps: z.unknown() }).safeParse(item.detail.input).data?.steps)).data : null;
  if (name === "update_steps" && !steps) return null;
  const output = toolOutput(item.detail.output);
  const input = item.detail.input;
  return toolCard.safeParse({
    name, status: item.status, steps: steps ?? null,
    detail: output ?? (name !== "update_steps" && input && typeof input === "object" ?
      JSON.stringify(input, null, 2).slice(0, 4000) : null),
  }).data ?? null;
}

export const tasks = defineRpc({
  name: "tools.tasks",
  input: z.object({ agentId: entityId }),
  output: z.object({ steps: z.array(step).max(100) }),
});
