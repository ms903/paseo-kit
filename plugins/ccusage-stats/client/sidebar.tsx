import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginPopoverProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState } from "react";
import {
  Text,
  View,
  type LayoutChangeEvent,
} from "react-native";
import type { PeriodKind, UsageView } from "../shared/usage";
import { agentSegments, PaceBar, PERIOD_LABEL_KEYS, PERIOD_OPTIONS, PeriodBars, Segmented } from "./charts";
import {
  sidebarMeter,
  type UsageReport,
} from "./data";
import { useFleetActions, useFleetUsageReport, type FleetScope } from "./fleet-data";
import { formatAgo, formatCost, formatPercent, formatPeriodLong, formatTokens, formatUsageCost } from "./format";
import { HostBreakdown, HostScopeBar, HostUnavailableNotice } from "./host-scope";
import { useUsageMessages } from "./messages";
import { RefreshUsageButton, UsageRefreshStatus } from "./refresh";
import { AgentList, FONT, Headline, TodayUsage } from "./summary";
import { Button, FOOTER, FooterItem, kit, Notice, PanelHeader, PopoverShell, tabular } from "./ui-kit";

// Geometry follows the built-in usage summary and host-monitor in the same footer.
const TEXT_GAP = 8;
const MIN_METER_WIDTH = 24;
const DIGIT_WIDTH = 8;
const COVERAGE_BADGE_WIDTH = 34;
// Columns shown in the popover for each period kind.
const POPOVER_PERIODS: Record<PeriodKind, number> = { daily: 14, weekly: 8, monthly: 6 };

function todayOf(report: UsageReport) {
  return report.daily.find(row => row.period === report.today) ?? report.daily[report.daily.length - 1];
}

export function UsageSidebarItem({ theme, host, openPopover }: PluginSidebarItemProps) {
  const { t, locale } = useUsageMessages();
  const { data, error, preview, todayTokens, byHost, fleet } = useFleetUsageReport(host, "all");
  const [available, setAvailable] = useState<number | null>(null);
  const onLayout = useCallback(
    (event: LayoutChangeEvent) => setAvailable(event.nativeEvent.layout.width),
    [],
  );

  const hasTodayReading = byHost.some(h => h.todayTokens !== undefined);
  // Like the built-in usage summary: nothing until there is something to show.
  if (!data && !preview && !error && !hasTodayReading) return null;

  const today = data ? todayOf(data) : undefined;
  const meter = data ? sidebarMeter(data) : null;
  const typical = meter?.typical;
  const effectiveTodayTokens = hasTodayReading
    ? Math.max(todayTokens, today && data && today.period === data.today ? today.usage.totalTokens : 0)
    : (today?.usage.totalTokens ?? preview?.totalTokens ?? 0);
  const tokens = formatTokens(effectiveTodayTokens);
  const cost = today ? (preview && today.usage.cost !== null ? `~${formatUsageCost(today.usage).replace(/^~/, "")}` : formatUsageCost(today.usage)) : "—";

  const multiHost = fleet.totalCount > 1;
  const partialFleet = multiHost && fleet.readyCount < fleet.totalCount;
  const badgeReserve = partialFleet ? COVERAGE_BADGE_WIDTH : 0;
  const labelWidth = tokens.length * DIGIT_WIDTH;
  const costWidth = labelWidth + TEXT_GAP + cost.length * DIGIT_WIDTH + badgeReserve;
  const meterWidth = costWidth + MIN_METER_WIDTH + TEXT_GAP;
  const width = available ?? meterWidth;

  const pace =
    today && today.usage.cost !== null && !today.usage.costPending && typical && !typical.estimated
      ? t("paceOfTypicalDay", { percent: formatPercent(today.usage.cost / typical.cost) })
      : "";
  const fleetA11y = partialFleet
    ? t("fleetPartialA11y", { ready: fleet.readyCount, total: fleet.totalCount })
    : multiHost
      ? t("fleetReadyA11y", { count: fleet.readyCount })
      : "";
  const baseLabel = today
    ? `${formatPeriodLong("daily", today.period, undefined, locale)}, ${t("tokensUnit", { value: tokens })}${pace}, ${cost}`
    : preview
      ? `${formatPeriodLong("daily", preview.today, undefined, locale)}, ${t("tokensUnit", { value: tokens })}`
      : t("tokenUsageUnavailable");
  const label = baseLabel + fleetA11y;
  const k = kit(theme);
  const figure = [tabular, { fontSize: FOOTER.font, fontWeight: "600" as const, color: k.c.fg }];
  const coveragePill = partialFleet && width >= labelWidth + COVERAGE_BADGE_WIDTH ? (
    <View
      testID="ccusage-fleet-partial"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 3,
        paddingHorizontal: 5,
        minHeight: 16,
        borderRadius: 999,
        backgroundColor: k.tone("warning").soft,
        flexShrink: 0,
      }}
    >
      <View style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: theme.colors.statusWarning }} />
      <Text style={[tabular, { fontSize: 10, fontWeight: "600", color: k.tone("warning").fg }]}>
        {fleet.readyCount}/{fleet.totalCount}
      </Text>
    </View>
  ) : null;

  return (
    <FooterItem theme={theme} testID="ccusage-footer" icon="Coins" accessibilityLabel={label}
      iconColor={partialFleet && !coveragePill ? theme.colors.statusWarning : undefined}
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
          {coveragePill}
        </>
      ) : preview || hasTodayReading ? (
        <>
          <Text numberOfLines={1} style={figure}>{tokens}</Text>
          <View accessibilityLabel={t("usageHistoryLoadingA11y")} style={{ flex: 1, minWidth: MIN_METER_WIDTH }}>
            <PaceBar theme={theme} segments={[]} />
          </View>
          <Text style={{ color: k.c.muted, fontSize: FOOTER.font }}>…</Text>
          {coveragePill}
        </>
      ) : (
        <>
          <Text numberOfLines={1} style={{ flex: 1, fontSize: FOOTER.font, color: k.c.muted }}>{t("usageUnavailable")}</Text>
          {coveragePill}
        </>
      )}
    </FooterItem>
  );
}

export function UsagePopover({ theme, host, layout, openScreen, close }: PluginPopoverProps) {
  const { t } = useUsageMessages();
  const toast = useToast();
  const [scope, setScope] = useState<FleetScope>("all");
  const [requestedKind, setKind] = useState<UsageView>("daily");
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const { data, error, isPending, preview, progress, byHost, fleet, refetch } = useFleetUsageReport(
    host,
    scope,
    { view: requestedKind, period: pickedKey ?? undefined },
  );
  const actions = useFleetActions(host, scope);
  const [actionErrors, setActionErrors] = useState<string | null>(null);

  const periodOptions = useMemo(() => (
    data
      ? PERIOD_OPTIONS
          .filter(({ value }) => value === "total" || data[value].length > 0)
          .map(({ value }) => ({ value, label: t(PERIOD_LABEL_KEYS[value]) }))
      : []
  ), [data, t]);

  const selectedHost = scope === "all" ? undefined : fleet.hosts.find(h => h.serverId === scope);
  const unavailableHost = selectedHost && selectedHost.status !== "ready" ? selectedHost : undefined;

  const triggerRefresh = () => {
    setActionErrors(null);
    void actions.refreshFleetUsage(scope)
      .then(({ errors }) => {
        if (errors.length) {
          setActionErrors(errors.join("\n"));
          if (!data) toast.error(t("refreshErrorToast"));
        }
      })
      .catch(() => toast.error(t("refreshErrorToast")))
      .finally(() => { void refetch(); });
  };

  const busy = actions.isPending || (!error && !unavailableHost && (isPending || !!data?.refreshing));
  const refresh = (
    <RefreshUsageButton
      theme={theme}
      hostId={host.id}
      refreshing={busy}
      compact
      iconOnly={layout.compact}
      onRefresh={unavailableHost ? undefined : triggerRefresh}
    />
  );

  const scopeBar = fleet.totalCount > 1 ? (
    <HostScopeBar
      theme={theme}
      hosts={fleet.hosts}
      readyCount={fleet.readyCount}
      totalCount={fleet.totalCount}
      scope={scope}
      onChange={(next) => {
        setScope(next);
        setActionErrors(null);
      }}
      compact={layout.compact}
      dense
    />
  ) : null;

  const openDetails = (targetKind: UsageView = requestedKind) => {
    close();
    openScreen({
      screenId: "usage",
      params: {
        kind: targetKind,
        ...(pickedKey ? { period: pickedKey } : {}),
        ...(fleet.totalCount > 1 ? { host: scope } : {}),
      },
    });
  };

  if (unavailableHost) {
    return (
      <PopoverShell theme={theme} compact={layout.compact} width={376} gap={12}>
        <PanelHeader theme={theme} icon="Coins" title={t("tokenUsage")} />
        {scopeBar}
        <HostUnavailableNotice theme={theme} host={unavailableHost} />
        <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
          <Button theme={theme} size="sm" variant="ghost" label={t("details")} accessibilityLabel={t("openUsageDetails")}
            trailingIcon="ArrowUpRight" onPress={() => openDetails()} />
        </View>
      </PopoverShell>
    );
  }

  if (!data && preview) {
    return (
      <PopoverShell theme={theme} compact={layout.compact} width={376} gap={12}>
        <PanelHeader theme={theme} icon="Coins" title={t("tokenUsage")} trailing={refresh} />
        {scopeBar}
        <TodayUsage theme={theme} preview={preview} />
      </PopoverShell>
    );
  }

  if (!data) {
    return (
      <PopoverShell theme={theme} compact={layout.compact} width={376} gap={12}>
        <PanelHeader theme={theme} icon="Coins" title={t("tokenUsage")} trailing={error ? refresh : undefined} />
        {scopeBar}
        {isPending ? (
          <UsageRefreshStatus theme={theme} progress={progress} surface="inset" />
        ) : (
          <Notice theme={theme} tone="danger" body={error?.message ?? t("usageIsUnavailable")} />
        )}
      </PopoverShell>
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
  const k = kit(theme);
  const agentIconHostId = scope !== "all" ? scope : host.id;

  return (
    <PopoverShell theme={theme} compact={layout.compact} width={376} gap={12}>
      {!layout.compact ? <PanelHeader theme={theme} icon="Coins" title={t("tokenUsage")} trailing={refresh} /> : null}
      {scopeBar}
      {periodOptions.length > 1 || layout.compact ? (
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          {periodOptions.length > 1 ? <Segmented
            theme={theme}
            options={periodOptions}
            value={kind}
            onChange={changeKind}
            accessibilityLabel={t("periodLabel")}
          /> : <View />}
          {layout.compact ? refresh : null}
        </View>
      ) : null}
      <Headline theme={theme} kind={kind} periods={periods} index={selected} today={data.today} surface="inset" />
      {kind !== "total" ? (
        <View style={{ paddingHorizontal: 2 }}>
          <PeriodBars
            theme={theme}
            kind={kind}
            periods={periods}
            order={data.agents}
            selected={selected}
            onSelect={(index) => setPickedKey(index === periods.length - 1 ? null : periods[index]?.period ?? null)}
            height={46}
            labelEvery={kind === "daily" ? 7 : kind === "weekly" ? 4 : 3}
            today={data.today}
          />
        </View>
      ) : null}
      {scope === "all" && byHost.length > 1 ? (
        <View style={{ gap: 5, paddingTop: 10, borderTopWidth: 1, borderTopColor: k.c.lineSoft }}>
          <Text style={{ fontSize: 10, letterSpacing: 0.6, textTransform: "uppercase", fontWeight: "600", color: k.c.muted }}>
            {t("byHost")}
          </Text>
          <HostBreakdown theme={theme} entries={byHost} dense onSelectHost={setScope} />
        </View>
      ) : null}
      <View style={{ gap: 4, paddingTop: 10, borderTopWidth: 1, borderTopColor: k.c.lineSoft }}>
        <Text style={{ fontSize: 10, letterSpacing: 0.6, textTransform: "uppercase", fontWeight: "600", color: k.c.muted }}>{t("byAgent")}</Text>
        {kind === "total" && !data.total ? (
          <Text style={{ fontSize: FONT.body, color: theme.colors.foregroundMuted }}>
            {data.refreshing ? t("collectingAllTime") : t("allTimeUnavailable")}
          </Text>
        ) : <AgentList theme={theme} hostId={agentIconHostId} order={data.agents} period={periods[selected]} dense />}
      </View>
      <Footer
        theme={theme}
        report={data}
        actionErrors={actionErrors}
        reference={kind === "daily" ? typical?.cost : undefined}
        onMore={() => openDetails(kind)}
      />
    </PopoverShell>
  );
}

function Footer({
  theme,
  report,
  actionErrors,
  reference,
  onMore,
}: {
  theme: PluginTheme;
  report: UsageReport;
  actionErrors?: string | null;
  reference?: number;
  onMore(): void;
}) {
  const { t, locale } = useUsageMessages();
  const updated = report.usageRefreshedAt === undefined ? "—" : formatAgo(report.usageRefreshedAt, Date.now(), locale);
  const bannerError = actionErrors || report.refreshError;
  return (
    <View style={{ gap: 6, paddingTop: 2 }}>
      {report.refreshing ? <UsageRefreshStatus theme={theme} progress={report.progress} surface="inset" /> : null}
      {!report.refreshing && (bannerError || report.sessionRefreshError) ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="TriangleAlert" size={12} color={theme.colors.statusWarning} />
          <Text
            numberOfLines={2}
            style={{ flex: 1, fontSize: FONT.caption, color: kit(theme).tone("warning").fg }}
          >
            {bannerError
              ? t("refreshFailedBanner", { error: bannerError })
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
