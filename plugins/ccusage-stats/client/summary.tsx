import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View, type PressableStateCallbackType, type TextStyle, type ViewStyle } from "react-native";
import { isCostPartial, type ModelUsage, type TodayPreview, type Usage, type UsagePeriod, type UsageView } from "../shared/usage";
import { ShareBar, SwatchDot, type ShareSegment } from "./charts";
import { KpiCard } from "./tremor/blocks";
import { agentSeriesKey, agentSwatch, chartColors, isDarkSurface, foldAgents } from "./data";
import {
  agentLabel,
  formatPercent,
  formatPeriodLong,
  formatPeriodRange,
  formatScanProgress,
  formatTokens,
  formatUsageCost,
} from "./format";
import { formatFleetError, useUsageMessages } from "./messages";
import { ProviderGlyph } from "./provider-icon";
import { font, kit, Skeleton, tabular } from "./ui-kit";

type HoverState = PressableStateCallbackType & { hovered?: boolean };

export const FONT = { caption: 11, body: 12, title: 13 } as const;

export function TodayUsage({ theme, preview }: { theme: PluginTheme; preview: TodayPreview }) {
  const { t, locale } = useUsageMessages();
  return (
    <View style={{ gap: 6 }}>
      <Text style={[font.micro, { color: kit(theme).c.muted }]}>
        {formatPeriodLong("daily", preview.today, undefined, locale)}
      </Text>
      <Text style={[font.display, tabular, { color: kit(theme).c.fg }]}>
        {t("tokensUnit", { value: formatTokens(preview.totalTokens) })}
      </Text>
      {!preview.refreshError ? <Skeleton theme={theme} height={4} round /> : null}
      <Text style={{ fontSize: FONT.body, color: preview.refreshError ? kit(theme).tone("warning").fg : kit(theme).c.muted }}>
        {preview.refreshError
          ? formatFleetError(preview.refreshError, locale)
          : (preview.progress ? formatScanProgress(preview.progress, locale) : t("loadingUsageHistory"))}
      </Text>
    </View>
  );
}

const amountStyle: TextStyle = {
  fontSize: FONT.body,
  textAlign: "right",
  fontVariant: ["tabular-nums"],
};

export function Headline({
  theme,
  kind,
  periods,
  index,
  today,
  surface = "raised",
}: {
  theme: PluginTheme;
  kind: UsageView;
  periods: readonly UsagePeriod[];
  index: number;
  today: string;
  surface?: "raised" | "inset";
}) {
  const { t, locale } = useUsageMessages();
  const period = periods[index];
  if (!period) return null;
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ fontSize: FONT.title, fontWeight: "600", color: theme.colors.foreground }}>
        {formatPeriodLong(kind, period.period, today, locale)}
      </Text>
      {kind === "monthly" ? (
        <Text style={{ fontSize: FONT.caption, color: theme.colors.foregroundMuted }}>
          {formatPeriodRange(kind, period.period, today, locale)}
        </Text>
      ) : null}
      {/* Tremor KPI cards: label, colored icon and compact tabular value. */}
      <View style={{ flexDirection: "row", gap: 8, marginVertical: 4 }}>
        <KpiCard theme={theme} label={t("metricTokens")} value={formatTokens(period.usage.totalTokens)} icon="Layers" tone="blue" dense surface={surface} />
        <KpiCard theme={theme} label={t("metricCost")} value={formatUsageCost(period.usage)} icon="Coins" tone="green" dense surface={surface} />
      </View>
      <TokenChange theme={theme} kind={kind} current={period.usage.totalTokens} previous={periods[index - 1]} />
    </View>
  );
}

export function TokenChange({
  theme,
  kind,
  current,
  previous,
}: {
  theme: PluginTheme;
  kind: UsageView;
  current: number;
  previous?: UsagePeriod;
}) {
  const { t, locale } = useUsageMessages();
  const before = previous?.usage.totalTokens ?? 0;
  if (!previous || (!before && !current)) return null;

  const date = formatPeriodLong(kind, previous.period, undefined, locale);
  const delta = before > 0 ? current / before - 1 : 0;
  const icon = current === before ? "Minus" : current > before ? "TrendingUp" : "TrendingDown";
  const sign = delta > 0 ? "+" : delta < 0 ? "−" : "";
  const detail = before > 0
    ? t("vsPrevious", { delta: `${sign}${formatPercent(Math.abs(delta))}`, date, tokens: formatTokens(before) })
    : t("zeroPrevious", { date });
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
      <Icon name={icon} size={12} color={theme.colors.foregroundMuted} />
      <Text style={{ flexShrink: 1, fontSize: FONT.caption, color: theme.colors.foregroundMuted }}>
        {detail}
      </Text>
    </View>
  );
}

export function Composition({ theme, usage, legend, dense = false }: {
  theme: PluginTheme; usage: Usage; dense?: boolean; legend?: readonly [string, string, string, string];
}) {
  const { t } = useUsageMessages();
  // Token kinds use the theme-derived categorical series, distinct from the agent palette.
  const k = kit(theme);
  const colors = [k.series(0), k.series(1), k.series(2), k.series(3)];
  const parts: (ShareSegment & { label: string })[] = [
    {
      key: "input",
      label: t("input"),
      value: usage.inputTokens,
      swatch: { color: colors[0], opacity: 1 },
    },
    {
      key: "output",
      label: t("output"),
      value: usage.outputTokens,
      swatch: { color: colors[1], opacity: 1 },
    },
    {
      key: "cache-write",
      label: t("cacheWrite"),
      value: usage.cacheCreationTokens,
      swatch: { color: colors[2], opacity: 1 },
    },
    {
      key: "cache-read",
      label: t("cacheRead"),
      value: usage.cacheReadTokens,
      swatch: { color: colors[3], opacity: 1 },
    },
  ];
  const total = Math.max(usage.totalTokens, 1);
  if (legend) {
    // Tremor KPI Card 21: a segmented token bar and an inline, wrapping key.
    return <View style={{ gap: dense ? 3 : 12 }}>
      <ShareBar theme={theme} segments={parts} height={dense ? 4 : 7} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: dense ? 1 : 9, columnGap: 6 }}>
        {parts.map((part, index) => <View key={part.key} style={{ flexBasis: "46%", flexGrow: 1, flexDirection: "row", alignItems: "center", gap: 5 }}>
          <View style={{ width: dense ? 7 : 8, height: dense ? 7 : 8, borderRadius: 2, backgroundColor: part.swatch.color }} />
          <Text style={[tabular, { flexShrink: 1, color: k.c.muted, fontSize: dense ? 11 : 12, lineHeight: dense ? 14 : 17 }]}>
            {legend[index]} <Text style={{ color: k.c.fg, fontWeight: "600" }}>{formatTokens(part.value)}</Text>
            {" · " + formatPercent(part.value / total)}
          </Text>
        </View>)}
      </View>
    </View>;
  }
  return (
    <View style={{ gap: 6 }}>
      <ShareBar theme={theme} segments={parts} height={10} />
      <View style={{ height: 4 }} />
      {parts.map((part) => (
        <View key={part.key} style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 26 }}>
          <SwatchDot swatch={part.swatch} />
          <Text style={{ flex: 1, fontSize: FONT.body, color: k.c.muted }}>
            {part.label}
          </Text>
          <Text style={[amountStyle, { color: k.c.fg, fontWeight: "600" }]}>
            {formatTokens(part.value)}
          </Text>
          <Text style={[amountStyle, { width: 44, color: k.c.faint }]}>
            {formatPercent(part.value / total)}
          </Text>
        </View>
      ))}
    </View>
  );
}

interface UsageColumns {
  tokens: number;
  cost: number;
}

export function usageColumns(usages: readonly Usage[], minimum: UsageColumns = { tokens: 94, cost: 78 }): UsageColumns {
  let tokens = minimum.tokens;
  let cost = minimum.cost;
  for (const usage of usages) {
    tokens = Math.max(tokens, formatTokens(usage.totalTokens).length * 8);
    cost = Math.max(cost, formatUsageCost(usage).length * 8);
  }
  return { tokens, cost };
}

export function UsageAmounts({
  theme,
  usage,
  columns,
}: {
  theme: PluginTheme;
  usage: Usage;
  columns?: UsageColumns;
}) {
  const amounts = (
    <>
      <Text style={[amountStyle, { width: columns?.tokens, color: kit(theme).c.fg, fontWeight: "500" }]}>
        {formatTokens(usage.totalTokens)}
      </Text>
      <Text style={[amountStyle, { width: columns?.cost, color: kit(theme).c.muted }]}>
        {formatUsageCost(usage)}
      </Text>
    </>
  );
  return columns ? amounts : <View style={{ alignItems: "flex-end", gap: 2 }}>{amounts}</View>;
}

export function UsageTableHeader({
  theme,
  label,
  columns,
  trailing,
}: {
  theme: PluginTheme;
  label: string;
  columns?: UsageColumns;
  trailing?: number;
}) {
  const { t } = useUsageMessages();
  const style = [font.micro, { color: kit(theme).c.muted }];
  return (
    <View style={{
      flexDirection: "row", alignItems: "center", gap: 10, paddingBottom: 8,
      borderBottomWidth: 1, borderBottomColor: kit(theme).c.lineSoft,
    }}>
      <Text style={[...style, { flex: 1 }]}>{label}</Text>
      {columns ? (
        <>
          <Text style={[...style, { textAlign: "right", width: columns.tokens }]}>{t("tokensHeader")}</Text>
          <Text style={[...style, { textAlign: "right", width: columns.cost }]}>{t("costHeader")}</Text>
        </>
      ) : <Text style={style}>{t("tokensCostHeader")}</Text>}
      {trailing ? <View style={{ width: trailing }} /> : null}
    </View>
  );
}

export function ModelRows({
  theme,
  models,
  columns,
  style,
}: {
  theme: PluginTheme;
  models: readonly ModelUsage[];
  columns?: UsageColumns;
  style?: ViewStyle;
}) {
  return (
    <View style={style}>
      {models.map((model) => (
        <View key={model.model} style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6 }}>
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: FONT.body, color: kit(theme).c.muted }}>
            {model.model}
          </Text>
          <UsageAmounts theme={theme} usage={model.usage} columns={columns} />
        </View>
      ))}
    </View>
  );
}

export function AgentList({
  theme,
  hostId,
  order,
  period,
  expandable = false,
  compact = true,
  dense = false,
}: {
  theme: PluginTheme;
  hostId?: string;
  order: readonly string[];
  period: UsagePeriod | undefined;
  expandable?: boolean;
  compact?: boolean;
  dense?: boolean;
}) {
  const { t, locale } = useUsageMessages();
  const [expanded, setExpanded] = useState<string | null>(null);
  const agents = !period ? [] : expandable ? period.agents : foldAgents(period.agents, order);
  if (!period || !agents.length) {
    return (
      <Text style={{ fontSize: FONT.body, color: theme.colors.foregroundMuted }}>
        {t("noUsageInPeriod")}
      </Text>
    );
  }
  const columns = dense ? usageColumns(agents.map(agent => agent.usage), { tokens: 60, cost: 68 }) : compact ? undefined : usageColumns(
    agents.flatMap((agent) => [agent.usage, ...agent.models.map((model) => model.usage)]),
  );
  const total = Math.max(period.usage.totalTokens, 1);
  return (
    <View>
      {expandable ? <UsageTableHeader theme={theme} label={t("agentHeader")} columns={columns} trailing={14} /> : null}
      {agents.map((agent, index) => {
        const canExpand = expandable && agent.agent !== null && agent.models.length > 0;
        const open = canExpand && expanded === agent.agent;
        const name = agent.agent === null ? t("otherAgents") : agentLabel(agent.agent, locale);
        const share = formatPercent(agent.usage.totalTokens / total);
        const modelCount = agent.usage.unpricedModels?.length ?? 0;
        const partialNote = isCostPartial(agent.usage)
          ? (modelCount === 1
            ? t("agentExcludesOne")
            : modelCount > 1
              ? t("agentExcludesMany", { count: modelCount })
              : t("agentExcludesTokens", { tokens: formatTokens(agent.usage.unpricedTokens ?? 0) }))
          : null;
        const subLabel = !dense && partialNote ? `${share} · ${partialNote}` : share;
        const row = (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: dense ? 30 : 38, paddingVertical: dense ? 4 : 6 }}>
            <View style={{ flex: 1, minWidth: 0, flexDirection: "row", gap: 7, alignItems: "center" }}>
              <SwatchDot swatch={agentSwatch(theme, order, agent.agent)} />
              {agent.agent !== null ? (
                <ProviderGlyph provider={agent.agent} hostId={hostId} size={14} color={kit(theme).c.muted} fallback={null} />
              ) : null}
              <View style={{ flex: 1, minWidth: 0, gap: dense ? 4 : 3, flexDirection: dense ? "row" : "column", alignItems: dense ? "baseline" : undefined, flexWrap: dense ? "wrap" : undefined }}>
                <Text numberOfLines={1} style={{ fontSize: FONT.body, fontWeight: "500", color: kit(theme).c.fg }}>{name}</Text>
                {!dense ? <View style={{ height: 3, borderRadius: 2, backgroundColor: kit(theme).c.track, overflow: "hidden", maxWidth: 220 }}>
                  <View style={{ height: 3, borderRadius: 2, width: `${Math.min(1, agent.usage.totalTokens / total) * 100}%`,
                    backgroundColor: agentSwatch(theme, order, agent.agent).color }} />
                </View> : null}
                <Text style={[tabular, { fontSize: FONT.caption, color: isCostPartial(agent.usage) && !dense ? kit(theme).tone("warning").fg : kit(theme).c.muted }]}>{subLabel}</Text>
              </View>
            </View>
            <UsageAmounts theme={theme} usage={agent.usage} columns={columns} />
            {expandable ? (
              <View style={{ width: 14 }}>
                {canExpand ? (
                  <Icon name={open ? "ChevronUp" : "ChevronDown"} size={14} color={kit(theme).c.faint} />
                ) : null}
              </View>
            ) : null}
          </View>
        );
        return (
          <View key={agentSeriesKey(agent.agent)} style={{
            borderTopWidth: index > 0 ? 1 : 0,
            borderTopColor: kit(theme).c.lineSoft,
          }}>
            {canExpand ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: open }}
                aria-expanded={open}
                accessibilityLabel={`${name}, ${t("tokensUnit", { value: formatTokens(agent.usage.totalTokens) })}, ${formatUsageCost(agent.usage)}`}
                onPress={() => setExpanded(open ? null : agent.agent)}
                style={({ hovered, pressed }: HoverState) => ({
                  marginHorizontal: -6, paddingHorizontal: 6, borderRadius: 6,
                  backgroundColor: pressed ? kit(theme).c.press : hovered ? kit(theme).c.hover : undefined,
                })}
              >
                {row}
              </Pressable>
            ) : row}
            {open ? (
              <ModelRows theme={theme} models={agent.models} columns={columns} style={{
                backgroundColor: kit(theme).c.well, borderRadius: 8,
                paddingLeft: 16, paddingRight: 24, marginBottom: 8,
              }} />
            ) : null}
          </View>
        );
      })}
    </View>
  );
}
