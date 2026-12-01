import { contributeRecovery } from "./client/recovery";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { watchManagedAgents } from "./client/managed-agents";
import { watchActivity } from "./client/activity-store";
import { LayoutScreen } from "./client/settings-screen";
import { Sidebar, WorkspaceBadge } from "./client/sidebar";
import { messages } from "./client/messages";
import { activityRpc } from "./shared/activity";

export default function contribute(client: PluginClientContext) {
  const cleanup = [
    client.addSettingsScreen({ id: "appearance", title: messages.message("layout"), icon: "SlidersHorizontal", Component: LayoutScreen }),
    client.addWorkspaceRowBadgeItem({ id: "scheduled-heartbeats", title: messages.message("activity"), icon: "Bot", Component: WorkspaceBadge }),
    client.addSidebarView({ id: "workspaces", title: messages.message("title"),
      Component: props => <Sidebar {...props} settings={() => client.openSettings("appearance")} /> }),
    contributeRecovery(client),
    watchActivity(() => client.rpc(activityRpc, {}), publish => watchManagedAgents(client.paseo, publish)),
  ];
  return () => { for (const remove of cleanup) remove(); };
}
