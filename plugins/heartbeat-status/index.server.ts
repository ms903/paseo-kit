import v8 from "node:v8";
import { closedAgentsRpc, restoreAgentRpc } from "./shared/recovery/agents";
import { historySettings, recoveryOwner } from "./shared/recovery/settings";
import { listClosedAgents, restoreClosedAgent } from "./server/recovery/agents";
import { importHistory } from "./server/recovery/migration";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createHeartbeatSummaryReader } from "./server/summary";
import { heartbeatSummaryRpc } from "./shared/heartbeat";
import { heartbeatSettings } from "./shared/settings";

import { workspaceActivity } from "./server/activity";
import { activityRpc } from "./shared/activity";

// Avoid repeatedly optimizing the large daemon protocol validator in this long-lived process.
v8.setFlagsFromString("--no-maglev");

export default function contribute(server: PluginServerContext) {
  importHistory();
  const history = server.registerSettings(historySettings);
  server.handle(recoveryOwner, async (_, { paseo }) => {
    const [settings, { config }] = await Promise.all([history.read(), paseo.config.get()]);
    const legacy = config.plugins?.["tab-recovery"];
    return { enabled: settings.status === "ready" && settings.values.enabled, legacy: !!legacy && legacy.enabled !== false };
  });
  server.handle(closedAgentsRpc, async ({ workspaceId }, { paseo }) => ({ agents: await listClosedAgents(paseo, workspaceId) }));
  server.handle(restoreAgentRpc, async ({ workspaceId, agentId }, { paseo }) => {
    const settings = await history.read();
    if (settings.status !== "ready" || !settings.values.enabled) throw new Error("Session recovery is disabled.");
    await restoreClosedAgent(paseo, workspaceId, agentId);
    return {};
  });
  server.registerSettings(heartbeatSettings);
  const readSummary = createHeartbeatSummaryReader();
  server.handle(heartbeatSummaryRpc, async ({ agentIds }, { paseo }) => ({
    agents: await readSummary(paseo, agentIds),
  }));
  const activity = workspaceActivity();
  server.handle(activityRpc, (_input, { paseo }) => activity.read(paseo));
  return activity.dispose;
}
