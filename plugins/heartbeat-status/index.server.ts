import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createHeartbeatSummaryReader } from "./server/summary";
import { heartbeatSummaryRpc } from "./shared/heartbeat";
import { heartbeatSettings } from "./shared/settings";

import { workspaceActivity } from "./server/activity";
import { activityRpc } from "./shared/activity";

export default function contribute(server: PluginServerContext) {
  server.registerSettings(heartbeatSettings);
  const readSummary = createHeartbeatSummaryReader();
  server.handle(heartbeatSummaryRpc, async ({ agentIds }, { paseo }) => ({
    agents: await readSummary(paseo, agentIds),
  }));
  const activity = workspaceActivity();
  server.handle(activityRpc, (_input, { paseo }) => activity.read(paseo));
  return activity.dispose;
}
