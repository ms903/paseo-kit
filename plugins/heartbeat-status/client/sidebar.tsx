import type { PluginTheme, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { useHosts, useSettings, useTranslation, useWorkspace, useWorkspaces, type PluginSidebarViewProps, type PluginWorkspaceRowBadgeItemProps, type WorkspaceRef } from "@getpaseo/plugin/client";
import { FlatList, Icon, ProjectIcon, WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useMemo, useState, useSyncExternalStore } from "react";
import { RunningRing } from "./running-ring";
import { Pressable, Text, View } from "react-native";
import { defaultLayout, layoutSettings, type Layout } from "../shared/layout";
import type { Activity } from "../shared/activity";
import { activityStore } from "./activity-store";
import { messages } from "./messages";
import { EmptyState, IconButton, kit, mix, motion, radius, tabular, type PressState } from "./ui-kit";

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

export function RowContent({ title, details, indicator, activity, theme, layout, time, changes }: {
  title: string; time?: string; details: string[]; indicator: PluginWorkspaceSnapshot["indicator"]; activity?: Activity; theme: PluginTheme; layout: Layout;
  changes?: { additions: number; deletions: number } | null;
}) {
  const { t } = useTranslation(messages);
  const k = kit(theme);
  const size = layout.fontSize;
  const line = size + layout.lineSpacing;
  const meta = Math.max(11, size - 3);
  const running = indicator === "running" || !!activity?.count && indicator !== "failed" && indicator !== "needs_input";
  const alert = indicator === "needs_input" || indicator === "failed";
  const waiting = !running && indicator === "waiting";
  const statusKey = running ? "busy" : indicator;
  return <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, alignSelf: "stretch" }}>
    <View accessible accessibilityLabel={t(statusKey)}
      style={{ height: line, width: 16, alignItems: "center", justifyContent: "center" }}>
      {running ? <RunningRing /> :
        alert ? <Icon name="CircleAlert" size={14} color={indicator === "failed" ? theme.colors.statusDanger : theme.colors.statusWarning} /> :
        waiting ? <Icon name="Clock" size={13} color={theme.colors.accent} /> :
        <View style={{ width: 6, height: 6, borderRadius: 3,
          backgroundColor: indicator === "attention" ? theme.colors.statusSuccess : mix(k.c.muted, k.c.raised, 0.45) }} />}
    </View>
    <View style={{ flex: 1, minWidth: 0, gap: layout.lineSpacing / 2 }}>
      <View style={{ flexDirection: "row", gap: 8, alignItems: "baseline" }}>
        <Text numberOfLines={layout.titleLines} style={{ flex: 1, fontSize: size, lineHeight: line, letterSpacing: size >= 16 ? -0.2 : 0,
          fontWeight: alert ? "600" : "400", color: k.c.fg }}>{title}</Text>
        {layout.showLastActivity && time ? <Text numberOfLines={1} style={[tabular, { color: k.c.faint, fontSize: meta }]}>{time}</Text> : null}
      </View>
      {details.length || changes ? <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
        {details.length ? <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: Math.max(11, size - 2), color: k.c.muted }}>{details.join(" · ")}</Text> : null}
        {changes ? <Text numberOfLines={1} style={[tabular, { fontSize: meta, fontWeight: "500" }]}>
          <Text style={{ color: k.tone("success").fg }}>+{changes.additions}</Text>
          <Text style={{ color: k.c.faint }}> </Text>
          <Text style={{ color: k.tone("danger").fg }}>−{changes.deletions}</Text>
        </Text> : null}
      </View> : null}
      <ActivityBadges item={activity} layout={layout} />
    </View>
  </View>;
}

export function formatRowTime(stamp: string | null | undefined): string | undefined {
  const date = stamp ? new Date(stamp) : null;
  if (!date || Number.isNaN(date.getTime())) return undefined;
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function WorkspaceRow({ target, theme, layout, active, open }: {
  target: WorkspaceRef; theme: PluginTheme; layout: Layout; active: boolean; open(ref: WorkspaceRef): void;
}) {
  const w = useWorkspace(target);
  const activity = useActivity(target.hostId, target.id);
  if (!w) return null;
  const k = kit(theme);
  const details = [layout.showBranch && w.branch, layout.showPath && w.directory, ...(layout.showLabels ? w.labels : [])].filter((s): s is string => !!s);
  const changes = layout.showChanges && w.diffStat && (w.diffStat.additions || w.diffStat.deletions) ? w.diffStat : null;
  return <Pressable accessibilityRole="button" accessibilityState={{ selected: active }} onPress={() => open(target)}
    testID={"sessions-workspace-" + target.hostId + ":" + target.id}
    style={({ hovered, pressed }: PressState) => [{ marginBottom: layout.rowGap, paddingVertical: 7, paddingLeft: 10, paddingRight: 10, borderRadius: radius.md,
      backgroundColor: active ? k.c.overlay : pressed ? k.c.press : hovered ? k.c.hover : "transparent" }, motion()]}>
    {active && <View pointerEvents="none" style={{ position: "absolute", left: 2, top: 7, bottom: 7, width: 2.5,
      borderRadius: 1.5, backgroundColor: k.c.accent }} />}
    <RowContent theme={theme} layout={layout} indicator={w.indicator} title={w.title || w.name}
      time={formatRowTime(w.lastPromptAt ?? w.createdAt)} details={details} changes={changes} activity={activity} />
  </Pressable>;
}

/** Primitive snapshot of workspaces with running subagents so project headers re-render on change. */
function useBusySignature() {
  const read = () => {
    let out = "|";
    for (const [hostId, host] of activityStore.hosts) for (const [id, row] of host.rows) if (row.count > 0) out += hostId + ":" + id + "|";
    return out;
  };
  return useSyncExternalStore(activityStore.subscribe, read, read);
}

type Entry = { kind: "project"; key: string; title: string; count: number; busy: number; sample?: WorkspaceRef } | { kind: "workspace"; key: string; target: WorkspaceRef };

function ProjectHeaderIcon({ sample, title }: { sample: WorkspaceRef; title: string }) {
  const workspace = useWorkspace(sample);
  if (!workspace?.project || !ProjectIcon) return null;
  return <ProjectIcon project={workspace.project} size={14} displayName={workspace.projectDisplayName || title} />;
}

function ProjectHeader({ theme, item, closed, layout, onToggle }: {
  theme: PluginTheme; item: Extract<Entry, { kind: "project" }>; closed: boolean; layout: Layout; onToggle(): void;
}) {
  const k = kit(theme);
  return <Pressable accessibilityRole="button" accessibilityState={{ expanded: !closed }} onPress={onToggle}
    style={({ hovered }: PressState) => [{ marginTop: layout.groupGap, marginBottom: 3, minHeight: 28, paddingVertical: 5, paddingHorizontal: 8,
      flexDirection: "row", gap: 6, alignItems: "center", borderRadius: radius.sm, backgroundColor: hovered ? k.c.hover : "transparent" }, motion()]}>
    <Icon name={closed ? "ChevronRight" : "ChevronDown"} size={12} color={k.c.faint} />
    {item.sample ? <ProjectHeaderIcon sample={item.sample} title={item.title} /> : null}
    <Text numberOfLines={1} style={{ flex: 1, color: k.c.muted, fontWeight: "600", letterSpacing: 0.1, fontSize: Math.max(12, layout.fontSize - 2) }}>{item.title}</Text>
    {item.busy > 0 ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: k.c.accent }} /> : null}
    <Text style={[tabular, { color: k.c.faint, fontSize: 11, minWidth: 14, textAlign: "right" }]}>{item.count}</Text>
  </Pressable>;
}

export function Sidebar({ theme, active, navigation, settings }: PluginSidebarViewProps & { settings(): void }) {
  const hosts = useHosts();
  const prefs = useSettings(layoutSettings);
  const layout = prefs.status === "ready" ? prefs.values : defaultLayout;
  const { t } = useTranslation(messages);
  const k = kit(theme);
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const busySignature = useBusySignature();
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
      const busy = group.items.filter(target => busySignature.includes("|" + target.hostId + ":" + target.id + "|")).length;
      rows.push({ kind: "project", key: group.key, title: (group.title || t("project")) + suffix, count: group.items.length, busy, sample: group.items[0] });
      if (!closed.has(group.key)) for (const target of group.items) rows.push({ kind: "workspace", key: JSON.stringify([target.hostId, target.id, "row"]), target });
    }
    return rows;
  }, [groups, hosts, closed, t, busySignature]);
  const total = groups.reduce((sum, group) => sum + group.items.length, 0);
  const toggle = (key: string) => setClosed(previous => { const next = new Set(previous); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  return <View style={{ flex: 1, minHeight: 0, paddingHorizontal: 8 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 8, paddingRight: 2, paddingTop: 2, minHeight: 36 }}>
      <Text numberOfLines={1} style={{ color: k.c.muted, fontSize: 12, fontWeight: "600", letterSpacing: 0.2 }}>{t("title")}</Text>
      {total > 0 ? <Text style={[tabular, { color: k.c.faint, fontSize: 11 }]}>{total}</Text> : null}
      <View style={{ flex: 1 }} />
      <IconButton theme={theme} icon="SlidersHorizontal" label={t("options")} onPress={settings} size={28} />
    </View>
    <FlatList data={entries} keyExtractor={row => row.key} extraData={[layout, active.workspace, theme]}
      ListEmptyComponent={<EmptyState theme={theme} compact icon="FolderOpen" title={t("empty")} />}
      renderItem={({ item }) => item.kind === "workspace"
        ? <WorkspaceRow target={item.target} theme={theme} layout={layout} active={active.workspace?.hostId === item.target.hostId && active.workspace.id === item.target.id} open={navigation.openWorkspace} />
        : <ProjectHeader theme={theme} item={item} layout={layout} closed={closed.has(item.key)} onToggle={() => toggle(item.key)} />} />
  </View>;
}
