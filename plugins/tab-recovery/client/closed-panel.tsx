import type { PluginTheme } from "@getpaseo/plugin";
import { useAgent, useRpc, useSettings, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { FlatList, Icon, useToast } from "@getpaseo/plugin/client/react-native";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, Pressable, Text, TextInput, View } from "react-native";
import { closedAgentsRpc, restoreAgentRpc, type ClosedAgent } from "../shared/agents";
import { historySettings } from "../shared/settings";
import { useRecoveryText } from "./messages";

const REFRESH_MS = 5_000;
// How long to wait for a restored agent to show up as running before giving up on opening its tab.
const OPEN_TIMEOUT_MS = 15_000;

type Navigation = NonNullable<PluginWorkspacePanelProps["navigation"]>;

export function ClosedAgentsPanel(props: PluginWorkspacePanelProps) {
  return <WorkspaceClosedAgents key={JSON.stringify([props.host.id, props.workspaceId])} {...props} />;
}

function WorkspaceClosedAgents({ theme, host, layout, workspaceId, navigation }: PluginWorkspacePanelProps) {
  const { t } = useRecoveryText();
  const settings = useSettings(historySettings);
  const listClosed = useRpc(closedAgentsRpc);
  const restore = useRpc(restoreAgentRpc);
  const toast = useToast();
  const closed = useQuery({
    queryKey: ["tab-recovery", "closed-agents", host.id, workspaceId],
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

  const padding = layout.compact ? 12 : 16;
  const muted = theme.colors.foregroundMuted;
  const limit = settings.status === "ready" ? Number(settings.values.limit) : 50;
  const agents = closed.data?.agents.slice(0, limit) ?? [];

  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = words.length ? agents.filter((agent) => {
    const label = [agent.title ?? t("untitled"), agent.provider, agent.model].join(" ").toLowerCase();
    return words.every((word) => label.includes(word));
  }) : agents;

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: padding, paddingVertical: 12 }}>
        <Text accessibilityRole="header" style={{ color: theme.colors.foreground, fontSize: 17, fontWeight: "600" }}>{t("heading")}</Text>
        {!!agents.length && (
          <Text
            accessibilityLiveRegion="polite"
            accessibilityLabel={words.length ? t("matches", { n: matches.length, total: agents.length }) : undefined}
            style={{ color: muted, fontSize: 12, fontVariant: ["tabular-nums"] }}
          >
            {words.length ? `${matches.length} / ${agents.length}` : agents.length}
          </Text>
        )}
      </View>
      {!closed.isError && agents.length > 0 && (agents.length > 1 || !!search) && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginHorizontal: padding, marginBottom: 8,
          paddingLeft: 10, borderWidth: 1, borderRadius: 8, borderColor: searchFocused ? theme.colors.accent : theme.colors.border, backgroundColor: theme.colors.surface1 }}>
          <Icon name="Search" size={15} color={muted} />
          <TextInput accessibilityLabel={t("search")} placeholder={t("search")}
            placeholderTextColor={muted} autoCapitalize="none" autoCorrect={false} returnKeyType="search"
            value={search} onChangeText={setSearch} onFocus={() => setSearchFocused(true)} onBlur={() => setSearchFocused(false)}
            style={[
              { flex: 1, minWidth: 0, minHeight: layout.compact ? 44 : 36, fontSize: 14, color: theme.colors.foreground },
              Platform?.OS === "web" ? ({ outlineWidth: 0, outlineStyle: "none" } as unknown as Record<string, never>) : undefined,
            ]} />
          {!!search && <Pressable accessibilityRole="button" accessibilityLabel={t("clear")}
            onPress={() => setSearch("")} style={{ width: layout.compact ? 44 : 36, alignSelf: "stretch",
              alignItems: "center", justifyContent: "center" }}>
            <Icon name="X" size={15} color={muted} />
          </Pressable>}
        </View>
      )}
      {closed.isError ? (
        <Empty theme={theme} icon="TriangleAlert" text={String(closed.error)} />
      ) : !closed.data || settings.status === "loading" ? (
        <Empty theme={theme} loading text={t("loading")} />
      ) : agents.length === 0 ? (
        <Empty theme={theme} icon="ArchiveRestore" text={t("empty")} />
      ) : matches.length === 0 ? (
        <Empty theme={theme} icon="Search" text={t("noMatch")} />
      ) : (
        <FlatList
          data={matches}
          keyboardShouldPersistTaps="handled"
          keyExtractor={(agent) => agent.id}
          contentContainerStyle={{ paddingHorizontal: 6, paddingBottom: 24 }}
          renderItem={({ item }) => (
            <AgentRow
              theme={theme}
              compact={layout.compact}
              agent={item}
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
  busy,
  disabled,
  onReopen,
}: {
  theme: PluginTheme;
  compact: boolean;
  agent: ClosedAgent;
  busy: boolean;
  disabled: boolean;
  onReopen(): void;
}) {
  const { locale, t } = useRecoveryText();
  const muted = theme.colors.foregroundMuted;
  const model = agent.model ? `${agent.provider} · ${agent.model}` : agent.provider;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("openAgent", { name: agent.title ?? t("untitled") })}
      accessibilityState={{ disabled: busy || disabled, busy }}
      disabled={busy || disabled}
      onPress={onReopen}
      style={(state) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingHorizontal: compact ? 12 : 16,
        minHeight: 52,
        paddingVertical: 8,
        borderRadius: 8,
        opacity: disabled ? 0.5 : 1,
        backgroundColor:
          (state as { hovered?: boolean }).hovered || state.pressed ? theme.colors.surface1 : "transparent",
      })}
    >
      <View style={{ width: 32, height: 32, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.surface2 }}>
        <Icon name="Bot" size={17} color={muted} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "500" }}>
          {agent.title ?? t("untitled")}
        </Text>
        <Text numberOfLines={1} style={{ color: muted, fontSize: 11 }}>
          {t("closedAt", { time: formatAgo(Date.parse(agent.archivedAt), Date.now(), locale) })} · {model}
        </Text>
      </View>
      {busy ? (
        <ActivityIndicator size="small" color={muted} />
      ) : (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: 6,
          }}
        >
          <Icon name="RotateCcw" size={15} color={theme.colors.accent} />
          {compact ? null : <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>{t("open")}</Text>}
        </View>
      )}
    </Pressable>
  );
}

function Empty({ theme, text, icon, loading }: { theme: PluginTheme; text: string; icon?: string; loading?: boolean }) {
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 10, padding: 32 }}>
      {loading ? <ActivityIndicator color={theme.colors.foregroundMuted} /> : null}
      {icon ? <Icon name={icon} size={24} color={theme.colors.foregroundMuted} /> : null}
      <Text selectable style={{ color: theme.colors.foregroundMuted, textAlign: "center", maxWidth: 360 }}>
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
