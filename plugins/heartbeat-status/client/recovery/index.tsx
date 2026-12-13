import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ClosedAgentsPanel } from "./closed-panel";
import { HistorySettingsScreen, recoveryText } from "./settings-screen";
import { watchModule } from "./module";
import { recoveryOwner } from "../../shared/recovery/settings";

export function contributeRecovery(client: PluginClientContext) {
  const screen = client.addSettingsScreen({ id: "history", title: recoveryText.message("heading"), icon: "History", Component: HistorySettingsScreen });
  const stop = watchModule(client, async () => {
    const state = await client.rpc(recoveryOwner, {});
    return state.enabled && !state.legacy;
  }, () => {
    const panel = client.addWorkspacePanel({ id: "closed", title: recoveryText.message("heading"), icon: "ArchiveRestore",
      locations: ["workspace", "explorer"], Component: ClosedAgentsPanel });
    const command = client.addCommandCenterItem({ id: "reopen-closed-agent", title: recoveryText.message("reopen"), icon: "ArchiveRestore",
      keywords: ["closed", "restore", "tab", "找回", "恢复"], context: "workspace", onSelect({ workspaceLayout }) { workspaceLayout.open({ panelId: "closed" }); } });
    return () => { command(); panel(); };
  });
  return () => { stop(); screen(); };
}
