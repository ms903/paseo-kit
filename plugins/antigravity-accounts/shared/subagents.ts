import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { entityId } from "./accounts";

export const MAX_SUBAGENTS = 48;
export const MAX_SUBAGENT_DEPTH = 4;
export const MAX_SUBAGENT_ENTRIES = 120;
export const DEFAULT_SUBAGENT_TAIL_BYTES = 512 * 1024;
export const MAX_SUBAGENT_READ_BYTES = 16 * 1024 * 1024;
export const MAX_SUBAGENT_FULL_ENTRIES = 2_000;
export const DEFAULT_TOOL_OUTPUT_CHARS = 1_200;
export const MAX_TOOL_OUTPUT_CHARS = 16_384;

export const subagentUuid = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);

export const subagentStatus = z.enum(["running", "completed", "failed", "stopped"]);
export type SubagentStatus = z.infer<typeof subagentStatus>;

export const subagentKind = z.enum(["subagent", "swarm"]);
export type SubagentKind = z.infer<typeof subagentKind>;

export const subagentSummary = z.object({
  conversationId: subagentUuid,
  parentConversationId: subagentUuid,
  depth: z.number().int().min(1).max(MAX_SUBAGENT_DEPTH),
  kind: subagentKind,
  role: z.string().min(1).max(200),
  typeName: z.string().max(120).nullable(),
  model: z.string().max(160).nullable(),
  status: subagentStatus,
  stepCount: z.number().int().nonnegative(),
  toolCallCount: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  createdAt: z.string().max(80).nullable(),
  updatedAt: z.string().max(80).nullable(),
  promptPreview: z.string().max(240).nullable(),
  latestActivity: z.string().max(300).nullable(),
});
export type SubagentSummary = z.infer<typeof subagentSummary>;

export const subagentEntry = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("message"),
    stepIndex: z.number().int().nullable(),
    createdAt: z.string().max(80).nullable(),
    text: z.string().max(16_384),
  }),
  z.object({
    kind: z.literal("thinking"),
    stepIndex: z.number().int().nullable(),
    createdAt: z.string().max(80).nullable(),
    text: z.string().max(16_384),
  }),
  z.object({
    kind: z.literal("tool_call"),
    stepIndex: z.number().int().nullable(),
    createdAt: z.string().max(80).nullable(),
    name: z.string().min(1).max(160),
    summary: z.string().max(400).nullable(),
    output: z.string().max(MAX_TOOL_OUTPUT_CHARS).nullable(),
    outputTruncated: z.boolean().optional(),
    status: z.enum(["running", "completed", "failed", "stopped"]),
  }),
  z.object({
    kind: z.literal("reply"),
    stepIndex: z.number().int().nullable(),
    createdAt: z.string().max(80).nullable(),
    text: z.string().max(32_768),
  }),
]);
export type SubagentEntry = z.infer<typeof subagentEntry>;

export const subagentDetail = z.object({
  summary: subagentSummary,
  prompt: z.string().max(16_384).nullable(),
  finalReply: z.string().max(32_768).nullable(),
  truncated: z.boolean(),
  totalEntries: z.number().int().nonnegative().optional(),
  byteTruncated: z.boolean().optional(),
  entryTruncated: z.boolean().optional(),
  transcriptBytes: z.number().int().nonnegative().optional(),
  loadedBytes: z.number().int().nonnegative().optional(),
  canLoadMore: z.boolean().optional(),
  entries: z.array(subagentEntry).max(MAX_SUBAGENT_FULL_ENTRIES),
});
export type SubagentDetail = z.infer<typeof subagentDetail>;

export const subagentListStatus = z.enum(["ready", "waiting", "unavailable", "unsupported"]);
export type SubagentListStatus = z.infer<typeof subagentListStatus>;

export const listSubagents = defineRpc({
  name: "subagents.list",
  input: z.object({ agentId: entityId }),
  output: z.object({
    status: subagentListStatus,
    rootConversationId: subagentUuid.nullable(),
    items: z.array(subagentSummary).max(MAX_SUBAGENTS),
  }),
});

export const readSubagent = defineRpc({
  name: "subagents.read",
  input: z.object({
    agentId: entityId,
    childConversationId: subagentUuid,
    maxEntries: z.number().int().min(MAX_SUBAGENT_ENTRIES).max(MAX_SUBAGENT_FULL_ENTRIES).optional(),
    maxBytes: z.number().int().min(DEFAULT_SUBAGENT_TAIL_BYTES).max(MAX_SUBAGENT_READ_BYTES).optional(),
    fullToolOutput: z.boolean().optional(),
  }),
  output: subagentDetail,
});

/**
 * Slices a string to at most `maxUnits` UTF-16 code units without splitting a
 * UTF-16 surrogate pair (never leaving a dangling trailing high surrogate).
 */
export function sliceCodeUnitsSafe(text: string, maxUnits: number): string {
  const limit = Math.max(0, Math.trunc(maxUnits));
  if (limit === 0) return "";
  if (text.length <= limit) return text;
  let end = limit;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xD800 && lastCode <= 0xDBFF) {
    end -= 1;
  }
  return text.slice(0, end);
}

/**
 * Unwraps AGY transcript double-quoted JSON strings (e.g. `"\"Mode A Author\""` -> `"Mode A Author"`)
 * or JSON-encoded array/object string arguments safely.
 */
export function cleanArg(value: unknown): unknown {
  let current = value;
  for (let depth = 0; depth < 2 && typeof current === "string"; depth++) {
    if (current.length > 128_000) break;
    const trimmed = current.trim();
    if ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))) {
      try {
        current = JSON.parse(trimmed);
        continue;
      } catch {
        break;
      }
    }
    break;
  }
  return current;
}

export function cleanString(value: unknown): string | null {
  const unpacked = cleanArg(value);
  if (typeof unpacked !== "string") return null;
  const trimmed = unpacked.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function cleanStringList(value: unknown): string[] {
  const unpacked = cleanArg(value);
  if (Array.isArray(unpacked)) {
    return unpacked.flatMap((entry) => {
      const item = cleanString(entry);
      return item ? [item] : [];
    });
  }
  const single = cleanString(unpacked);
  return single ? [single] : [];
}

export function stripToolHeader(text: string): string {
  return text.replace(/^(?:(?:Created|Completed) At: [^\r\n]+\r?\n)+/, "").trim();
}

export function extractConversationIds(text: string | null | undefined): string[] {
  if (!text) return [];
  const seen = new Set<string>();
  const pattern = /["']?conversation(?:Id|_id)["']?\s*:\s*["']([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})["']/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const parsed = subagentUuid.safeParse(match[1]);
    if (parsed.success && !seen.has(parsed.data)) {
      seen.add(parsed.data);
      if (seen.size >= MAX_SUBAGENTS) break;
    }
  }
  return [...seen];
}

const swarmRecord = z.record(z.string(), z.unknown());
const swarmCandidate = z.object({
  conversationId: subagentUuid.nullish(),
  conversation_id: subagentUuid.nullish(),
  name: z.unknown().optional(),
  role: z.unknown().optional(),
  brief: z.unknown().optional(),
  model: z.unknown().optional(),
  state: z.unknown().optional(),
  phase: z.unknown().optional(),
  killed: z.boolean().nullish(),
});

export interface ParsedSwarmWorker {
  conversationId: string;
  name: string | null;
  brief: string | null;
  model: string | null;
  state: string | null;
  killed: boolean;
}

export function extractSwarmWorkers(content: string | null | undefined, action?: string | null): ParsedSwarmWorker[] {
  if (!content) return [];
  const cleaned = stripToolHeader(content);
  const jsonBlock = cleaned.match(/[\[{][\s\S]*[\]}]/)?.[0];
  if (jsonBlock && jsonBlock.length <= 256_000) {
    try {
      const parsed: unknown = JSON.parse(jsonBlock);
      const root = swarmRecord.safeParse(parsed).data;
      const groups = action === "add" ? ["added", "spawned", "workers", "members"] : ["added", "workers", "members", "spawned"];
      const candidates: unknown[] = Array.isArray(parsed)
        ? parsed
        : [
            parsed,
            ...groups.flatMap((key) => {
              const group = root?.[key];
              if (Array.isArray(group)) return group;
              const dict = swarmRecord.safeParse(group).data;
              return dict
                ? Object.entries(dict).map(([memberName, entry]) =>
                    entry && typeof entry === "object" && !Array.isArray(entry)
                      ? { name: memberName, ...(entry as Record<string, unknown>) }
                      : entry)
                : [];
            }),
          ];
      const seen = new Set<string>();
      const workers: ParsedSwarmWorker[] = [];
      for (const item of candidates) {
        const member = swarmCandidate.safeParse(item).data;
        const id = member?.conversationId ?? member?.conversation_id;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const rawName = cleanString(member?.name ?? member?.role);
        const rawBrief = cleanString(member?.brief);
        const rawModel = cleanString(member?.model);
        const rawState = cleanString(member?.state ?? member?.phase);
        workers.push({
          conversationId: id,
          name: rawName ? sliceCodeUnitsSafe(rawName, 160) : null,
          brief: rawBrief ? sliceCodeUnitsSafe(rawBrief, 8_000) : null,
          model: rawModel ? sliceCodeUnitsSafe(rawModel, 160) : null,
          state: rawState ? sliceCodeUnitsSafe(rawState, 64) : null,
          killed: member?.killed === true,
        });
        if (workers.length >= MAX_SUBAGENTS) break;
      }
      if (workers.length > 0) return workers;
    } catch {
      // Fall back to regex conversationId extraction when output is plain text with embedded JSON snippets.
    }
  }
  return extractConversationIds(cleaned).map((conversationId) => ({
    conversationId,
    name: null,
    brief: null,
    model: null,
    state: null,
    killed: false,
  }));
}
