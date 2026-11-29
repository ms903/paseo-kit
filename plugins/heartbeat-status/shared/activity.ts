import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const workspace = z.object({ workspaceId: z.string(), count: z.number().int().positive(), heartbeat: z.boolean() });
export type Activity = z.infer<typeof workspace>;
export const activityRpc = defineRpc({
  name: "workspace.activity", input: z.object({}),
  output: z.object({ hostId: z.string().nullable(), workspaces: z.array(workspace) }),
});
