import type { PluginClientContext } from "@getpaseo/plugin/client";
import { messages } from "./client/messages";
import { ColabSettingsScreen } from "./client/settings";
import { ColabStatusLine } from "./client/status";

export default function contribute(client: PluginClientContext) {
  const removeFooter = client.addSidebarFooterItem({ id: "colab-status", title: messages.message("title"), Component: ColabStatusLine });
  const removeSettings = client.addSettingsScreen({ id: "settings", title: messages.message("title"), icon: "Link2", Component: ColabSettingsScreen });
  return () => {
    removeSettings();
    removeFooter();
  };
}
