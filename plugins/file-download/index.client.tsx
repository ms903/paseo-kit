import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { createHostCheck, downloadFile, downloadFocusedFile } from "./client/downloads";
import { message, translateClient } from "./client/messages";
import { createHistoryPanel } from "./client/history-panel";
import { DownloadSettingsScreen } from "./client/settings-screen";
import { watchSaveShortcut } from "./client/shortcut-settings";
import { NoticeHost } from "./client/notice-host";
import { isWeb, listenForSaveShortcut, readFocusedTab } from "./client/web";

export default function contribute(client: PluginClientContext): PluginCleanup {
  client.addSettingsScreen({ id: "downloads", title: message("downloads"), icon: "Download", Component: DownloadSettingsScreen });

  if (isWeb) client.addCommandCenterItem({
    id: "download-current-file",
    title: message("download"),
    icon: "Download",
    keywords: ["download", "save", "file", "export", "下载", "保存"],
    context: "workspace",
    onSelect({ workspace, rpc }) {
      const focused = readFocusedTab();
      // Paseo shows a thrown error as a toast.
      if (!focused?.filePath || focused.workspaceId !== workspace.id ||
          (workspace.hostId && focused.serverId !== workspace.hostId)) {
        throw new Error(translateClient(client, "notAFile"));
      }
      void downloadFile(rpc, workspace.id, focused.filePath);
    },
  });
  client.addCommandCenterItem({
    id: "open-downloads",
    title: message("open"),
    icon: "FolderDown",
    keywords: ["download", "history", "files", "下载", "记录"],
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel("downloads");
    },
  });
  client.addWorkspacePanel({
    id: "downloads",
    title: message("downloads"),
    icon: "FolderDown",
    context: "workspace",
    locations: ["workspace", "explorer"],
    Component: createHistoryPanel(client.rpc),
  });
  client.addSidebarFooterItem({ id: "notices", title: message("notices"), Component: NoticeHost });

  // Paseo removes registered UI on unload. Only web has a shortcut listener to release.
  if (!isWeb) return () => {};
  const ownsServer = createHostCheck(client.rpc);
  return watchSaveShortcut(client, () => listenForSaveShortcut((event) => {
    if (downloadFocusedFile(client.rpc, ownsServer)) event.preventDefault();
  }));
}
