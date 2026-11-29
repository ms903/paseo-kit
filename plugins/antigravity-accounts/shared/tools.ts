import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { entityId } from "./accounts";

const prompt = z.string().trim().min(1).max(6000);
const question = z.object({
  question: prompt, options: z.array(prompt).max(20), multi: z.boolean(),
});
const rawQuestion = z.object({
  question: prompt, header: z.never().optional(), options: z.array(prompt).max(20).default([]),
  is_multi_select: z.boolean().optional(), isMultiSelect: z.boolean().optional(), multiSelect: z.boolean().optional(),
});
export const questionKind = "kit-agy-question";
export const toolKind = "kit-agy-tool";
const state = z.enum(["running", "completed", "canceled", "failed"]);
export const questionCard = z.object({
  callId: entityId, questions: z.array(question).min(1).max(12), result: z.string().nullable(), status: state,
});
export const step = z.object({ title: prompt, status: z.enum(["pending", "in_progress", "done", "skipped", "failed"]) });
export const toolCard = z.object({
  name: z.enum(["update_steps", "schedule", "run_workflow", "send_message"]), status: state,
  steps: z.array(step).max(100).nullable(), detail: z.string().nullable(),
});
export type Question = z.infer<typeof question>;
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

export function questionOf(item: UnknownTool): z.infer<typeof questionCard> | null {
  if (item.name !== "ask_question" || item.detail.type !== "unknown") return null;
  const source = z.object({ questions: z.unknown() }).safeParse(item.detail.input).data;
  const parsed = z.array(rawQuestion).min(1).max(12).safeParse(jsonValue(source?.questions));
  if (!parsed.success) return null;
  return questionCard.safeParse({
    callId: item.callId, status: item.status, result: toolOutput(item.detail.output),
    questions: parsed.data.map((entry) => ({
      question: entry.question, options: entry.options,
      multi: Boolean(entry.is_multi_select || entry.isMultiSelect || entry.multiSelect),
    })),
  }).data ?? null;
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

export const recommended = /^(?:\[recommended\]|\(recommended\)|【推荐】|（推荐）)\s*/i;
export const skipped = "User Skipped";
export const questionReplyPrefix = "paseo-kit-agy-question-";
export const questionReplyKind = "kit-agy-question-reply";
export const answer = defineRpc({
  name: "tools.answer",
  input: z.object({ agentId: entityId, callId: entityId, response: z.string().trim().min(1).max(48_000) }),
  output: z.object({ ok: z.literal(true) }),
});
export const questionReply = answer.input.pick({ response: true });
export const tasks = defineRpc({
  name: "tools.tasks",
  input: z.object({ agentId: entityId }),
  output: z.object({ steps: z.array(step).max(100) }),
});

export function questionOption(raw: string) {
  const label = raw.replace(recommended, "").trim();
  return { label: label || raw, recommended: !!label && recommended.test(raw) };
}

export function questionAnswers(questions: Question[], chosen: number[][], extra: string[]) {
  return questions.map((entry, index) => {
    const names = [...(chosen[index] ?? [])].sort((a, b) => a - b)
      .flatMap((choice) => entry.options[choice] ? questionOption(entry.options[choice]).label : []);
    const custom = extra[index]?.trim();
    if (!entry.multi) return custom || names[0] || "";
    return [...names, ...(custom ? [custom] : [])].join("; ");
  });
}

export function answerText(lines: string[]) {
  if (lines.some((line) => !line)) return "";
  return lines.length === 1 ? lines[0] : lines.map((line, index) => `${index + 1}. ${line}`).join("\n");
}

export type QuestionResult = { state: "closed" | "skipped" } | {
  state: "answered"; answers: string[]; fallback?: string;
};

function indexedAnswers(text: string, count: number, marker: RegExp) {
  const matches = [...text.matchAll(marker)];
  if (matches[0]?.index !== 0) return null;
  const replies = Array<string>(count).fill("");
  const seen = new Set<number>();
  for (const [offset, match] of matches.entries()) {
    const index = Number(match[1]) - 1;
    if (index < 0 || index >= count || seen.has(index)) return null;
    seen.add(index);
    replies[index] = text.slice(match.index + match[0].length, matches[offset + 1]?.index).trim();
  }
  return replies;
}

export function isSkippedReply(text: string) {
  return text.trim().toLowerCase() === skipped.toLowerCase();
}

function displayAnswer(question: Question, reply: string) {
  if (isSkippedReply(reply)) return "";
  const numeric = question.multi ? /^\d+(?:\s*[,，、\s]\s*\d+)*$/ : /^\d+$/;
  if (numeric.test(reply)) {
    const labels = reply.split(/[,，、\s]+/).map((digit) => question.options[Number(digit) - 1]);
    if (labels.every(Boolean)) return labels.map((option) => questionOption(option).label).join("; ");
  }
  return questionOption(reply).label;
}

export function resolveQuestionOutput(questions: Question[], result: string | null): QuestionResult | null {
  const text = result?.trim();
  if (!text) return null;
  const answered = (replies: string[]): QuestionResult => ({
    state: "answered", answers: replies.map((reply, index) => displayAnswer(questions[index], reply)),
  });
  if (isSkippedReply(text)) return { state: "skipped" };
  const raw = indexedAnswers(text, questions.length, /(?:^|\r?\n)A(\d+):[ \t]*/gi);
  const replies = raw?.filter(Boolean) ?? [];
  if (replies.length && replies.every(isSkippedReply)) return { state: "skipped" };

  // agy can echo the entire numbered chat reply as the answer to every question.
  const repeated = replies.length > 1 && replies.every((reply) => reply === replies[0]);
  if (questions.length > 1 && (!raw || repeated)) {
    const numbered = indexedAnswers(repeated ? replies[0] : text, questions.length, /(?:^|\r?\n)(\d+)[.:：)][ \t]+/g);
    if (numbered?.every(Boolean)) return answered(numbered);
  }
  if (raw && replies.length) return answered(raw);
  return questions.length === 1 ? answered([text]) : { state: "answered", answers: [], fallback: text };
}
