import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { accountId } from "./accounts";

const model = z.string().trim().max(160).regex(/^[a-z0-9][a-z0-9._:/+*-]*$/i).nullable();
export const roleChoice = z.object({ planner: model, executor: model });
export const orchestratorEdit = defineRpc({
  name: "orchestrator.edit",
  input: z.object({ accountId: accountId.optional(), choice: roleChoice.partial().optional() }),
  output: roleChoice,
});
