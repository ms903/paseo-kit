import type { PluginTheme } from "@getpaseo/plugin";
import { useAgent, useRpc, useSettings, useTranslation, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { FlatList, Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, Pressable, Text, TextInput, View } from "react-native";
import { historySettings } from "../../shared/recovery/settings";
import { closedAgentsRpc, restoreAgentRpc, type ClosedAgent } from "../../shared/recovery/agents";
import { Divider, kit, radius, tabular } from "../ui-kit";

import { recoveryText } from "./settings-screen";

const REFRESH_MS = 5_000;
// How long to wait for a restored agent to show up as running before giving up on opening its tab.
const OPEN_TIMEOUT_MS = 15_000;

type Navigation = NonNullable<PluginWorkspacePanelProps["navigation"]>;

export function ClosedAgentsPanel(props: PluginWorkspacePanelProps) {
  return <WorkspaceClosedAgents key={JSON.stringify([props.host.id, props.workspaceId])} {...props} />;
}

function WorkspaceClosedAgents({ theme, host, layout, workspaceId, navigation }: PluginWorkspacePanelProps) {
  const { t, locale } = useTranslation(recoveryText);
  const settings = useSettings(historySettings);
  const listClosed = useRpc(closedAgentsRpc);
  const restore = useRpc(restoreAgentRpc);
  const toast = useToast();
  const closed = useQuery({
    queryKey: ["heartbeat-status", "closed-agents", host.id, workspaceId],
    queryFn: () => listClosed({ workspaceId }),
    refetchInterval: REFRESH_MS,
  });
  const [search, setSearch] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const busyRef = typeof useRef === "function" ? useRef<string | null>(null) : useState<{ current: string | null }>({ current: null })[0];

  async function reopen(agent: ClosedAgent) {
    if (busyRef.current || restoring || opening) return;
    busyRef.current = agent.id;
    setRestoring(agent.id);
    let opened = false;
    try {
      await restore({ workspaceId, agentId: agent.id });
      opened = true;
      setOpening(agent.id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      if (!opened) busyRef.current = null;
      setRestoring(null);
      void closed.refetch();
    }
  }

  const k = kit(theme);
  const padding = layout.compact ? 12 : 16;
  const limit = settings.status === "ready" ? Number(settings.values.limit) : 50;
  const agents = closed.data?.agents.slice(0, limit) ?? [];

  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = words.length ? agents.filter(agent => {
    const label = [agent.title ?? t("untitled"), agent.provider, agent.model].join(" ").toLowerCase();
    return words.every(word => label.includes(word));
  }) : agents;

  return (
    <View style={{ flex: 1, backgroundColor: k.c.bg }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: padding, paddingTop: 14, paddingBottom: 10 }}>
        <View style={{ width: 30, height: 30, borderRadius: 9, alignItems: "center", justifyContent: "center",
          backgroundColor: k.tone("accent").soft, borderWidth: 1, borderColor: k.tone("accent").line }}>
          <Icon name="ArchiveRestore" size={15} color={k.tone("accent").fg} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text accessibilityRole="header" numberOfLines={1} style={{ color: k.c.fg, fontSize: 15, lineHeight: 20, fontWeight: "600" }}>{t("heading")}</Text>
          <Text numberOfLines={1} style={{ color: k.c.muted, fontSize: 11, lineHeight: 15 }}>{t("description")}</Text>
        </View>
        {!!agents.length && <View style={{ paddingHorizontal: 8, minHeight: 20, borderRadius: radius.pill, justifyContent: "center", backgroundColor: k.c.well,
          borderWidth: 1, borderColor: k.c.lineSoft }}>
          <Text accessibilityLiveRegion="polite" accessibilityLabel={words.length ? t("matches", { n: matches.length, total: agents.length }) : undefined}
            style={[tabular, { color: k.c.muted, fontSize: 11, fontWeight: "600" }]}>
            {words.length ? `${matches.length} / ${agents.length}` : agents.length}
          </Text>
        </View>}
      </View>
      {!closed.isError && agents.length > 0 && (agents.length > 1 || !!search) && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginHorizontal: padding, marginBottom: 10,
          paddingLeft: 10, borderWidth: 1, borderRadius: radius.md, borderColor: searchFocused ? k.c.accent : k.c.lineSoft,
          backgroundColor: searchFocused ? k.c.raised : k.c.well }}>
          <Icon name="Search" size={14} color={searchFocused ? k.c.accent : k.c.muted} />
          <TextInput accessibilityLabel={t("search")} placeholder={t("search")}
            placeholderTextColor={k.c.faint} autoCapitalize="none" autoCorrect={false} returnKeyType="search"
            value={search} onChangeText={setSearch} onFocus={() => setSearchFocused(true)} onBlur={() => setSearchFocused(false)}
            style={[
              { flex: 1, minWidth: 0, minHeight: layout.compact ? 44 : 34, fontSize: 13, color: k.c.fg },
              Platform?.OS === "web" ? ({ outlineWidth: 0, outlineStyle: "none" } as unknown as Record<string, never>) : undefined,
            ]} />
          {!!search && <Pressable accessibilityRole="button" accessibilityLabel={t("clear")}
            onPress={() => setSearch("")} style={{ width: layout.compact ? 44 : 34, alignSelf: "stretch",
              alignItems: "center", justifyContent: "center" }}>
            <Icon name="CircleX" size={14} color={k.c.muted} />
          </Pressable>}
        </View>
      )}
      {!closed.isError && matches.length > 0 ? <Divider theme={theme} inset={padding} /> : null}
      {closed.isError ? (
        <Empty theme={theme} icon="TriangleAlert" tone="danger" text={String(closed.error)} />
      ) : !closed.data || settings.status === "loading" ? (
        <Empty theme={theme} loading text={t("loading")} />
      ) : agents.length === 0 ? (
        <Empty theme={theme} icon="ArchiveRestore" text={t("empty")} />
      ) : matches.length === 0 ? (
        <Empty theme={theme} icon="SearchX" text={t("noMatch")} />
      ) : (
        <FlatList
          data={matches}
          keyboardShouldPersistTaps="handled"
          keyExtractor={(agent) => agent.id}
          contentContainerStyle={{ paddingHorizontal: Math.max(8, padding - 4), paddingTop: 6, paddingBottom: 24, gap: 4 }}
          renderItem={({ item }) => (
            <AgentRow
              theme={theme}
              compact={layout.compact}
              agent={item}
              locale={locale}
              busy={restoring === item.id || opening === item.id}
              disabled={restoring !== null || opening !== null}
              onReopen={() => void reopen(item)}
            />
          )}
        />
      )}
      {opening ? (
        <OpenWhenRunning
          key={opening}
          agentId={opening}
          hostId={host.id}
          navigation={navigation}
          onDone={(opened) => {
            busyRef.current = null;
            setOpening(null);
            if (!opened) toast.show(t("restored"), { variant: "success" });
          }}
        />
      ) : null}
    </View>
  );
}

/**
 * Opens the restored agent's tab once the app sees it running. Opening it while the app still
 * holds the agent as archived would let the workspace close the tab again right away.
 */
function OpenWhenRunning({
  agentId,
  hostId,
  navigation,
  onDone,
}: {
  agentId: string;
  hostId: string;
  navigation: Navigation | undefined;
  onDone(opened: boolean): void;
}) {
  const status = useAgent(agentId, (agent) => agent.status);
  // The parent passes a fresh callback on every render; the timeout must not restart with it.
  const done = useRef(onDone);
  done.current = onDone;

  useEffect(() => {
    const timer = setTimeout(() => done.current(false), OPEN_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!navigation) {
      done.current(false);
    } else if (status && status !== "closed") {
      try {
        navigation.openAgent({ agentId, serverId: hostId });
      } catch {
        done.current(false);
        return;
      }
      done.current(true);
    }
  }, [status, navigation, agentId, hostId]);
  return null;
}

function AgentRow({
  theme,
  compact,
  agent,
  locale,
  busy,
  disabled,
  onReopen,
}: {
  theme: PluginTheme;
  compact: boolean;
  agent: ClosedAgent;
  locale: string;
  busy: boolean;
  disabled: boolean;
  onReopen(): void;
}) {
  const { t } = useTranslation(recoveryText);
  const k = kit(theme);
  const model = agent.model ? `${agent.provider} · ${agent.model}` : agent.provider;
  const closedAt = Date.parse(agent.archivedAt);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("openAgent", { name: agent.title ?? t("untitled") })}
      accessibilityState={{ disabled: busy || disabled, busy }}
      disabled={busy || disabled}
      onPress={onReopen}
      style={(state) => {
        const hovered = !!(state as { hovered?: boolean }).hovered;
        return {
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          paddingHorizontal: compact ? 10 : 12,
          minHeight: compact ? 56 : 52, paddingVertical: 8, borderRadius: radius.md,
          opacity: disabled && !busy ? 0.5 : 1,
          backgroundColor: state.pressed ? k.c.press : hovered ? k.c.hover : "transparent",
        };
      }}
    >
      <View style={{ width: 32, height: 32, borderRadius: 9, alignItems: "center", justifyContent: "center",
        backgroundColor: k.c.well, borderWidth: 1, borderColor: k.c.lineSoft }}>
        <Icon name="Bot" size={16} color={k.c.muted} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={{ color: k.c.fg, fontSize: 13, lineHeight: 18, fontWeight: "500" }}>
          {agent.title ?? t("untitled")}
        </Text>
        <Text numberOfLines={1} style={[tabular, { color: k.c.muted, fontSize: 11, lineHeight: 15 }]}>
          {t("closedAt", { time: Number.isFinite(closedAt) ? formatAgo(closedAt, Date.now(), locale) : agent.archivedAt })}
          <Text style={{ color: k.c.faint }}>{"  ·  "}</Text>
          {model}
        </Text>
      </View>
      {busy ? (
        <ActivityIndicator size="small" color={k.c.accent} />
      ) : (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            minHeight: 26,
            paddingHorizontal: compact ? 7 : 9,
            borderRadius: radius.pill,
            backgroundColor: k.tone("accent").soft,
          }}
        >
          <Icon name="RotateCcw" size={13} color={k.tone("accent").fg} />
          {compact ? null : <Text style={{ color: k.tone("accent").fg, fontSize: 12, fontWeight: "600" }}>{t("open")}</Text>}
        </View>
      )}
    </Pressable>
  );
}

function Empty({ theme, text, icon, loading, tone }: { theme: PluginTheme; text: string; icon?: string; loading?: boolean; tone?: "danger" }) {
  const k = kit(theme);
  const color = tone ? k.tone(tone).fg : k.c.muted;
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 10, padding: 32 }}>
      {loading ? <ActivityIndicator color={k.c.muted} /> : null}
      {icon ? <View style={{ width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center",
        backgroundColor: tone ? k.tone(tone).soft : k.c.well, borderWidth: 1, borderColor: tone ? k.tone(tone).line : k.c.lineSoft }}>
        <Icon name={icon} size={18} color={color} />
      </View> : null}
      <Text selectable style={{ color: tone ? color : k.c.muted, fontSize: 13, lineHeight: 19, textAlign: "center", maxWidth: 360 }}>
        {text}
      </Text>
    </View>
  );
}

function formatAgo(timeMs: number, now = Date.now(), locale = "en"): string {
  const seconds = Math.max(0, Math.round((now - timeMs) / 1000));
  const zh = locale.startsWith("zh");
  if (seconds < 60) return zh ? "刚刚" : "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return zh ? `${minutes} 分钟前` : `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return zh ? `${hours} 小时前` : `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return zh ? `${days} 天前` : `${days}d ago`;
  return new Date(timeMs).toLocaleDateString(locale);
}

