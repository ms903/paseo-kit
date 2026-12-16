import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { EMPTY_USAGE, type Usage } from "../shared/usage";
import type { FleetHost, FleetScope } from "./host-peers";
import { formatPercent, formatTokens, formatUsageCost } from "./format";
import { useUsageMessages } from "./messages";
import { FONT, UsageAmounts, UsageTableHeader, usageColumns } from "./summary";
import { Badge, Dot, font, kit, mix, motion, Notice, radius, tabular, type PressState } from "./ui-kit";

export interface FleetHostUsageEntry {
  hostId: string;
  hostLabel: string;
  today?: Usage;
  selected?: Usage;
  selectedAvailable?: boolean;
  todayTokens?: number;
  status: string;
  refreshing: boolean;
  refreshError: string | null;
}

export function HostScopeBar({
  theme,
  hosts,
  readyCount,
  totalCount,
  failedHostIds,
  scope,
  onChange,
  compact = false,
  dense = false,
}: {
  theme: PluginTheme;
  hosts: readonly FleetHost[];
  readyCount: number;
  totalCount: number;
  failedHostIds?: ReadonlySet<string> | readonly string[];
  scope: FleetScope;
  onChange(scope: FleetScope): void;
  compact?: boolean;
  dense?: boolean;
}) {
  const { t } = useUsageMessages();
  if (totalCount <= 1) return null;
  const k = kit(theme);
  const failedSet = failedHostIds
    ? (failedHostIds instanceof Set ? failedHostIds : new Set(failedHostIds))
    : undefined;
  const partial = readyCount < totalCount;
  const pillHeight = dense ? 26 : compact ? 34 : 30;
  const statusLabel = (status: FleetHost["status"]) =>
    status === "offline" ? t("hostStatusOffline") : status === "unready" ? t("hostStatusUnready") : t("hostStatusReady");

  return (
    <View
      testID="ccusage-host-scope-bar"
      accessibilityRole="tablist"
      accessibilityLabel={t("hostScopeLabel")}
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: dense ? 5 : 6,
      }}
    >
      <Pressable
        testID="ccusage-host-scope-all"
        accessibilityRole="tab"
        accessibilityState={{ selected: scope === "all" }}
        accessibilityLabel={`${t("allHosts")}, ${t(dense ? "hostsOnlineBadge" : "hostsAggregatedBadge", { ready: readyCount, total: totalCount })}`}
        onPress={() => onChange("all")}
        style={({ hovered, pressed }: PressState) => [
          {
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            minHeight: pillHeight,
            paddingHorizontal: dense ? 9 : 11,
            borderRadius: radius.pill,
            borderWidth: 1,
            borderColor: scope === "all" ? k.tone("accent").line : dense ? "transparent" : k.c.lineSoft,
            backgroundColor: scope === "all"
              ? k.tone("accent").soft
              : pressed
                ? k.c.press
                : hovered
                  ? k.c.hover
                  : dense
                    ? k.c.inset
                    : k.c.raised,
          },
          motion(),
        ]}
      >
        <Icon name="Layers" size={dense ? 11 : 12} color={scope === "all" ? k.tone("accent").fg : k.c.muted} />
        <Text
          numberOfLines={1}
          style={[
            dense ? font.caption : font.small,
            { fontWeight: scope === "all" ? "600" : "500", color: scope === "all" ? k.tone("accent").fg : k.c.fg },
          ]}
        >
          {t("allHosts")}
        </Text>
      </Pressable>

      {hosts.map((entry) => {
        const selected = scope === entry.serverId;
        const hasQueryError = entry.status === "ready" && Boolean(failedSet?.has(entry.serverId));
        const entryStatusText = hasQueryError ? t("hostStatusError") : statusLabel(entry.status);
        const dotTone = hasQueryError
          ? "warning"
          : entry.status === "ready"
            ? "success"
            : entry.status === "unready"
              ? "warning"
              : "neutral";
        const dim = entry.status !== "ready" && !selected;
        return (
          <Pressable
            key={entry.serverId}
            testID={`ccusage-host-scope-${entry.serverId}`}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={`${entry.label} · ${entryStatusText}`}
            onPress={() => onChange(selected ? "all" : entry.serverId)}
            style={({ hovered, pressed }: PressState) => [
              {
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                minHeight: pillHeight,
                paddingHorizontal: dense ? 8 : 11,
                borderRadius: radius.pill,
                borderWidth: 1,
                opacity: dim ? 0.72 : 1,
                borderColor: selected
                  ? k.tone("accent").line
                  : entry.status === "unready" || hasQueryError
                    ? k.tone("warning").line
                    : dense
                      ? "transparent"
                      : k.c.lineSoft,
                backgroundColor: selected
                  ? k.tone("accent").soft
                  : pressed
                    ? k.c.press
                    : hovered
                      ? k.c.hover
                      : dense
                        ? k.c.inset
                        : k.c.raised,
              },
              motion(),
            ]}
          >
            <Dot
              theme={theme}
              size={6}
              tone={dotTone}
              color={entry.status === "offline" ? k.c.faint : undefined}
            />
            <Text
              numberOfLines={1}
              style={[
                dense ? font.caption : font.small,
                {
                  maxWidth: dense ? 110 : 160,
                  fontWeight: selected ? "600" : "500",
                  color: selected ? k.tone("accent").fg : entry.status === "offline" ? k.c.muted : k.c.fg,
                },
              ]}
            >
              {entry.label}
            </Text>
            {!dense && (entry.status !== "ready" || hasQueryError) ? (
              <Text style={[font.caption, { color: entry.status === "unready" || hasQueryError ? k.tone("warning").fg : k.c.faint }]}>
                · {entryStatusText}
              </Text>
            ) : null}
          </Pressable>
        );
      })}

      <View style={{ flex: 1 }} />
      <Badge
        theme={theme}
        testID="ccusage-host-coverage-badge"
        size={dense ? "xs" : "sm"}
        dot
        tone={partial ? "warning" : "success"}
        label={t(dense ? "hostsOnlineBadge" : "hostsAggregatedBadge", { ready: readyCount, total: totalCount })}
      />
    </View>
  );
}

export function HostUnavailableNotice({ theme, host }: { theme: PluginTheme; host: FleetHost }) {
  const { t } = useUsageMessages();
  return (
    <Notice
      theme={theme}
      testID="ccusage-host-unavailable"
      tone={host.status === "unready" ? "warning" : "neutral"}
      icon={host.status === "offline" ? "WifiOff" : "Hourglass"}
      title={t("hostUnavailableTitle")}
      body={t(host.status === "offline" ? "hostUnavailableOfflineBody" : "hostUnavailableUnreadyBody", { host: host.label })}
    />
  );
}

export function HostBreakdown({
  theme,
  entries,
  dense = false,
  compact = false,
  onSelectHost,
}: {
  theme: PluginTheme;
  entries: readonly FleetHostUsageEntry[];
  dense?: boolean;
  compact?: boolean;
  onSelectHost?(hostId: string): void;
}) {
  const { t } = useUsageMessages();
  const k = kit(theme);
  if (entries.length <= 1) return null;

  const normalized = entries
    .map((entry, index) => {
      const resolvedUsage =
        entry.selected ??
        ((entry.selectedAvailable ?? (entry.status === "report" && !entry.refreshing)) ? EMPTY_USAGE : undefined);
      const tokens = resolvedUsage?.totalTokens ?? 0;
      return { entry, resolvedUsage, tokens, color: k.series(index) };
    })
    .sort((a, b) => b.tokens - a.tokens || a.entry.hostLabel.localeCompare(b.entry.hostLabel));

  const totalTokens = Math.max(1, normalized.reduce((acc, item) => acc + item.tokens, 0));
  const usagesWithSelected = normalized.flatMap(({ resolvedUsage }) => (resolvedUsage ? [resolvedUsage] : []));
  const columns = dense
    ? usagesWithSelected.length
      ? usageColumns(usagesWithSelected, { tokens: 60, cost: 68 })
      : { tokens: 60, cost: 68 }
    : compact
      ? undefined
      : usagesWithSelected.length
        ? usageColumns(usagesWithSelected)
        : undefined;

  return (
    <View testID="ccusage-by-host">
      {!dense ? <UsageTableHeader theme={theme} label={t("hostHeader")} columns={columns} trailing={onSelectHost ? 14 : undefined} /> : null}
      {normalized.map(({ entry, resolvedUsage, tokens, color }, index) => {
        const share = tokens / totalTokens;
        const shareText = formatPercent(share);
        const content = (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 10,
              minHeight: dense ? 28 : 40,
              paddingVertical: dense ? 3 : 7,
            }}
          >
            <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 7 }}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color, flexShrink: 0 }} />
              <Icon name="Server" size={dense ? 12 : 13} color={k.c.muted} />
              <View
                style={{
                  flex: 1,
                  minWidth: 0,
                  gap: dense ? 4 : 3,
                  flexDirection: dense ? "row" : "column",
                  alignItems: dense ? "baseline" : undefined,
                  flexWrap: dense ? "wrap" : undefined,
                }}
              >
                <Text numberOfLines={1} style={{ fontSize: FONT.body, fontWeight: "500", color: k.c.fg, flexShrink: 1 }}>
                  {entry.hostLabel}
                </Text>
                {!dense ? (
                  <View style={{ height: 3, borderRadius: 2, backgroundColor: k.c.track, overflow: "hidden", maxWidth: 220 }}>
                    <View
                      style={{
                        height: 3,
                        borderRadius: 2,
                        width: `${Math.min(1, share) * 100}%`,
                        backgroundColor: color,
                      }}
                    />
                  </View>
                ) : null}
                <Text
                  numberOfLines={1}
                  style={[
                    tabular,
                    {
                      fontSize: FONT.caption,
                      color: entry.refreshError ? k.tone("warning").fg : k.c.muted,
                    },
                  ]}
                >
                  {entry.refreshing && !resolvedUsage
                    ? `${shareText} · ${t("hostScanning")}`
                    : shareText}
                </Text>
              </View>
            </View>
            {resolvedUsage ? (
              <UsageAmounts theme={theme} usage={resolvedUsage} columns={columns} />
            ) : (
              <View style={columns ? { flexDirection: "row", alignItems: "center", gap: 10 } : { alignItems: "flex-end", gap: 2 }}>
                <Text style={[tabular, { width: columns?.tokens, textAlign: "right", fontSize: FONT.body, fontWeight: "500", color: k.c.fg }]}>
                  {formatTokens(tokens)}
                </Text>
                <Text style={[tabular, { width: columns?.cost, textAlign: "right", fontSize: FONT.body, color: k.c.muted }]}>
                  {entry.refreshing ? "…" : "—"}
                </Text>
              </View>
            )}
            {!dense && onSelectHost ? (
              <View style={{ width: 14, alignItems: "center" }}>
                <Icon name="ChevronRight" size={14} color={k.c.faint} />
              </View>
            ) : null}
          </View>
        );

        return (
          <View
            key={entry.hostId}
            style={{
              borderTopWidth: index > 0 ? 1 : 0,
              borderTopColor: mix(k.c.lineSoft, k.c.raised, 0.25),
            }}
          >
            {onSelectHost ? (
              <Pressable
                testID={`ccusage-by-host-row-${entry.hostId}`}
                accessibilityRole="button"
                accessibilityLabel={t("filterByHostA11y", { host: entry.hostLabel })}
                onPress={() => onSelectHost(entry.hostId)}
                style={({ hovered, pressed }: PressState) => [
                  {
                    marginHorizontal: -6,
                    paddingHorizontal: 6,
                    borderRadius: 6,
                    backgroundColor: pressed ? k.c.press : hovered ? k.c.hover : "transparent",
                  },
                  motion(),
                ]}
              >
                {content}
              </Pressable>
            ) : (
              content
            )}
          </View>
        );
      })}
    </View>
  );
}
