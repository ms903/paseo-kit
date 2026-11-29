import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { accountId } from "./accounts";

const model = z.string().trim().max(160).regex(/^[a-z0-9][a-z0-9._:/+*-]*$/i).nullable();
export const roleChoice = z.object({ planner: model, executor: model });
export const orchestratorEdit = defineRpc({
  name: "orchestrator.edit",
  input: z.object({ accountId: accountId.optional(), choice: roleChoice.partial().optional(), inherit: z.boolean().optional() }),
  output: roleChoice.extend({ inherited: z.boolean().optional() }),
});

export const modelCatalog = defineRpc({
  name: "orchestrator.models",
  input: z.object({ accountId: accountId.optional() }),
  output: z.object({ models: z.array(z.object({ id: z.string(), label: z.string() })) }),
});

const rankPattern = /-(minimal|low|medium|high|xhigh|max|extra)$/;

export function supportsVariant(ids: string[], model: string): boolean {
  const needed = model.replace(/^antigravity\//, "");
  return ids.includes(needed) || (!rankPattern.test(needed) &&
    ids.some((id) => id.replace(rankPattern, "") === needed));
}

export function selectPreset(ids: string[], preset: "quality" | "balanced") {
  const strategy = preset === "quality" ? {
    planner: ["gemini-4-neon", "claude-opus-5-5", "gemini-4-carbon"],
    executor: ["gemini-4-hydrogen", "claude-sonnet-5-5"],
    efforts: ["xhigh", "max", "high"],
  } : {
    planner: ["gemini-4-carbon", "gemini-4-neon", "gemini-4-argon"],
    executor: ["gemini-4-hydrogen", "claude-sonnet-5-5"],
    efforts: ["high", "medium"],
  };
  const best = (families: string[]) => families.flatMap((family) => strategy.efforts.map((effort) =>
    family + "-" + effort)).find((candidate) => ids.includes(candidate)) ?? null;
  const planner = best(strategy.planner);
  const executor = best(strategy.executor);
  return planner || executor ? { planner, executor } : null;
}
