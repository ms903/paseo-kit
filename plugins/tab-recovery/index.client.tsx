import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ClosedAgentsPanel } from "./client/closed-panel";
import { message } from "./client/messages";
import { HistorySettingsScreen } from "./client/settings-screen";

export default function contribute(client: PluginClientContext) {
  client.addSettingsScreen({ id: "history", title: message("heading"), icon: "History", Component: HistorySettingsScreen });
  client.addWorkspacePanel({
    id: "closed",
    title: message("heading"),
    icon: "ArchiveRestore",
    locations: ["workspace", "explorer"],
    Component: ClosedAgentsPanel,
  });
  client.addCommandCenterItem({
    id: "reopen-closed-agent",
    title: message("reopen"),
    icon: "ArchiveRestore",
    keywords: ["closed", "archived", "restore", "undo", "tab", "unarchive", "找回", "恢复"],
    context: "workspace",
    onSelect({ workspaceLayout }) {
      workspaceLayout.open({ panelId: "closed" });
    },
  });
  return () => {};
}
