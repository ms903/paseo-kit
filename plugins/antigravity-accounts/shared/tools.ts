import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { entityId } from "./accounts";
import {
  cleanArg,
  cleanString,
  cleanStringList,
  extractConversationIds,
  extractSwarmWorkers,
  MAX_SUBAGENTS,
  stripToolHeader,
  subagentUuid,
} from "./subagents";

const prompt = z.string().trim().min(1).max(6000);
export const toolKind = "kit-agy-tool";
const state = z.enum(["running", "completed", "canceled", "failed"]);
export const step = z.object({ title: prompt, status: z.enum(["pending", "in_progress", "done", "skipped", "failed"]) });

export const subagentToolMeta = z.object({
  kind: z.enum(["invoke", "manage", "swarm"]),
  action: z.string().max(64).nullable(),
  role: z.string().max(200).nullable(),
  typeName: z.string().max(120).nullable(),
  model: z.string().max(160).nullable(),
  prompt: z.string().max(8_000).nullable(),
  tasks: z.array(z.string().max(500)).max(MAX_SUBAGENTS),
  childConversationIds: z.array(subagentUuid).max(MAX_SUBAGENTS),
});
export type SubagentToolMeta = z.infer<typeof subagentToolMeta>;

export const toolCard = z.object({
  name: z.enum([
    "update_steps",
    "schedule",
    "run_workflow",
    "send_message",
    "invoke_subagent",
    "manage_subagents",
    "swarm",
  ]),
  status: state,
  steps: z.array(step).max(100).nullable(),
  detail: z.string().nullable(),
  subagent: subagentToolMeta.nullable().optional(),
});
export type ToolCardData = z.infer<typeof toolCard>;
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

function rawOutputText(output: unknown): string | null {
  const value = typeof output === "string"
    ? output
    : z.object({ output: z.string() }).safeParse(output).data?.output;
  return value ? stripToolHeader(value) || null : null;
}

export function toolOutput(output: unknown) {
  return rawOutputText(output)?.slice(0, 8000) || null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  const unpacked = jsonValue(value);
  return unpacked && typeof unpacked === "object" && !Array.isArray(unpacked)
    ? (unpacked as Record<string, unknown>)
    : null;
}

function parseSubagentMeta(
  name: ToolCardData["name"],
  inputRecord: Record<string, unknown> | null,
  rawOut: string | null,
): SubagentToolMeta | null {
  if (name === "invoke_subagent") {
    const role = cleanString(inputRecord?.Role ?? inputRecord?.role)?.slice(0, 200) ?? null;
    const typeName = cleanString(inputRecord?.TypeName ?? inputRecord?.typeName)?.slice(0, 120) ?? null;
    const model = cleanString(inputRecord?.Model ?? inputRecord?.model)?.slice(0, 160) ?? null;
    const promptText = cleanString(inputRecord?.Prompt ?? inputRecord?.prompt)?.slice(0, 8_000) ?? null;
    const childConversationIds = extractConversationIds(rawOut).slice(0, MAX_SUBAGENTS);
    return {
      kind: "invoke",
      action: "spawn",
      role,
      typeName,
      model,
      prompt: promptText,
      tasks: [],
      childConversationIds,
    };
  }
  if (name === "swarm") {
    const action = cleanString(inputRecord?.action ?? inputRecord?.Action)?.toLowerCase().slice(0, 64) ?? null;
    const baseName = cleanString(inputRecord?.name ?? inputRecord?.Name ?? inputRecord?.title ?? inputRecord?.Title)?.slice(0, 200) ?? null;
    const model = cleanString(inputRecord?.model ?? inputRecord?.Model)?.slice(0, 160) ?? null;
    const brief = cleanString(inputRecord?.brief ?? inputRecord?.Brief)?.slice(0, 8_000) ?? null;
    const taskList = cleanStringList(inputRecord?.tasks ?? inputRecord?.Tasks)
      .map((item) => item.slice(0, 500))
      .slice(0, MAX_SUBAGENTS);
    const workers = action === "add" || action === "kill" ? extractSwarmWorkers(rawOut, action) : [];
    const childConversationIds = workers.map((worker) => worker.conversationId).slice(0, MAX_SUBAGENTS);
    const role = baseName ?? workers[0]?.name ?? null;
    return {
      kind: "swarm",
      action,
      role,
      typeName: "swarm",
      model: model ?? workers[0]?.model ?? null,
      prompt: brief ?? workers[0]?.brief ?? null,
      tasks: taskList,
      childConversationIds,
    };
  }
  if (name === "manage_subagents") {
    const action = cleanString(inputRecord?.Action ?? inputRecord?.action)?.toLowerCase().slice(0, 64) ?? null;
    const targets = cleanStringList(inputRecord?.ConversationIds ?? inputRecord?.conversationIds)
      .map((item) => item.slice(0, 500))
      .slice(0, MAX_SUBAGENTS);
    const inputIds = targets.flatMap((id) => {
      const parsed = subagentUuid.safeParse(id);
      return parsed.success ? [parsed.data] : [];
    });
    const outputIds = action === "kill" ? extractConversationIds(rawOut) : [];
    const childConversationIds = [...new Set([...inputIds, ...outputIds])].slice(0, MAX_SUBAGENTS);
    return {
      kind: "manage",
      action,
      role: null,
      typeName: null,
      model: null,
      prompt: null,
      tasks: targets,
      childConversationIds,
    };
  }
  return null;
}

export function compactTool(item: UnknownTool): ToolCardData | null {
  if (item.detail.type !== "unknown") return null;
  const name = toolCard.shape.name.safeParse(item.name).data;
  if (!name) return null;
  const inputRecord = asRecord(item.detail.input);
  const steps = name === "update_steps"
    ? z.array(step).max(100).safeParse(cleanArg(jsonValue(inputRecord?.steps))).data
    : null;
  if (name === "update_steps" && !steps) return null;
  const rawOut = rawOutputText(item.detail.output);
  const output = rawOut?.slice(0, 8000) || null;
  const subagent = parseSubagentMeta(name, inputRecord, rawOut);
  const input = item.detail.input;
  return toolCard.safeParse({
    name,
    status: item.status,
    steps: steps ?? null,
    detail: output ?? (name !== "update_steps" && input && typeof input === "object"
      ? JSON.stringify(input, null, 2).slice(0, 4000)
      : null),
    subagent,
  }).data ?? null;
}

export const tasks = defineRpc({
  name: "tools.tasks",
  input: z.object({ agentId: entityId }),
  output: z.object({ steps: z.array(step).max(100) }),
});
