import { RequestRecords } from "./requests";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/react-native";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View, type PressableStateCallbackType, type ViewStyle } from "react-native";
import { updatePricesRpc, type UsagePeriod, type UsageView } from "../shared/usage";
import { AgentFilterButton, AgentFilterOptions } from "./agent-filter";
import { Legend, PERIOD_LABEL_KEYS, PERIOD_OPTIONS, PeriodBars, Segmented } from "./charts";
import { ActivityCalendar, MetricCards, ModelBreakdown } from "./dashboard";
import type { UsageMetric } from "./dashboard-data";
import { invalidateUsagePricingQueries, USAGE_REPORT_KEY, useUsageReport, type UsageReport } from "./data";
import {
  agentLabel, formatPeriodLong, formatPeriodRange, periodDateBounds, reportTimeFormatter,
} from "./format";
import { useUsageMessages, type UsageMessageKey } from "./messages";
import { filterUsageReport, reportAgentOptions } from "./report-filter";
import { AgentList, Composition, FONT, TodayUsage } from "./summary";
import { RefreshUsageButton, UsageRefreshStatus } from "./refresh";
import { SessionList } from "./session-list";
import { Tabs } from "./tremor/blocks";

type HoverState = PressableStateCallbackType & { hovered?: boolean };

const MAX_CONTENT_WIDTH = 1_080;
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
  return (
    <View style={[{
      gap: 12, padding: 16, borderRadius: 12, borderWidth: 1,
      borderColor: theme.colors.border, backgroundColor: theme.colors.surface1,
    }, style]}>
      {title ? (
        <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", gap: 6 }}>
          <Text accessibilityRole="header" style={{ flexGrow: 1, fontSize: 15, fontWeight: "600", color: theme.colors.foreground }}>
            {title}
          </Text>
          {detail ? <Text style={{ fontSize: FONT.caption, color: theme.colors.foregroundMuted }}>{detail}</Text> : null}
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
  const muted = { fontSize: FONT.body, color: theme.colors.foregroundMuted };
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text accessibilityRole="header" style={{
          fontSize: narrow ? 21 : 25, fontWeight: "600", color: theme.colors.foreground,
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
              <Pressable
                key={icon}
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityState={{ disabled }}
                disabled={disabled}
                onPress={() => onSelect(index)}
                style={({ hovered, pressed }: HoverState) => ({
                  minWidth: 34, minHeight: 34, alignItems: "center", justifyContent: "center",
                  borderRadius: 7, borderWidth: 1, borderColor: theme.colors.border,
                  backgroundColor: hovered || pressed ? theme.colors.surface2 : theme.colors.surface0,
                  opacity: disabled ? 0.4 : 1,
                })}
              >
                <Icon name={icon} size={16} color={theme.colors.foreground} />
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

function Body({
  theme,
  hostId,
  compact,
  report: unfilteredReport,
  actions,
  agent,
  onAgentChange,
  initialKind,
  initialPeriod,
  onOpenSettings,
}: {
  theme: PluginTheme;
  hostId: string;
  compact: boolean;
  report: UsageReport;
  actions: ReactNode;
  agent: string | null;
  onAgentChange(agent: string | null): void;
  initialKind: UsageView;
  initialPeriod?: string;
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
  const [requestedKind, setKind] = useState(initialKind);
  const kind = requestedKind === "total" || report[requestedKind].length > 0 ? requestedKind : "daily";
  const options = useMemo(() => (
    PERIOD_OPTIONS
      .filter(({ value }) => value === "total" || report[value].length > 0)
      .map(({ value }) => ({ value, label: t(PERIOD_LABEL_KEYS[value]) }))
  ), [report, t]);
  const [pickedKey, setPickedKey] = useState<string | null>(initialPeriod ?? null);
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
    setPickedKey(index === periods.length - 1 ? null : periods[index]?.period ?? null);
  };
  const selectHistory = (index: number) => {
    if (kind === "total") {
      setKind("monthly");
      setPickedKey(history[index].period);
    } else {
      select(index);
    }
  };
  const changeKind = (next: UsageView) => {
    if (kind !== next) {
      setKind(next);
      setPickedKey(null);
    }
  };
  const modelCount = period ? new Set(period.agents.flatMap((entry) => entry.models.map((model) => model.model))).size : 0;
  const columnStyle: ViewStyle | undefined = split ? { flex: 1, minWidth: 0 } : undefined;
  const refreshClock = useMemo(() => reportTimeFormatter(timezone, true, locale), [timezone, locale]);
  const refreshedTime = report.usageRefreshedAt === undefined ? "—" : refreshClock.format(report.usageRefreshedAt);
  const updated = (
    <Text style={{ fontSize: FONT.caption, color: theme.colors.foregroundMuted }}>
      {t("lastRefreshed", { time: refreshedTime, timezone })}
    </Text>
  );

  return (
    <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ gap: 14 }}>
      <View style={{ flexDirection: narrow ? "column" : "row", alignItems: narrow ? "flex-start" : "center", flexWrap: "wrap", gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, maxWidth: "100%" }}>
          {options.length > 1 ? <Segmented theme={theme} options={options} value={kind} onChange={changeKind} accessibilityLabel={t("periodLabel")} /> : null}
          {agentOptions.length ? <AgentFilterButton theme={theme} agent={agent} open={agentFilterOpen}
            toggle={() => setAgentFilterOpen(open => !open)} clear={() => selectAgent(null)} /> : null}
        </View>
        <View style={{ flex: narrow ? undefined : 1, minWidth: 0, alignSelf: "stretch", justifyContent: "center" }}>
          {updated}
        </View>
        {actions}
      </View>
      {agentFilterOpen ? <AgentFilterOptions theme={theme} options={agentOptions} order={unfilteredReport.agents}
        agent={agent} onSelect={selectAgent} /> : null}
      {report.refreshing ? <UsageRefreshStatus theme={theme} progress={report.progress} /> : null}
      {report.refreshError && !report.refreshing ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="TriangleAlert" size={14} color={theme.colors.statusWarning} />
          <Text style={{ flex: 1, fontSize: FONT.body, color: theme.colors.statusWarning }}>
            {t("refreshFailedBanner", { error: report.refreshError })}
          </Text>
        </View>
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
                gap: 10, marginTop: 2, paddingTop: 12,
                borderTopWidth: 1, borderTopColor: theme.colors.border,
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
              <Panel
                theme={theme}
                title={t("byAgent")}
                detail={period.agents.length === 1 ? t("agentCountOne") : t("agentCountMany", { count: period.agents.length })}
              >
                <AgentList theme={theme} order={unfilteredReport.agents} period={period} expandable compact={narrow || (split && width < 970)} />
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
          <Text style={{ fontSize: FONT.body, color: theme.colors.foregroundMuted }}>
            {report.refreshing ? t("collectingAllTime") : t("allTimeUnavailable")}
          </Text>
        </Panel>
      ) : null}

      <Panel theme={theme} title={kind === "total" ? t("topConversations") : t("sessions")} detail={agent === null ? undefined : agentLabel(agent, locale)}>
        <SessionList theme={theme} hostId={hostId} report={report} agent={agent} swatchOrder={unfilteredReport.agents}
          clock={clock} narrow={narrow} period={sessionPeriod} lifetime={kind === "total"} />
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
      key={[props.host.id, props.params.view, props.params.agent, props.params.provider, props.params.session].join(":")}
      {...props}
    />
  );
}

function HostUsageScreen(props: UsageScreenComponentProps) {
  const { theme, host, layout, params, onOpenSettings } = props;
  const { t } = useUsageMessages();
  const [view, setView] = useState<"overview" | "requests">(params.view === "requests" ? "requests" : "overview");
  const [agent, setAgent] = useState<string | null>(params.agent ? params.agent : null);
  const { data, error, isPending, preview, progress } = useUsageReport(host.id, view === "overview");
  const updatePrices = useRpc(updatePricesRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const initialKind = PERIOD_OPTIONS.find(({ value }) => value === params.kind)?.value ?? "daily";
  const priceUpdate = useMutation({
    mutationFn: (_hostId: string) => updatePrices({}),
    retry: false,
    onSuccess: async (report, hostId) => {
      const queryKey = [...USAGE_REPORT_KEY, hostId];
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, report);
      invalidateUsagePricingQueries(queryClient);
    },
    onError: () => toast.error(t("updatePricesFailed")),
  });
  const actions = (
    <View style={{ alignSelf: layout.compact ? "flex-start" : "flex-end", flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
      <RefreshUsageButton theme={theme} hostId={host.id} refreshing={!error && (isPending || !!data?.refreshing)} />
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ busy: priceUpdate.isPending, disabled: priceUpdate.isPending }}
        disabled={priceUpdate.isPending}
        onPress={() => priceUpdate.mutate(host.id)}
        style={({ hovered, pressed }: HoverState) => ({
          alignSelf: "flex-end", flexDirection: "row", alignItems: "center", gap: 6,
          minHeight: 34, paddingHorizontal: 10, borderRadius: 7,
          borderWidth: 1, borderColor: theme.colors.border,
          backgroundColor: hovered || pressed ? theme.colors.surface2 : theme.colors.surface1,
        })}
      >
        <Icon name="Tags" size={14} color={theme.colors.foregroundMuted} />
        <Text style={{ fontSize: FONT.body, color: theme.colors.foreground }}>
          {priceUpdate.isPending ? t("updatingPrices") : t("updatePrices")}
        </Text>
      </Pressable>
    </View>
  );
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 12 : 24, alignItems: "center" }}
    >
      <View style={{ width: "100%", maxWidth: MAX_CONTENT_WIDTH, gap: 12 }}>
        <View style={{ alignSelf: "flex-start", width: "100%", maxWidth: 340 }}>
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
        {view === "requests" ? (
          <RequestRecords key={`${host.id}:${params.provider ?? ""}:${params.session ?? ""}`} {...props} />
        ) : data ? (
          <Body
            key={`${host.id}:${initialKind}:${params.period ?? ""}`}
            theme={theme}
            hostId={host.id}
            compact={layout.compact}
            report={data}
            actions={actions}
            agent={agent}
            onAgentChange={setAgent}
            initialKind={initialKind}
            initialPeriod={params.period}
            onOpenSettings={onOpenSettings}
          />
        ) : preview ? (
          <>
            {actions}
            <Panel theme={theme}><TodayUsage theme={theme} preview={preview} /></Panel>
          </>
        ) : (
          <>
            {actions}
            {isPending ? (
              <UsageRefreshStatus theme={theme} progress={progress} />
            ) : (
              <View style={{ gap: 12, paddingVertical: 48, alignItems: "center" }}>
                <Icon name="CircleAlert" size={20} color={theme.colors.statusDanger} />
                <Text style={{ fontSize: FONT.title, color: theme.colors.foreground, textAlign: "center" }}>
                  {t("readUsageFailed")}
                </Text>
                {error ? (
                  <Text style={{ fontSize: FONT.body, color: theme.colors.foregroundMuted, textAlign: "center" }}>
                    {error.message}
                  </Text>
                ) : null}
              </View>
            )}
          </>
        )}
      </View>
    </ScrollView>
  );
}
