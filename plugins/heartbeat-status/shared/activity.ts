import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const workspace = z.object({ workspaceId: z.string(), count: z.number().int().positive(), heartbeat: z.boolean() });
const signal = z.object({ owner: z.string(), member: z.string(), heartbeat: z.boolean() });
export type ActivitySignal = z.infer<typeof signal>;
export type Activity = z.infer<typeof workspace>;
export const activityRpc = defineRpc({
  name: "workspace.activity", input: z.object({}),
  output: z.object({ hostId: z.string().nullable(), workspaces: z.array(workspace), signals: z.array(signal).optional() }),
});
