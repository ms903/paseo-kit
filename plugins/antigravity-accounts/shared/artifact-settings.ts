import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const artifactSettings = defineSettings({
  id: "artifacts", scope: "host", version: 1,
  schema: z.object({ enabled: z.boolean().default(true) }),
});
export const artifactOwner = defineRpc({
  name: "workbench.artifact-owner", input: z.object({}),
  output: z.enum(["legacy", "workbench", "off"]),
});
