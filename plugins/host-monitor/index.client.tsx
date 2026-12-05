import type { PluginClientContext } from "@getpaseo/plugin/client";
import { MonitorSettingsScreen } from "./client/settings-screen";
import { settingsTitle, statusTitle } from "./client/messages";
import { HOST_MONITOR_SCREEN_ID, HostMonitorScreen, HostStatusItem } from "./client/sidebar";

export default function contribute(client: PluginClientContext) {
  client.addSettingsScreen({ id: "settings", title: settingsTitle, icon: "Activity", Component: MonitorSettingsScreen });
  client.addScreen({ id: HOST_MONITOR_SCREEN_ID, title: settingsTitle, Component: HostMonitorScreen });
  client.addSidebarFooterItem({ id: "host-status", title: statusTitle, Component: HostStatusItem });
  return () => {};
}
