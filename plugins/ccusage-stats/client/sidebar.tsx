import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginPopoverProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import {
  resolveFleetScope,
  sidebarScopeStore,
  useFleetActions,
  useFleetUsageReport,
  useSidebarFleetScope,
  type FleetScope,
} from "./fleet-data";
import { formatAgo, formatCost, formatPercent, formatPeriodLong, formatTokens, formatUsageCost } from "./format";
import { HostBreakdown, HostScopeBar, HostUnavailableNotice } from "./host-scope";
import { extractFleetError, formatFleetError, useUsageMessages } from "./messages";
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
  const [scope] = useSidebarFleetScope(host);
  const { data, todayPeriod, error, preview, todayTokens, byHost, fleet, failedHostIds, healthyReadyCount } = useFleetUsageReport(host, scope);
  const [available, setAvailable] = useState<number | null>(null);
  const onLayout = useCallback(
    (event: LayoutChangeEvent) => setAvailable(event.nativeEvent.layout.width),
    [],
  );

  const isAllScope = scope === "all";
  const selectedHost = isAllScope ? undefined : fleet.hosts.find(h => h.serverId === scope);
  const unavailableHost = selectedHost && selectedHost.status !== "ready" ? selectedHost : undefined;
  const hasTodayReading = byHost.some(h => h.todayTokens !== undefined);
  // Like the built-in usage summary: nothing until there is something to show (keep mounted when scoped to a specific host).
  if (!data && !preview && !error && !hasTodayReading && !unavailableHost && isAllScope) return null;

  const today = todayPeriod ?? (data ? todayOf(data) : undefined);
  const meter = data ? sidebarMeter(data, today) : null;
  const typical = meter?.typical;
  const effectiveTodayTokens = hasTodayReading
    ? Math.max(todayTokens, today?.usage.totalTokens ?? 0)
    : (today?.usage.totalTokens ?? preview?.totalTokens ?? 0);
  const tokens = formatTokens(effectiveTodayTokens);
  const cost = today ? (preview && today.usage.cost !== null ? `~${formatUsageCost(today.usage).replace(/^~/, "")}` : formatUsageCost(today.usage)) : "—";

  const multiHost = fleet.totalCount > 1;
  const failedReadyCount = failedHostIds.length;
  const partialFleet = isAllScope && multiHost && healthyReadyCount < fleet.totalCount;
  const singleWarn = !isAllScope && Boolean(unavailableHost || failedReadyCount > 0 || error);
  const hasScopePill = !isAllScope && multiHost && Boolean(selectedHost);
  const badgeReserve = partialFleet || hasScopePill ? COVERAGE_BADGE_WIDTH : 0;
  const labelWidth = tokens.length * DIGIT_WIDTH;
  const costWidth = labelWidth + TEXT_GAP + cost.length * DIGIT_WIDTH + badgeReserve;
  const meterWidth = costWidth + MIN_METER_WIDTH + TEXT_GAP;
  const width = available ?? meterWidth;

  const pace =
    today && today.usage.cost !== null && !today.usage.costPending && typical && !typical.estimated
      ? t("paceOfTypicalDay", { percent: formatPercent(today.usage.cost / typical.cost) })
      : "";
  const fleetA11y = !isAllScope
    ? (selectedHost
        ? t(singleWarn ? "fleetSingleHostUnavailableA11y" : "fleetSingleHostA11y", { host: selectedHost.label })
        : "")
    : failedReadyCount > 0
      ? t("fleetFailedA11y", { ready: healthyReadyCount, total: fleet.totalCount, failed: failedReadyCount })
      : partialFleet
        ? t("fleetPartialA11y", { ready: healthyReadyCount, total: fleet.totalCount })
        : multiHost
          ? t("fleetReadyA11y", { count: healthyReadyCount })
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
        {healthyReadyCount}/{fleet.totalCount}
      </Text>
    </View>
  ) : hasScopePill && selectedHost && width >= labelWidth + COVERAGE_BADGE_WIDTH ? (
    <View
      testID="ccusage-footer-host-scope"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 3,
        paddingHorizontal: 5,
        minHeight: 16,
        maxWidth: 72,
        borderRadius: 999,
        backgroundColor: singleWarn ? k.tone("warning").soft : k.tone("accent").soft,
        flexShrink: 0,
      }}
    >
      {singleWarn ? (
        <View style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: theme.colors.statusWarning }} />
      ) : null}
      <Text
        numberOfLines={1}
        style={{ fontSize: 10, fontWeight: "600", color: singleWarn ? k.tone("warning").fg : k.tone("accent").fg }}
      >
        {selectedHost.label}
      </Text>
    </View>
  ) : null;

  return (
    <FooterItem theme={theme} testID="ccusage-footer" icon="Coins" accessibilityLabel={label}
      iconColor={(partialFleet || singleWarn) && !coveragePill ? theme.colors.statusWarning : undefined}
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
  const { t, locale } = useUsageMessages();
  const toast = useToast();
  const [scope, setScope, scopeEpoch] = useSidebarFleetScope(host);
  const [requestedKind, setKind] = useState<UsageView>("daily");
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const { data, error, isPending, preview, progress, byHost, fleet, failedHostIds, healthyReadyCount, refetch } = useFleetUsageReport(
    host,
    scope,
    { view: requestedKind, period: pickedKey ?? undefined, visiblePeriods: POPOVER_PERIODS },
  );
  const actions = useFleetActions(host, scope);
  const mountedRef = useRef(true);
  const scopeRef = useRef<FleetScope>(scope);
  const scopeEpochRef = useRef<number>(scopeEpoch);
  const fleetHostsRef = useRef(fleet.hosts);
  fleetHostsRef.current = fleet.hosts;
  const actionSeqRef = useRef(0);
  const refreshSeqRef = useRef(0);
  const [actionErrorState, setActionErrorState] = useState<{ scope: FleetScope; epoch: number; seq: number; message: string } | null>(null);
  const [refreshActionState, setRefreshActionState] = useState<{ scope: FleetScope; epoch: number; seq: number } | null>(null);

  if (scopeRef.current !== scope || scopeEpochRef.current !== scopeEpoch) {
    scopeRef.current = scope;
    scopeEpochRef.current = scopeEpoch;
    actionSeqRef.current += 1;
    refreshSeqRef.current += 1;
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setActionErrorState(prev =>
      prev && (prev.scope !== scope || prev.epoch !== scopeEpoch || prev.seq !== actionSeqRef.current) ? null : prev,
    );
    setRefreshActionState(prev =>
      prev && (prev.scope !== scope || prev.epoch !== scopeEpoch || prev.seq !== refreshSeqRef.current) ? null : prev,
    );
  }, [scope, scopeEpoch]);

  const actionErrors =
    actionErrorState &&
    actionErrorState.scope === scope &&
    actionErrorState.epoch === scopeEpoch &&
    actionErrorState.seq === actionSeqRef.current
      ? actionErrorState.message
      : null;
  const refreshingAction =
    refreshActionState !== null &&
    refreshActionState.scope === scope &&
    refreshActionState.epoch === scopeEpoch &&
    refreshActionState.seq === refreshSeqRef.current;

  const effectiveKind: UsageView = data
    ? (requestedKind === "total" || data[requestedKind].length > 0 ? requestedKind : "daily")
    : requestedKind;
  const visiblePeriods = !data
    ? []
    : effectiveKind === "total"
      ? (data.total ? [data.total] : [])
      : data[effectiveKind].slice(-POPOVER_PERIODS[effectiveKind]);
  const activePickedKey =
    effectiveKind !== "total" && pickedKey && visiblePeriods.some(({ period }) => period === pickedKey)
      ? pickedKey
      : null;

  useEffect(() => {
    if (data && pickedKey !== null && activePickedKey === null) {
      setPickedKey(null);
    }
  }, [data, pickedKey, activePickedKey]);

  const periodOptions = useMemo(() => (
    data
      ? PERIOD_OPTIONS
          .filter(({ value }) => value === "total" || data[value].length > 0)
          .map(({ value }) => ({ value, label: t(PERIOD_LABEL_KEYS[value]) }))
      : []
  ), [data, t]);

  const selectedHost = scope === "all" ? undefined : fleet.hosts.find(h => h.serverId === scope);
  const unavailableHost = selectedHost && selectedHost.status !== "ready" ? selectedHost : undefined;

  const selectScope = (next: FleetScope) => {
    const resolvedNext = resolveFleetScope(next, fleetHostsRef.current);
    setScope(resolvedNext);
    const nextEpoch = sidebarScopeStore.getEpoch();
    if (resolvedNext !== scopeRef.current || nextEpoch !== scopeEpochRef.current) {
      scopeRef.current = resolvedNext;
      scopeEpochRef.current = nextEpoch;
      actionSeqRef.current += 1;
      refreshSeqRef.current += 1;
      setActionErrorState(null);
      setRefreshActionState(null);
    }
  };

  const triggerRefresh = () => {
    const targetScope = scope;
    const targetEpoch = scopeEpoch;
    const actionSeq = ++actionSeqRef.current;
    const refreshSeq = ++refreshSeqRef.current;
    const isCurrent = () =>
      mountedRef.current &&
      scopeRef.current === targetScope &&
      scopeEpochRef.current === targetEpoch &&
      actionSeqRef.current === actionSeq &&
      sidebarScopeStore.getEpoch() === targetEpoch &&
      resolveFleetScope(sidebarScopeStore.getSnapshot(), fleetHostsRef.current) === targetScope;
    setActionErrorState(null);
    setRefreshActionState({ scope: targetScope, epoch: targetEpoch, seq: refreshSeq });
    void actions.refreshFleetUsage(targetScope)
      .then(({ errors }) => {
        if (!isCurrent()) return;
        if (errors.length) {
          setActionErrorState({ scope: targetScope, epoch: targetEpoch, seq: actionSeq, message: errors.join("\n") });
          if (!data) toast.error(t("refreshErrorToast"));
        }
      })
      .catch((err) => {
        if (!isCurrent()) return;
        setActionErrorState({ scope: targetScope, epoch: targetEpoch, seq: actionSeq, message: extractFleetError(err) });
        toast.error(t("refreshErrorToast"));
      })
      .finally(() => {
        if (!mountedRef.current) return;
        setRefreshActionState(prev => (prev?.seq === refreshSeq && prev.epoch === targetEpoch ? null : prev));
        if (isCurrent()) void refetch();
      });
  };

  const busy = refreshingAction || (!error && !unavailableHost && (isPending || !!data?.refreshing));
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
      readyCount={healthyReadyCount}
      totalCount={fleet.totalCount}
      failedHostIds={failedHostIds}
      scope={scope}
      onChange={selectScope}
      compact={layout.compact}
      dense
    />
  ) : null;

  const openDetails = (targetKind: UsageView = effectiveKind) => {
    close();
    openScreen({
      screenId: "usage",
      params: {
        kind: targetKind,
        ...(activePickedKey ? { period: activePickedKey } : {}),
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
          <Notice theme={theme} tone="danger" body={formatFleetError(actionErrors ?? error, locale) || t("usageIsUnavailable")} />
        )}
      </PopoverShell>
    );
  }

  const kind = effectiveKind;
  const periods = visiblePeriods;
  const typical = sidebarMeter(data).typical;
  const picked = periods.findIndex(({ period }) => period === activePickedKey);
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
          <HostBreakdown theme={theme} entries={byHost} dense onSelectHost={selectScope} />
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
              ? t("refreshFailedBanner", { error: formatFleetError(bannerError, locale) })
              : t("sessionRefreshFailedBanner", { error: formatFleetError(report.sessionRefreshError, locale) })}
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
