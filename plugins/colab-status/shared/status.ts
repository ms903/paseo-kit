import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const machine = z.object({
  name: z.string().nullable(),
  managed: z.boolean(),
  accelerator: z.string().nullable(),
  highMemory: z.boolean(),
  startedAt: z.number().nullable(),
});

const account = z.object({
  name: z.string(),
  balance: z.number().nullable(),
  rate: z.number().nullable(),
  usageAt: z.number().nullable(),
  machines: z.array(machine).nullable(),
  machinesAt: z.number().nullable(),
  issue: z.enum(["auth", "unavailable"]).nullable(),
});

const rateSample = z.object({ at: z.number(), rate: z.number() });

const status = z.object({
  checkedAt: z.number(),
  issue: z.enum(["missing", "timeout", "unavailable", "invalid"]).nullable(),
  accounts: z.array(account),
  rateHistory: z.array(rateSample).optional(),
});

export type ColabMachine = z.infer<typeof machine>;
export type ColabAccount = z.infer<typeof account>;
export type ColabRateSample = z.infer<typeof rateSample>;
export type ColabStatus = z.infer<typeof status>;

export const colabStatusRpc = defineRpc({
  name: "colab.status",
  input: z.object({ refresh: z.boolean().optional() }),
  output: status,
});
