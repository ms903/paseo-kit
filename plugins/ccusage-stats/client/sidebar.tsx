import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginPopoverProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/react-native";
import { useCallback, useMemo, useState } from "react";
import {
  Pressable,
  Text,
  View,
  type LayoutChangeEvent,
  type PressableStateCallbackType,
} from "react-native";
import type { PeriodKind, UsageView } from "../shared/usage";
import { agentSegments, PaceBar, PERIOD_LABEL_KEYS, PERIOD_OPTIONS, PeriodBars, Segmented } from "./charts";
import {
  sidebarMeter,
  useUsageReport,
  type UsageReport,
} from "./data";
import { formatAgo, formatCost, formatPercent, formatPeriodLong, formatTokens, formatUsageCost } from "./format";
import { useUsageMessages } from "./messages";
import { RefreshUsageButton, UsageRefreshStatus } from "./refresh";
import { AgentList, FONT, Headline, TodayUsage } from "./summary";

// Geometry follows the built-in usage summary and host-monitor in the same footer.
const ICON_SIZE = 14;
const ICON_GAP = 6;
const TEXT_GAP = 8;
const MIN_METER_WIDTH = 24;
const DIGIT_WIDTH = 8;
// Columns shown in the popover for each period kind.
const POPOVER_PERIODS: Record<PeriodKind, number> = { daily: 14, weekly: 8, monthly: 6 };

type HoverState = PressableStateCallbackType & { hovered?: boolean };

function triggerStyle(theme: PluginTheme) {
  return ({ hovered }: HoverState) => ({
    width: "100%" as const,
    flexDirection: "row" as const,
    alignItems: "center" as const,
    overflow: "hidden" as const,
    minHeight: 28,
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderRadius: 8,
    backgroundColor: hovered ? theme.colors.surface2 : undefined,
  });
}

function todayOf(report: UsageReport) {
  return report.daily[report.daily.length - 1];
}

export function UsageSidebarItem({ theme, host, openPopover }: PluginSidebarItemProps) {
  const { t, locale } = useUsageMessages();
  const { data, error, preview } = useUsageReport(host.id);
  const [available, setAvailable] = useState<number | null>(null);
  const onLayout = useCallback(
    (event: LayoutChangeEvent) => setAvailable(event.nativeEvent.layout.width),
    [],
  );

  // Like the built-in usage summary: nothing until there is something to show.
  if (!data && !preview && !error) return null;
  const today = data ? todayOf(data) : undefined;
  const meter = data ? sidebarMeter(data) : null;
  const typical = meter?.typical;
  const tokens = formatTokens(today?.usage.totalTokens ?? preview?.totalTokens ?? 0);
  const cost = today ? formatUsageCost(today.usage) : "—";
  const labelWidth = ICON_SIZE + ICON_GAP + tokens.length * DIGIT_WIDTH;
  const costWidth = labelWidth + TEXT_GAP + cost.length * DIGIT_WIDTH;
  const meterWidth = costWidth + MIN_METER_WIDTH + TEXT_GAP;
  const width = available ?? meterWidth;
  const pace =
    today && today.usage.cost !== null && !today.usage.costPending && typical && !typical.estimated
      ? t("paceOfTypicalDay", { percent: formatPercent(today.usage.cost / typical.cost) })
      : "";
  const label = today
    ? `${formatPeriodLong("daily", today.period, undefined, locale)}, ${t("tokensUnit", { value: tokens })}${pace}, ${cost}`
    : preview ? `${formatPeriodLong("daily", preview.today, undefined, locale)}, ${t("tokensUnit", { value: tokens })}` : t("tokenUsageUnavailable");

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => openPopover(UsagePopover)}
      style={triggerStyle(theme)}
    >
      <View
        onLayout={onLayout}
        style={{
          flex: 1,
          minWidth: 0,
          flexDirection: "row",
          alignItems: "center",
          overflow: "hidden",
        }}
      >
        <Icon name="Coins" size={ICON_SIZE} color={theme.colors.foregroundMuted} />
        {today && data ? (
          <>
            {width >= labelWidth ? (
              <Text style={{
                marginLeft: ICON_GAP, fontSize: FONT.body,
                color: theme.colors.foreground, fontVariant: ["tabular-nums"],
              }}>
                {tokens}
              </Text>
            ) : null}
            {width >= meterWidth ? (
              <View accessible accessibilityRole="image"
                accessibilityLabel={meter?.measure === "cost" ? t("costByAgentA11y") : t("tokenByAgentA11y")}
                style={{ flex: 1, minWidth: MIN_METER_WIDTH, marginLeft: TEXT_GAP }}>
                <PaceBar
                  theme={theme}
                  segments={agentSegments(theme, data.agents, today, meter?.measure ?? "totalTokens")}
                  typical={typical?.cost}
                  estimated={typical?.estimated}
                />
              </View>
            ) : (
              <View style={{ flex: 1 }} />
            )}
            {width >= costWidth ? (
              <Text
                numberOfLines={1}
                style={{
                  marginLeft: TEXT_GAP,
                  fontSize: FONT.body,
                  color: theme.colors.foregroundMuted,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {cost}
              </Text>
            ) : null}
          </>
        ) : preview ? (
          <>
            <Text style={{ marginLeft: ICON_GAP, fontSize: FONT.body, color: theme.colors.foreground, fontVariant: ["tabular-nums"] }}>
              {tokens}
            </Text>
            <View accessibilityLabel={t("usageHistoryLoadingA11y")} style={{ flex: 1, minWidth: MIN_METER_WIDTH, marginLeft: TEXT_GAP }}>
              <PaceBar theme={theme} segments={[]} />
            </View>
            <Text style={{ marginLeft: TEXT_GAP, color: theme.colors.foregroundMuted, fontSize: FONT.body }}>…</Text>
          </>
        ) : (
          <Text
            numberOfLines={1}
            style={{
              marginLeft: ICON_GAP,
              fontSize: FONT.body,
              color: theme.colors.foregroundMuted,
            }}
          >
            {t("usageUnavailable")}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

export function UsagePopover({ theme, host, layout, openScreen, close }: PluginPopoverProps) {
  const { t } = useUsageMessages();
  const { data, error, isPending, preview, progress } = useUsageReport(host.id);
  const [requestedKind, setKind] = useState<UsageView>("daily");
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const periodOptions = useMemo(() => (
    data
      ? PERIOD_OPTIONS
          .filter(({ value }) => value === "total" || data[value].length > 0)
          .map(({ value }) => ({ value, label: t(PERIOD_LABEL_KEYS[value]) }))
      : []
  ), [data, t]);
  const rootStyle = {
    gap: 8,
    padding: layout.compact ? 12 : 4,
    paddingTop: 4,
    width: layout.compact ? undefined : 336,
    backgroundColor: layout.compact ? theme.colors.surface0 : theme.colors.surface1,
  };

  const refresh = <RefreshUsageButton theme={theme} hostId={host.id} refreshing={!error && (isPending || !!data?.refreshing)} compact iconOnly={layout.compact} />;
  if (preview) return <View style={rootStyle}><TodayUsage theme={theme} preview={preview} />{refresh}</View>;
  if (!data) {
    return (
      <View style={rootStyle}>
        <Text style={{ fontSize: FONT.title, color: theme.colors.foreground }}>{t("tokenUsage")}</Text>
        {isPending ? (
          <UsageRefreshStatus theme={theme} progress={progress} />
        ) : (
          <Text style={{ fontSize: FONT.body, color: theme.colors.statusDanger }}>
            {error?.message ?? t("usageIsUnavailable")}
          </Text>
        )}
        {error ? refresh : null}
      </View>
    );
  }

  const kind = requestedKind === "total" || data[requestedKind].length > 0 ? requestedKind : "daily";
  const periods = kind === "total" ? (data.total ? [data.total] : []) : data[kind].slice(-POPOVER_PERIODS[kind]);
  const typical = sidebarMeter(data).typical;
  const picked = periods.findIndex(({ period }) => period === pickedKey);
  const selected = picked < 0 ? periods.length - 1 : picked;
  const changeKind = (next: UsageView) => {
    setKind(next);
    setPickedKey(null);
  };

  return (
    <View style={rootStyle}>
      {!layout.compact ? <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text style={{ flex: 1, fontSize: FONT.title, color: theme.colors.foreground }}>
          {t("tokenUsage")}
        </Text>
        {refresh}
      </View> : null}
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        {periodOptions.length > 1 ? <Segmented
          theme={theme}
          options={periodOptions}
          value={kind}
          onChange={changeKind}
          accessibilityLabel={t("periodLabel")}
        /> : null}
        {layout.compact ? refresh : null}
      </View>
      <Headline theme={theme} kind={kind} periods={periods} index={selected} today={data.today} />
      {kind !== "total" ? (
        <PeriodBars
          theme={theme}
          kind={kind}
          periods={periods}
          order={data.agents}
          selected={selected}
          onSelect={(index) => setPickedKey(index === periods.length - 1 ? null : periods[index]?.period ?? null)}
          height={44}
          labelEvery={kind === "daily" ? 7 : kind === "weekly" ? 4 : 3}
          today={data.today}
        />
      ) : null}
      <View style={{ gap: 4, paddingTop: 10, borderTopWidth: 1, borderTopColor: theme.colors.border }}>
        <Text style={{ fontSize: FONT.body, fontWeight: "600", color: theme.colors.foreground }}>{t("byAgent")}</Text>
        {kind === "total" && !data.total ? (
          <Text style={{ fontSize: FONT.body, color: theme.colors.foregroundMuted }}>
            {data.refreshing ? t("collectingAllTime") : t("allTimeUnavailable")}
          </Text>
        ) : <AgentList theme={theme} order={data.agents} period={periods[selected]} dense />}
      </View>
      <Footer theme={theme} report={data} reference={kind === "daily" ? typical?.cost : undefined} onMore={() => {
        close();
        openScreen({ screenId: "usage", params: pickedKey ? { kind, period: pickedKey } : { kind } });
      }} />
    </View>
  );
}

function Footer({
  theme,
  report,
  reference,
  onMore,
}: {
  theme: PluginTheme;
  report: UsageReport;
  reference?: number;
  onMore(): void;
}) {
  const { t, locale } = useUsageMessages();
  const updated = report.usageRefreshedAt === undefined ? "—" : formatAgo(report.usageRefreshedAt, Date.now(), locale);
  return (
    <View style={{ gap: 6 }}>
      {report.refreshing ? <UsageRefreshStatus theme={theme} progress={report.progress} /> : null}
      {!report.refreshing && (report.refreshError || report.sessionRefreshError) ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="TriangleAlert" size={12} color={theme.colors.statusWarning} />
          <Text
            numberOfLines={2}
            style={{ flex: 1, fontSize: FONT.caption, color: theme.colors.statusWarning }}
          >
            {report.refreshError
              ? t("refreshFailedBanner", { error: report.refreshError })
              : t("sessionRefreshFailedBanner", { error: report.sessionRefreshError ?? "" })}
          </Text>
        </View>
      ) : null}
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        <Text numberOfLines={2} style={{ flex: 1, fontSize: FONT.caption, color: theme.colors.foregroundMuted }}>
          {reference === undefined
            ? t("updatedAgo", { time: updated })
            : t("typicalAndUpdated", { cost: formatCost(reference), time: updated })}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("openUsageDetails")}
          onPress={onMore}
          style={({ hovered }: HoverState) => ({
            flexDirection: "row" as const,
            alignItems: "center" as const,
            gap: 2,
            paddingVertical: 3,
            paddingLeft: 8,
            paddingRight: 4,
            borderRadius: 6,
            backgroundColor: hovered ? theme.colors.surface2 : undefined,
          })}
        >
          <Text style={{ fontSize: FONT.body, fontWeight: "500", color: theme.colors.accent }}>{t("details")}</Text>
          <Icon name="ArrowUpRight" size={14} color={theme.colors.accent} />
        </Pressable>
      </View>
    </View>
  );
}
