import { createInitialRequestFilters, RequestRecords } from "./requests";
import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View, type PressableStateCallbackType, type ViewStyle } from "react-native";
import type { RequestFilters } from "../shared/requests";
import type { UsagePeriod, UsageView } from "../shared/usage";
import { AgentFilterButton, AgentFilterOptions } from "./agent-filter";
import { Legend, PERIOD_LABEL_KEYS, PERIOD_OPTIONS, PeriodBars, Segmented } from "./charts";
import { ActivityCalendar, MetricCards, ModelBreakdown } from "./dashboard";
import type { UsageMetric } from "./dashboard-data";
import {
  resolveFleetScope,
  useFleetActions,
  useFleetHosts,
  useFleetRequests,
  useFleetUsageReport,
  type CurrentHost,
  type FleetScope,
  type FleetUsageReport,
} from "./fleet-data";
import {
  agentLabel, formatPeriodLong, formatPeriodRange, periodDateBounds, reportTimeFormatter,
} from "./format";
import { HostBreakdown, HostScopeBar, HostUnavailableNotice, type FleetHostUsageEntry } from "./host-scope";
import { extractFleetError, formatFleetError, useUsageMessages, type UsageMessageKey } from "./messages";
import { filterUsageReport, reportAgentOptions } from "./report-filter";
import { AgentList, Composition, FONT, TodayUsage } from "./summary";
import { RefreshUsageButton, UsageRefreshStatus } from "./refresh";
import { SessionList } from "./session-list";
import { Tabs } from "./tremor/blocks";
import { EmptyState, font, IconButton, IconTile, kit, motion, Notice, tabular } from "./ui-kit";

type HoverState = PressableStateCallbackType & { hovered?: boolean };

const MAX_CONTENT_WIDTH = 1_120;
const historyTitleKeys: Record<UsageMetric, UsageMessageKey> = {
  tokens: "tokenHistory", cost: "costHistory", output: "outputHistory", cache: "cacheHistory",
};

function Panel({
  theme,
  title,
  detail,
  style,
  children,
}: {
  theme: PluginTheme;
  title?: string;
  detail?: string;
  style?: ViewStyle;
  children: ReactNode;
}) {
  const k = kit(theme);
  return (
    <View style={[{
      gap: 14, padding: 18, borderRadius: 14, borderWidth: 1,
      borderColor: k.c.lineSoft, backgroundColor: k.c.raised,
    }, style]}>
      {title ? (
        <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
          <Text accessibilityRole="header" style={[font.title, { flexGrow: 1, color: k.c.fg }]}>
            {title}
          </Text>
          {detail ? <Text style={[font.caption, tabular, { color: k.c.muted }]}>{detail}</Text> : null}
        </View>
      ) : null}
      {children}
    </View>
  );
}

function PeriodOverview({
  theme,
  kind,
  today,
  period,
  selected,
  count,
  onSelect,
  narrow,
}: {
  theme: PluginTheme;
  kind: UsageView;
  today: string;
  period: UsagePeriod;
  selected: number;
  count: number;
  onSelect(index: number): void;
  narrow: boolean;
}) {
  const { t, locale } = useUsageMessages();
  const k = kit(theme);
  const muted = { fontSize: FONT.body, color: k.c.muted };
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text style={[font.micro, { color: k.c.muted }]}>{t(PERIOD_LABEL_KEYS[kind])}</Text>
        <Text accessibilityRole="header" style={{
          fontSize: narrow ? 21 : 26, lineHeight: narrow ? 27 : 32, letterSpacing: -0.6, fontWeight: "600", color: k.c.fg,
        }}>
          {formatPeriodLong(kind, period.period, today, locale)}
        </Text>
        {kind === "monthly" ? <Text style={muted}>{formatPeriodRange(kind, period.period, today, locale)}</Text> : null}
      </View>
      {kind !== "total" ? (
        <View style={{ flexDirection: "row", gap: 4 }}>
          {[
            { label: t("previousPeriod"), icon: "ChevronLeft", index: selected - 1 },
            { label: t("nextPeriod"), icon: "ChevronRight", index: selected + 1 },
          ].map(({ label, icon, index }) => {
            const disabled = index < 0 || index >= count;
            return (
              <IconButton key={icon} theme={theme} icon={icon} label={label} disabled={disabled} variant="outline"
                size={narrow ? 36 : 32} onPress={() => onSelect(index)} />
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

function Body({
  theme,
  host,
  scope,
  multiHost,
  byHost,
  onSelectHost,
  navigation,
  compact,
  report: unfilteredReport,
  actions,
  actionErrors,
  agent,
  onAgentChange,
  requestedKind,
  onKindChange,
  pickedKey,
  onPickedKeyChange,
  onOpenSettings,
}: {
  theme: PluginTheme;
  host: CurrentHost;
  scope: FleetScope;
  multiHost: boolean;
  byHost: readonly FleetHostUsageEntry[];
  onSelectHost(hostId: string): void;
  navigation?: PluginScreenProps["navigation"];
  compact: boolean;
  report: FleetUsageReport;
  actions: ReactNode;
  actionErrors: string | null;
  agent: string | null;
  onAgentChange(agent: string | null): void;
  requestedKind: UsageView;
  onKindChange(kind: UsageView): void;
  pickedKey: string | null;
  onPickedKeyChange(period: string | null): void;
  onOpenSettings?(): void;
}) {
  const { t, locale } = useUsageMessages();
  const [agentFilterOpen, setAgentFilterOpen] = useState(false);
  const agentOptions = useMemo(() => reportAgentOptions(unfilteredReport, agent === null ? [] : [agent]), [unfilteredReport, agent]);
  const report = useMemo(() => filterUsageReport(unfilteredReport, agent), [unfilteredReport, agent]);
  const selectAgent = (next: string | null) => {
    onAgentChange(next);
    setAgentFilterOpen(false);
  };
  const kind = requestedKind === "total" || report[requestedKind].length > 0 ? requestedKind : "daily";
  const options = useMemo(() => (
    PERIOD_OPTIONS
      .filter(({ value }) => value === "total" || report[value].length > 0)
      .map(({ value }) => ({ value, label: t(PERIOD_LABEL_KEYS[value]) }))
  ), [report, t]);
  const [width, setWidth] = useState(0);
  const [metric, setMetric] = useState<UsageMetric>("tokens");
  const { today, timezone } = report;
  const periods = kind === "total" ? [] : report[kind];
  const history = kind === "total" ? report.monthly : periods;
  const picked = periods.findIndex(({ period }) => period === pickedKey);
  const selected = picked < 0 ? periods.length - 1 : picked;
  const period = kind === "total" ? report.total : periods[selected];
  const narrow = compact || (width > 0 && width < 610);
  const split = !compact && width >= 740;
  const clock = useMemo(() => reportTimeFormatter(timezone, false, locale), [timezone, locale]);
  const sessionPeriod = period && kind !== "total" ? {
    ...periodDateBounds(kind, period.period, today),
    label: formatPeriodRange(kind, period.period, today, locale),
  } : undefined;
  const select = (index: number) => {
    onPickedKeyChange(index === periods.length - 1 ? null : periods[index]?.period ?? null);
  };
  const selectHistory = (index: number) => {
    if (kind === "total") {
      onKindChange("monthly");
      onPickedKeyChange(history[index]?.period ?? null);
    } else {
      select(index);
    }
  };
  const changeKind = (next: UsageView) => {
    if (kind !== next) {
      onKindChange(next);
      onPickedKeyChange(null);
    }
  };
  const modelCount = period ? new Set(period.agents.flatMap((entry) => entry.models.map((model) => model.model))).size : 0;
  const columnStyle: ViewStyle | undefined = split ? { flex: 1, minWidth: 0 } : undefined;
  const refreshClock = useMemo(() => reportTimeFormatter(timezone, true, locale), [timezone, locale]);
  const refreshedTime = report.usageRefreshedAt === undefined ? "—" : refreshClock.format(report.usageRefreshedAt);
  const bannerError = actionErrors || report.refreshError;
  const agentIconHostId = scope !== "all" ? scope : host.id;
  const updated = (
    <Text style={[font.caption, tabular, { color: kit(theme).c.muted }]}>
      {t("lastRefreshed", { time: refreshedTime, timezone })}
    </Text>
  );

  return (
    <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ gap: 14 }}>
      <View style={{ flexDirection: narrow ? "column" : "row", alignItems: narrow ? "flex-start" : "center", flexWrap: "wrap", gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, maxWidth: "100%" }}>
          {options.length > 1 ? <Segmented theme={theme} options={options} value={kind} onChange={changeKind} accessibilityLabel={t("periodLabel")} /> : null}
          {agentOptions.length ? <AgentFilterButton theme={theme} agent={agent} open={agentFilterOpen} compact={narrow}
            toggle={() => setAgentFilterOpen(open => !open)} clear={() => selectAgent(null)} /> : null}
        </View>
        <View style={{ flex: narrow ? undefined : 1, minWidth: 0, alignSelf: narrow ? "stretch" : "center", justifyContent: "center" }}>
          {updated}
        </View>
        {actions}
      </View>
      {agentFilterOpen ? <AgentFilterOptions theme={theme} options={agentOptions} order={unfilteredReport.agents} compact={narrow}
        agent={agent} onSelect={selectAgent} /> : null}
      {report.refreshing ? <UsageRefreshStatus theme={theme} progress={report.progress} /> : null}
      {bannerError && !report.refreshing ? (
        <Notice theme={theme} testID="usage-refresh-error-notice" tone="warning" body={t("refreshFailedBanner", { error: formatFleetError(bannerError, locale) })} />
      ) : null}

      {period ? (
        <>
          <Panel theme={theme}>
            <PeriodOverview
              theme={theme}
              kind={kind}
              today={today}
              period={period}
              selected={selected}
              count={periods.length}
              onSelect={select}
              narrow={narrow}
            />
            <MetricCards theme={theme} period={period} kind={kind} previous={periods[selected - 1]}
              history={history} narrow={narrow} selected={metric} onSelect={setMetric} onOpenSettings={onOpenSettings} />
            {history.length ? (
              <View style={{
                gap: 12, marginTop: 2, paddingTop: 16,
                borderTopWidth: 1, borderTopColor: kit(theme).c.lineSoft,
              }}>
                <PeriodBars
                  title={t(historyTitleKeys[metric]) + (kind === "total" ? t("last12MonthsSuffix") : "")}
                  theme={theme}
                  kind={kind === "total" ? "monthly" : kind}
                  periods={history}
                  order={report.agents}
                  swatchOrder={unfilteredReport.agents}
                  selected={selected}
                  onSelect={selectHistory}
                  height={narrow ? 108 : 150}
                  labelEvery={kind === "daily" ? 5 : 1}
                  today={today}
                  showScale={width >= 480}
                  metric={metric}
                />
                {agent === null && metric !== "cache" ? <Legend theme={theme} order={report.agents} periods={history} /> : null}
              </View>
            ) : null}
          </Panel>

          {report.daily.length || report.activity?.length ? (
            <Panel theme={theme} title={t("dailyActivity")} detail={report.historyPending || !report.activity ? t("recentDays") : t("last12Months")}>
              <ActivityCalendar theme={theme} report={report} width={width} />
            </Panel>
          ) : null}

          <View style={{ flexDirection: split ? "row" : "column", alignItems: split ? "flex-start" : "stretch", gap: 14 }}>
            <View style={[columnStyle, { gap: 14 }]}>
              <Panel theme={theme} title={t("tokenBreakdown")}>
                <Composition theme={theme} usage={period.usage} />
              </Panel>
              {scope === "all" && byHost.length > 1 ? (
                <Panel
                  theme={theme}
                  title={t("byHost")}
                  detail={byHost.length === 1 ? t("hostCountOne") : t("hostCountMany", { count: byHost.length })}
                >
                  <HostBreakdown
                    theme={theme}
                    entries={byHost}
                    compact={narrow || (split && width < 970)}
                    onSelectHost={onSelectHost}
                  />
                </Panel>
              ) : null}
              <Panel
                theme={theme}
                title={t("byAgent")}
                detail={period.agents.length === 1 ? t("agentCountOne") : t("agentCountMany", { count: period.agents.length })}
              >
                <AgentList theme={theme} hostId={agentIconHostId} order={unfilteredReport.agents} period={period} expandable compact={narrow || (split && width < 970)} />
              </Panel>
            </View>
            <Panel
              theme={theme}
              title={t("byModel")}
              detail={modelCount === 1 ? t("modelCountOne") : t("modelCountMany", { count: modelCount })}
              style={columnStyle}
            >
              <ModelBreakdown theme={theme} period={period} narrow={narrow} />
            </Panel>
          </View>
        </>
      ) : null}

      {kind === "total" && !period ? (
        <Panel theme={theme} title={t("allTime")}>
          <EmptyState theme={theme} compact icon={report.refreshing ? "Hourglass" : "CalendarX"}
            title={report.refreshing ? t("collectingAllTime") : t("allTimeUnavailable")} />
        </Panel>
      ) : null}

      <Panel theme={theme} title={kind === "total" ? t("topConversations") : t("sessions")} detail={agent === null ? undefined : agentLabel(agent, locale)}>
        <SessionList
          theme={theme}
          host={host}
          scope={scope}
          multiHost={multiHost}
          navigation={navigation}
          report={report}
          agent={agent}
          swatchOrder={unfilteredReport.agents}
          clock={clock}
          narrow={narrow}
          period={sessionPeriod}
          lifetime={kind === "total"}
        />
      </Panel>
    </View>
  );
}

export type UsageScreenComponentProps = PluginScreenProps & {
  onOpenSettings?(): void;
};

export function UsageScreen(props: UsageScreenComponentProps) {
  return (
    <HostUsageScreen
      key={[
        props.host.id,
        props.params.host,
        props.params.view,
        props.params.agent,
        props.params.provider,
        props.params.session,
        props.params.treeAgentId,
      ].join(":")}
      {...props}
    />
  );
}

function HostUsageScreen(props: UsageScreenComponentProps) {
  const { theme, host, layout, navigation, params, onOpenSettings } = props;
  const { t, locale } = useUsageMessages();
  const toast = useToast();
  const initialKind = PERIOD_OPTIONS.find(({ value }) => value === params.kind)?.value ?? "daily";
  const [view, setView] = useState<"overview" | "requests">(params.view === "requests" ? "requests" : "overview");
  const [rawScope, setScope] = useState<FleetScope>(() => params.host || "all");
  const [agent, setAgent] = useState<string | null>(params.agent ? params.agent : null);
  const [requestedKind, setRequestedKind] = useState<UsageView>(initialKind);
  const [pickedKey, setPickedKey] = useState<string | null>(params.period ?? null);
  const [requestFilters, setRequestFilters] = useState<RequestFilters>(() => createInitialRequestFilters(params));

  useEffect(() => {
    if (params.host) setScope(params.host);
  }, [params.host]);

  const fleetSnapshot = useFleetHosts(host);
  const scope = resolveFleetScope(rawScope, fleetSnapshot.hosts);
  useEffect(() => {
    if (scope !== rawScope) setScope(scope);
  }, [rawScope, scope]);

  const mountedRef = useRef(true);
  const scopeRef = useRef<FleetScope>(scope);
  const actionSeqRef = useRef(0);
  const refreshSeqRef = useRef(0);
  const priceSeqRef = useRef(0);
  const [actionErrorState, setActionErrorState] = useState<{ scope: FleetScope; seq: number; message: string } | null>(null);
  const [refreshActionState, setRefreshActionState] = useState<{ scope: FleetScope; seq: number } | null>(null);
  const [priceUpdateState, setPriceUpdateState] = useState<{ scope: FleetScope; seq: number } | null>(null);

  if (scopeRef.current !== scope) {
    scopeRef.current = scope;
    actionSeqRef.current += 1;
    refreshSeqRef.current += 1;
    priceSeqRef.current += 1;
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setActionErrorState(prev => (prev && (prev.scope !== scope || prev.seq !== actionSeqRef.current) ? null : prev));
    setRefreshActionState(prev => (prev && (prev.scope !== scope || prev.seq !== refreshSeqRef.current) ? null : prev));
    setPriceUpdateState(prev => (prev && (prev.scope !== scope || prev.seq !== priceSeqRef.current) ? null : prev));
  }, [scope]);

  const actionErrors =
    actionErrorState && actionErrorState.scope === scope && actionErrorState.seq === actionSeqRef.current
      ? actionErrorState.message
      : null;
  const refreshingAction =
    refreshActionState !== null && refreshActionState.scope === scope && refreshActionState.seq === refreshSeqRef.current;
  const updatingPrices =
    priceUpdateState !== null && priceUpdateState.scope === scope && priceUpdateState.seq === priceSeqRef.current;

  const selectScope = (next: FleetScope) => {
    const resolvedNext = resolveFleetScope(next, fleetSnapshot.hosts);
    if (resolvedNext !== scopeRef.current) {
      scopeRef.current = resolvedNext;
      actionSeqRef.current += 1;
      refreshSeqRef.current += 1;
      priceSeqRef.current += 1;
      setActionErrorState(null);
      setRefreshActionState(null);
      setPriceUpdateState(null);
    }
    setScope(resolvedNext);
  };

  const { data, error, isPending, preview, progress, byHost, fleet, failedHostIds, healthyReadyCount, refetch } = useFleetUsageReport(
    host,
    scope,
    { view: requestedKind, period: pickedKey ?? undefined, agent },
    view === "overview",
  );
  const requestsQuery = useFleetRequests(host, scope, requestFilters, view === "requests");
  const fleetActions = useFleetActions(host, scope);

  const activeFailedHostIds = view === "requests" ? requestsQuery.failedHostIds : failedHostIds;
  const effectiveReadyCount = view === "requests" ? requestsQuery.healthyReadyCount : healthyReadyCount;
  const selectedHost = scope === "all" ? undefined : fleet.hosts.find(h => h.serverId === scope);
  const unavailableHost = selectedHost && selectedHost.status !== "ready" ? selectedHost : undefined;
  const multiHost = scope === "all" && fleet.totalCount > 1;

  const triggerRefresh = () => {
    const targetScope = scope;
    const actionSeq = ++actionSeqRef.current;
    const refreshSeq = ++refreshSeqRef.current;
    const isCurrent = () =>
      mountedRef.current &&
      scopeRef.current === targetScope &&
      actionSeqRef.current === actionSeq;
    setActionErrorState(null);
    setRefreshActionState({ scope: targetScope, seq: refreshSeq });
    void fleetActions.refreshFleetUsage(targetScope)
      .then(({ errors }) => {
        if (!isCurrent()) return;
        if (errors.length) {
          setActionErrorState({ scope: targetScope, seq: actionSeq, message: errors.join("\n") });
          if (!data) toast.error(t("refreshErrorToast"));
        }
      })
      .catch((err) => {
        if (!isCurrent()) return;
        setActionErrorState({ scope: targetScope, seq: actionSeq, message: extractFleetError(err) });
        toast.error(t("refreshErrorToast"));
      })
      .finally(() => {
        if (!mountedRef.current) return;
        setRefreshActionState(prev => (prev?.seq === refreshSeq ? null : prev));
        if (isCurrent()) void refetch();
      });
  };

  const triggerPriceUpdate = () => {
    const targetScope = scope;
    const actionSeq = ++actionSeqRef.current;
    const priceSeq = ++priceSeqRef.current;
    const isCurrent = () =>
      mountedRef.current &&
      scopeRef.current === targetScope &&
      actionSeqRef.current === actionSeq;
    setActionErrorState(null);
    setPriceUpdateState({ scope: targetScope, seq: priceSeq });
    void fleetActions.updateFleetPrices(targetScope)
      .then(({ errors }) => {
        if (!isCurrent()) return;
        if (errors.length) {
          setActionErrorState({ scope: targetScope, seq: actionSeq, message: errors.join("\n") });
          if (errors.length >= Math.max(1, effectiveReadyCount)) toast.error(t("updatePricesFailed"));
        }
      })
      .catch((err) => {
        if (!isCurrent()) return;
        setActionErrorState({ scope: targetScope, seq: actionSeq, message: extractFleetError(err) });
        toast.error(t("updatePricesFailed"));
      })
      .finally(() => {
        if (!mountedRef.current) return;
        setPriceUpdateState(prev => (prev?.seq === priceSeq ? null : prev));
        if (isCurrent()) void refetch();
      });
  };

  const k = kit(theme);
  const priceLabel = updatingPrices ? t("updatingPrices") : t("updatePrices");
  const refreshBusy = refreshingAction || (!error && !unavailableHost && (isPending || !!data?.refreshing));
  const actions = (
    <View style={{ alignSelf: layout.compact ? "flex-start" : "center", flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
      <RefreshUsageButton
        theme={theme}
        hostId={host.id}
        refreshing={refreshBusy}
        onRefresh={unavailableHost ? undefined : triggerRefresh}
      />
      <Pressable
        testID="ccusage-update-prices-button"
        accessibilityRole="button"
        accessibilityLabel={priceLabel}
        accessibilityState={{ busy: updatingPrices, disabled: updatingPrices || !!unavailableHost }}
        disabled={updatingPrices || !!unavailableHost}
        onPress={triggerPriceUpdate}
        style={({ hovered, pressed }: HoverState) => [{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
          minHeight: 36,
          height: 36,
          paddingHorizontal: 12,
          borderRadius: 9,
          borderWidth: 1,
          borderColor: k.c.line,
          opacity: updatingPrices || unavailableHost ? 0.6 : 1,
          backgroundColor: pressed ? k.c.press : hovered ? k.c.hover : k.c.raised,
        }, motion()]}
      >
        {updatingPrices ? <ActivityIndicator size="small" color={k.c.fg} /> : <Icon name="Tags" size={14} color={k.c.fg} />}
        <Text numberOfLines={1} style={[font.small, { fontWeight: "600", color: k.c.fg }]}>{priceLabel}</Text>
      </Pressable>
    </View>
  );

  const subtitle = fleet.totalCount <= 1
    ? host.label
    : scope === "all"
      ? (effectiveReadyCount === fleet.totalCount
          ? t("hostsAllReadySubtitle", { count: effectiveReadyCount })
          : t("hostsPartialSubtitle", { ready: effectiveReadyCount, total: fleet.totalCount }))
      : (selectedHost?.label ?? host.label);

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      style={{ flex: 1, backgroundColor: kit(theme).c.bg }}
      contentContainerStyle={{ padding: layout.compact ? 12 : 28, alignItems: "center" }}
    >
      <View style={{ width: "100%", maxWidth: MAX_CONTENT_WIDTH, gap: 16 }}>
        <View style={{ flexDirection: layout.compact ? "column" : "row", alignItems: layout.compact ? "stretch" : "center", gap: 12 }}>
          <View style={{ flex: layout.compact ? undefined : 1, flexDirection: "row", alignItems: "center", gap: 10, minWidth: 0 }}>
            <IconTile theme={theme} icon="Coins" tone="accent" size={34} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text accessibilityRole="header" numberOfLines={1} style={[font.heading, { color: kit(theme).c.fg }]}>{t("tokenUsage")}</Text>
              <Text numberOfLines={1} style={[font.caption, { color: kit(theme).c.muted }]}>{subtitle}</Text>
            </View>
          </View>
          <View style={{ width: layout.compact ? "100%" : 300 }}>
            <Tabs<"overview" | "requests">
              theme={theme}
              label={t("usageViews")}
              solid
              dense
              items={[
                { key: "overview", id: "usage-tab-overview", text: t("overview"), icon: "ChartNoAxesColumnIncreasing" },
                { key: "requests", id: "usage-tab-requests", text: t("requests"), icon: "List" },
              ]}
              selected={view}
              onSelect={setView}
            />
          </View>
        </View>

        {fleet.totalCount > 1 ? (
          <HostScopeBar
            theme={theme}
            hosts={fleet.hosts}
            readyCount={effectiveReadyCount}
            totalCount={fleet.totalCount}
            failedHostIds={activeFailedHostIds}
            scope={scope}
            onChange={selectScope}
            compact={layout.compact}
          />
        ) : null}

        {view === "requests" ? (
          <RequestRecords
            key={`${host.id}:${params.provider ?? ""}:${params.session ?? ""}:${params.treeAgentId ?? ""}`}
            {...props}
            scope={scope}
            fleetQuery={requestsQuery}
            controlledFilters={{ filters: requestFilters, setFilters: setRequestFilters }}
          />
        ) : unavailableHost ? (
          <HostUnavailableNotice theme={theme} host={unavailableHost} />
        ) : data ? (
          <Body
            key={`${host.id}:${initialKind}:${params.period ?? ""}`}
            theme={theme}
            host={host}
            scope={scope}
            multiHost={multiHost}
            byHost={byHost}
            onSelectHost={selectScope}
            navigation={navigation}
            compact={layout.compact}
            report={data}
            actions={actions}
            actionErrors={actionErrors}
            agent={agent}
            onAgentChange={setAgent}
            requestedKind={requestedKind}
            onKindChange={setRequestedKind}
            pickedKey={pickedKey}
            onPickedKeyChange={setPickedKey}
            onOpenSettings={onOpenSettings}
          />
        ) : preview ? (
          <>
            {actions}
            {actionErrors ? <Notice theme={theme} tone="warning" body={t("refreshFailedBanner", { error: formatFleetError(actionErrors, locale) })} /> : null}
            <Panel theme={theme}><TodayUsage theme={theme} preview={preview} /></Panel>
          </>
        ) : (
          <>
            {actions}
            {isPending ? (
              <UsageRefreshStatus theme={theme} progress={progress} />
            ) : (
              <EmptyState theme={theme} icon="CircleAlert" title={t("readUsageFailed")} body={formatFleetError(actionErrors ?? error, locale) || null} />
            )}
          </>
        )}
      </View>
    </ScrollView>
  );
}
