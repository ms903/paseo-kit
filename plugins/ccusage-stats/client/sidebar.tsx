import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginPopoverProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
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
import { Button, FOOTER, FooterItem, kit, Notice, PanelHeader, tabular } from "./ui-kit";

// Geometry follows the built-in usage summary and host-monitor in the same footer.
const ICON_SIZE = 14;
const ICON_GAP = 6;
const TEXT_GAP = 8;
const MIN_METER_WIDTH = 24;
const DIGIT_WIDTH = 8;
// Columns shown in the popover for each period kind.
const POPOVER_PERIODS: Record<PeriodKind, number> = { daily: 14, weekly: 8, monthly: 6 };

type HoverState = PressableStateCallbackType & { hovered?: boolean };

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
  const labelWidth = tokens.length * DIGIT_WIDTH;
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
  const k = kit(theme);
  const figure = [tabular, { fontSize: FOOTER.font, fontWeight: "600" as const, color: k.c.fg }];

  return (
    <FooterItem theme={theme} testID="ccusage-footer" icon="Coins" accessibilityLabel={label}
      onPress={() => openPopover(UsagePopover)} onLayout={onLayout}>
      {today && data ? (
        <>
          {width >= labelWidth ? <Text numberOfLines={1} style={figure}>{tokens}</Text> : null}
          {width >= meterWidth ? (
            <View accessible accessibilityRole="image"
              accessibilityLabel={meter?.measure === "cost" ? t("costByAgentA11y") : t("tokenByAgentA11y")}
              style={{ flex: 1, minWidth: MIN_METER_WIDTH }}>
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
            <Text numberOfLines={1} style={[tabular, { fontSize: FOOTER.font, color: k.c.muted }]}>{cost}</Text>
          ) : null}
        </>
      ) : preview ? (
        <>
          <Text numberOfLines={1} style={figure}>{tokens}</Text>
          <View accessibilityLabel={t("usageHistoryLoadingA11y")} style={{ flex: 1, minWidth: MIN_METER_WIDTH }}>
            <PaceBar theme={theme} segments={[]} />
          </View>
          <Text style={{ color: k.c.muted, fontSize: FOOTER.font }}>…</Text>
        </>
      ) : (
        <Text numberOfLines={1} style={{ fontSize: FOOTER.font, color: k.c.muted }}>{t("usageUnavailable")}</Text>
      )}
    </FooterItem>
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
    gap: 12,
    padding: layout.compact ? 12 : 4,
    paddingTop: 4,
    width: layout.compact ? undefined : 352,
    backgroundColor: layout.compact ? theme.colors.surface0 : theme.colors.surface1,
  };

  const refresh = <RefreshUsageButton theme={theme} hostId={host.id} refreshing={!error && (isPending || !!data?.refreshing)} compact iconOnly={layout.compact} />;
  if (preview) return <View style={rootStyle}><TodayUsage theme={theme} preview={preview} />{refresh}</View>;
  if (!data) {
    return (
      <View style={rootStyle}>
        <PanelHeader theme={theme} icon="Coins" title={t("tokenUsage")} />
        {isPending ? (
          <UsageRefreshStatus theme={theme} progress={progress} />
        ) : (
          <Notice theme={theme} tone="danger" body={error?.message ?? t("usageIsUnavailable")} />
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
      {!layout.compact ? <PanelHeader theme={theme} icon="Coins" title={t("tokenUsage")} trailing={refresh} /> : null}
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
      <View style={{ gap: 4, paddingTop: 12, borderTopWidth: 1, borderTopColor: kit(theme).c.lineSoft }}>
        <Text style={{ fontSize: 10, letterSpacing: 0.6, textTransform: "uppercase", fontWeight: "600", color: kit(theme).c.muted }}>{t("byAgent")}</Text>
        {kind === "total" && !data.total ? (
          <Text style={{ fontSize: FONT.body, color: theme.colors.foregroundMuted }}>
            {data.refreshing ? t("collectingAllTime") : t("allTimeUnavailable")}
          </Text>
        ) : <AgentList theme={theme} hostId={host.id} order={data.agents} period={periods[selected]} dense />}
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
            style={{ flex: 1, fontSize: FONT.caption, color: kit(theme).tone("warning").fg }}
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
        <Button theme={theme} size="sm" variant="ghost" label={t("details")} accessibilityLabel={t("openUsageDetails")}
          trailingIcon="ArrowUpRight" onPress={onMore} />
      </View>
    </View>
  );
}
