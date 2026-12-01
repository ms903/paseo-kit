import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const refreshSeconds = ["60", "120", "300"] as const;

export const settingsDefinition = defineSettings({
  id: "colab-status",
  scope: "host",
  version: 1,
  schema: z.object({
    refreshSeconds: z.enum(refreshSeconds).default("60"),
    showRate: z.boolean().default(false),
  }),
});

export type ColabSettings = z.output<typeof settingsDefinition.schema>;
export const defaults = settingsDefinition.schema.parse({});
