import type { PluginClientContext, PluginScreenProps } from "@getpaseo/plugin/client";
import { registerHostPeer } from "./client/host-peers";
import { openTokenUsageTitle, tokenUsageTitle } from "./client/messages";
import { requestRecordsTitle } from "./client/request-messages";
import { UsageScreen } from "./client/screen";
import { contributeSessionPills } from "./client/session";
import { UsageSettings } from "./client/settings";
import { UsageSidebarItem } from "./client/sidebar";

export default function contribute(client: PluginClientContext) {
  const Screen = (props: PluginScreenProps) => (
    <UsageScreen {...props} onOpenSettings={() => client.openSettings?.("display")} />
  );
  client.addScreen({ id: "usage", title: tokenUsageTitle, Component: Screen });
  client.addSettingsScreen({ id: "display", title: tokenUsageTitle, icon: "Gauge", Component: UsageSettings });
  client.addSidebarFooterItem({
    id: "usage-today",
    title: tokenUsageTitle,
    Component: UsageSidebarItem,
  });
  client.addCommandCenterItem({
    id: "open-requests",
    title: requestRecordsTitle,
    icon: "List",
    keywords: ["requests", "cache", "latency", "codex", "grok", "antigravity", "请求记录", "缓存", "延迟"],
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: "usage", params: { view: "requests" } });
    },
  });
  client.addCommandCenterItem({
    id: "open-usage",
    title: openTokenUsageTitle,
    icon: "Coins",
    keywords: ["ccusage", "tokens", "cost", "spend", "用量", "费用", "开销"],
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: "usage" });
    },
  });
  const stopPills = contributeSessionPills(client);
  const unregister = registerHostPeer(client);
  return () => {
    unregister();
    stopPills();
  };
}
