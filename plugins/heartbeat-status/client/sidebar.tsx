import type { PluginTheme, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { useHosts, useSettings, useTranslation, useWorkspace, useWorkspaces, type PluginSidebarViewProps, type PluginWorkspaceRowBadgeItemProps, type WorkspaceRef } from "@getpaseo/plugin/client";
import { FlatList, Icon, WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useMemo, useState, useSyncExternalStore } from "react";
import { RunningRing } from "./running-ring";
import { Pressable, Text, View } from "react-native";
import { defaultLayout, layoutSettings, type Layout } from "../shared/layout";
import type { Activity } from "../shared/activity";
import { activityStore } from "./activity-store";
import { messages } from "./messages";

function useActivity(hostId: string, id: string) {
  const read = () => activityStore.hosts.get(hostId)?.rows.get(id);
  return useSyncExternalStore(activityStore.subscribe, read, read);
}

function ActivityBadges({ item, layout }: { item?: Activity; layout: Layout }) {
  const { t } = useTranslation(messages);
  if (!item) return null;
  const count = layout.showActivity && item.count > 0
    ? <WorkspaceRowBadge icon="Bot" tone="info" label={t(item.count === 1 ? "one" : "running", { count: item.count })} />
    : null;
  const heartbeat = layout.showHeartbeat && item.heartbeat
    ? <WorkspaceRowBadge icon="Activity" tone="success" label={t("heartbeat")} />
    : null;
  if (!count || !heartbeat) return count ?? heartbeat;
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0, flexShrink: 1 }}>
    {count}{heartbeat}
  </View>;
}
export function WorkspaceBadge({ host, workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const item = useActivity(host.id, workspaceId);
  const settings = useSettings(layoutSettings);
  return <ActivityBadges item={item} layout={settings.status === "ready" ? settings.values : defaultLayout} />;
}

export function RowContent({ title, details, indicator, activity, theme, layout, time }: {
  title: string; time?: string; details: string[]; indicator: PluginWorkspaceSnapshot["indicator"]; activity?: Activity; theme: PluginTheme; layout: Layout;
}) {
  const { t } = useTranslation(messages);
  const size = layout.fontSize;
  const running = indicator === "running" || !!activity?.count && indicator !== "failed" && indicator !== "needs_input";
  return <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, alignSelf: "stretch" }}>
    <View accessible accessibilityLabel={t(running ? "busy" : indicator)}
      style={{ height: size + layout.lineSpacing, width: 18, alignItems: "center", justifyContent: "center" }}>
      {running ? <RunningRing /> :
        indicator === "needs_input" || indicator === "failed" ? <Icon name="CircleAlert" size={14}
          color={indicator === "failed" ? theme.colors.statusDanger : theme.colors.statusWarning} /> :
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: indicator === "attention" ? theme.colors.statusSuccess : theme.colors.foregroundMuted, opacity: indicator === "attention" ? 1 : 0.45 }} />}
    </View>
    <View style={{ flex: 1, minWidth: 0, gap: layout.lineSpacing / 2 }}>
      <View style={{ flexDirection: "row", gap: 8, alignItems: "baseline" }}>
        <Text numberOfLines={layout.titleLines} style={{ flex: 1, fontSize: size, lineHeight: size + layout.lineSpacing, color: theme.colors.foreground }}>{title}</Text>
        {layout.showLastActivity && time ? <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: Math.max(11, size - 3) }}>{time}</Text> : null}
      </View>
      {details.length ? <Text numberOfLines={1} style={{ fontSize: Math.max(11, size - 2), color: theme.colors.foregroundMuted }}>{details.join(" · ")}</Text> : null}
      <ActivityBadges item={activity} layout={layout} />
    </View>
  </View>;
}
function WorkspaceRow({ target, theme, layout, active, open }: {
  target: WorkspaceRef; theme: PluginTheme; layout: Layout; active: boolean; open(ref: WorkspaceRef): void;
}) {
  const w = useWorkspace(target);
  const activity = useActivity(target.hostId, target.id);
  if (!w) return null;
  const details = [layout.showBranch && w.branch, layout.showPath && w.directory, ...(layout.showLabels ? w.labels : [])].filter((s): s is string => !!s);
  if (layout.showChanges && w.diffStat && (w.diffStat.additions || w.diffStat.deletions))
    details.push("+" + w.diffStat.additions + " −" + w.diffStat.deletions);
  const stamp = w.lastPromptAt ?? w.createdAt;
  const date = stamp && new Date(stamp);
  const time = date && !Number.isNaN(date.getTime()) ? (date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString(undefined, { month: "short", day: "numeric" })) : undefined;
  return <Pressable accessibilityRole="button" accessibilityState={{ selected: active }} onPress={() => open(target)}
    testID={"sessions-workspace-" + target.hostId + ":" + target.id}
    style={({ pressed }) => ({ marginBottom: layout.rowGap, paddingVertical: 6, paddingHorizontal: 9, borderRadius: 6,
      backgroundColor: active || pressed ? theme.colors.surface2 : "transparent" })}>
    {active && <View pointerEvents="none" style={{ position: "absolute", left: 0, top: "20%", bottom: "20%", width: 3,
      borderRadius: 2, backgroundColor: theme.colors.accent }} />}
    <RowContent theme={theme} layout={layout} indicator={w.indicator} title={w.title || w.name} time={time} details={details} activity={activity} />
  </Pressable>;
}

type Entry = { kind: "project"; key: string; title: string } | { kind: "workspace"; key: string; target: WorkspaceRef };
export function Sidebar({ theme, active, navigation, settings }: PluginSidebarViewProps & { settings(): void }) {
  const hosts = useHosts();
  const prefs = useSettings(layoutSettings);
  const layout = prefs.status === "ready" ? prefs.values : defaultLayout;
  const { t } = useTranslation(messages);
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const groups = useWorkspaces({
    where: w => !w.background && !w.archivingAt,
    groupBy: w => ({ key: JSON.stringify([w.hostId, w.projectId]), title: w.projectDisplayName || w.name }),
    orderBy: (a, b) => Number(!!b.pinnedAt) - Number(!!a.pinnedAt) || (layout.order === "name"
      ? (a.title || a.name).localeCompare(b.title || b.name)
      : (b.lastPromptAt ?? b.createdAt ?? "").localeCompare(a.lastPromptAt ?? a.createdAt ?? "")),
  });
  const entries = useMemo(() => {
    const rows: Entry[] = [];
    const multiHost = new Set(groups.map(g => g.items[0]?.hostId)).size > 1;
    for (const group of groups) {
      const hostId = group.items[0]?.hostId;
      const suffix = multiHost && hostId ? " · " + (hosts.find(host => host.serverId === hostId)?.label || hostId) : "";
      rows.push({ kind: "project", key: group.key, title: (group.title || t("project")) + suffix });
      if (!closed.has(group.key)) for (const target of group.items) rows.push({ kind: "workspace", key: JSON.stringify([target.hostId, target.id, "row"]), target });
    }
    return rows;
  }, [groups, hosts, closed, t]);
  return <View style={{ flex: 1, minHeight: 0, paddingHorizontal: 8 }}>
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 6 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{t("title")}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={t("options")} onPress={settings} style={{ padding: 8 }}>
        <Icon name="SlidersHorizontal" size={16} color={theme.colors.foregroundMuted} />
      </Pressable>
    </View>
    <FlatList data={entries} keyExtractor={row => row.key} extraData={[layout, active.workspace]}
      ListEmptyComponent={<Text style={{ color: theme.colors.foregroundMuted, padding: 8 }}>{t("empty")}</Text>}
      renderItem={({ item }) => item.kind === "workspace"
        ? <WorkspaceRow target={item.target} theme={theme} layout={layout} active={active.workspace?.hostId === item.target.hostId && active.workspace.id === item.target.id} open={navigation.openWorkspace} />
        : <Pressable accessibilityRole="button" accessibilityState={{ expanded: !closed.has(item.key) }}
          onPress={() => setClosed(previous => { const next = new Set(previous); if (next.has(item.key)) next.delete(item.key); else next.add(item.key); return next; })}
          style={{ marginTop: layout.groupGap, paddingVertical: 5, paddingHorizontal: 5, flexDirection: "row", gap: 5, alignItems: "center" }}>
          <Icon name={closed.has(item.key) ? "ChevronRight" : "ChevronDown"} size={13} color={theme.colors.foregroundMuted} />
          <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foregroundMuted, fontWeight: "600", fontSize: Math.max(12, layout.fontSize - 1) }}>{item.title}</Text>
        </Pressable>} />
  </View>;
}
