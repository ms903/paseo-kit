import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { downloadFocusedFile, notify } from "./client/downloads";
import { message, translateClient } from "./client/messages";
import { createHistoryPanel } from "./client/history-panel";
import { DownloadSettingsScreen } from "./client/settings-screen";
import { watchSaveShortcut } from "./client/shortcut-settings";
import { NoticeHost } from "./client/notice-host";
import { isCommandCenterFocused, isEditableElementFocused, isWeb } from "./client/web";

const DOWNLOAD_ACTION_ID = "download-current-file";

export default function contribute(client: PluginClientContext): PluginCleanup {
  const cleanups: PluginCleanup[] = [];

  cleanups.push(
    client.addSettingsScreen({ id: "downloads", title: message("downloads"), icon: "Download", Component: DownloadSettingsScreen }),
  );

  if (isWeb) {
    cleanups.push(
      client.addAction({
        id: DOWNLOAD_ACTION_ID,
        title: message("download"),
        icon: "Download",
        context: "workspace",
        run({ workspace, workspaceLayout, rpc }) {
          const fromCommandCenter = isCommandCenterFocused();
          if (!fromCommandCenter && isEditableElementFocused()) {
            return { handled: false } as unknown as void;
          }
          if (downloadFocusedFile(rpc, workspace.id, workspaceLayout)) return;
          if (fromCommandCenter) {
            notify({ message: translateClient(client, "notAFile"), variant: "info" });
            return;
          }
          return { handled: false } as unknown as void;
        },
      }),
    );
    cleanups.push(
      client.addCommandCenterItem({
        id: DOWNLOAD_ACTION_ID,
        action: DOWNLOAD_ACTION_ID,
        keywords: ["download", "save", "file", "export", "下载", "保存"],
      }),
    );
  }

  cleanups.push(
    client.addCommandCenterItem({
      id: "open-downloads",
      title: message("open"),
      icon: "FolderDown",
      keywords: ["download", "history", "files", "下载", "记录"],
      context: "workspace",
      onSelect({ workspaceLayout }) {
        workspaceLayout.open({ panelId: "downloads" });
      },
    }),
  );

  cleanups.push(
    client.addWorkspacePanel({
      id: "downloads",
      title: message("downloads"),
      icon: "FolderDown",
      locations: ["workspace", "explorer"],
      Component: createHistoryPanel(client.rpc),
    }),
  );

  cleanups.push(
    client.addSidebarFooterItem({ id: "notices", title: message("notices"), Component: NoticeHost }),
  );

  if (isWeb) {
    cleanups.push(
      watchSaveShortcut(client, () =>
        client.addKeybinding({
          action: DOWNLOAD_ACTION_ID,
          combo: "Mod+S",
        }),
      ),
    );
  }

  return () => {
    for (const stop of [...cleanups].reverse()) {
      void stop?.();
    }
  };
}
