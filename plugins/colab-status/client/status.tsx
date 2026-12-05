import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSettings, type PluginPopoverProps, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pressable, ScrollView, Text, View, type PressableStateCallbackType, type TextStyle } from "react-native";
import { useMemo } from "react";
import { defaults, settingsDefinition } from "../shared/settings";
import { colabStatusRpc, type ColabAccount, type ColabMachine } from "../shared/status";
import { useLabels, type Labels } from "./messages";
import { formatReading, summarize } from "./summary";
import { AccountSwatch, BalanceBar, balanceShares, RateSparkline, type BalanceShare } from "./charts";
import { useKpiReading } from "./motion";
import { Kpi, StatusBadge } from "./tremor/blocks";

type Hover = PressableStateCallbackType & { hovered?: boolean };

function useStatus(hostId: string) {
  const read = useRpc(colabStatusRpc);
  const cache = useQueryClient();
  const settings = useSettings(settingsDefinition);
  const prefs = settings.status === "ready" ? settings.values : defaults;
  const interval = Number(prefs.refreshSeconds) * 1_000;
  const queryKey = ["colab-status", hostId] as const;
  const query = useQuery({ queryKey, queryFn: () => read({}), refetchInterval: interval, staleTime: interval, retry: false });
  const refresh = () => {
    // Both surfaces observe this host key, including pending, errors and manual refresh results.
    void cache.fetchQuery({ queryKey, queryFn: () => read({ refresh: true }), staleTime: 0, retry: false }).catch(() => {});
  };
  return { query, refresh, showRate: prefs.showRate };
}

function runtimeLabel(count: number | null, { t }: Labels) {
  return count === null ? t("unknownCount") : t("machines", { count });
}

export function ColabStatusLine({ theme, host, openPopover }: PluginSidebarItemProps) {
  const { query, showRate } = useStatus(host.id);
  const copy = useLabels();
  const { t, locale } = copy;
  const total = summarize(query.data);
  const warning = query.isError || !!query.data?.issue || total.stale || total.partial;
  const known = (value: string, partial: boolean) => partial ? t("known", { value }) : value;
  const units = known(t("balance", { n: formatReading(total.balance, locale) }), total.partialBalance);
  const machines = known(runtimeLabel(total.count, copy), total.partialCount);
  const rate = known(t("rate", { n: formatReading(total.rate, locale) }), total.partialRate);
  const statusLabel = query.isPending ? t("loading") : warning ? (total.stale || query.isRefetchError ? t("cached") : t("partial")) : null;
  const label = [t("title"), units, machines, showRate && rate, statusLabel].filter(Boolean).join(", ");
  return <Pressable testID="colab-status-line" accessibilityRole="button" accessibilityLabel={label}
    onPress={() => openPopover(ColabStatusPanel)}
    style={({ hovered, pressed }: Hover) => ({ flexDirection: "row", alignItems: "center", minHeight: 28, paddingVertical: 3,
      paddingHorizontal: 8, gap: 6, borderRadius: 7, backgroundColor: hovered || pressed ? theme.colors.surface2 : undefined })}>
    <Icon name="Link2" size={15} color={theme.colors.statusWarning} />
    <Text numberOfLines={1} style={{ fontSize: 12, fontWeight: "600", color: theme.colors.foreground }}>Colab</Text>
    <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, fontWeight: "500", fontVariant: ["tabular-nums"],
      color: theme.colors.foreground }}>{query.isPending ? t("loading") : units}</Text>
    {showRate && !query.isPending && <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 11, color: theme.colors.foregroundMuted }}>{rate}</Text>}
    <View style={{ flex: 1 }} />
    {warning && <Icon name={total.stale || query.isRefetchError ? "History" : "TriangleAlert"} size={13} color={theme.colors.statusWarning} />}
    {!query.isPending && <StatusBadge tone={warning || total.count === 0 ? "neutral" : "live"} label={machines} theme={theme} />}
  </Pressable>;
}

function timeLabel(at: number, locale: string) {
  const date = new Date(at);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString(locale, { month: today ? undefined : "short", day: today ? undefined : "numeric",
    hour: "2-digit", minute: "2-digit" });
}

function leaseAge(start: number, observed: number, { t }: Labels) {
  const minutes = Math.max(0, Math.floor((observed - start) / 60_000));
  if (minutes < 1) return t("lessMinute");
  if (minutes < 60) return t("minutes", { n: minutes });
  if (minutes < 1440) return t("hours", { n: Math.floor(minutes / 60) });
  return t("days", { n: Math.floor(minutes / 1440) });
}

function MachineRow({ machine, observedAt, theme, copy }: {
  machine: ColabMachine; observedAt: number | null; theme: PluginTheme; copy: Labels;
}) {
  const { t } = copy;
  const details = [machine.accelerator, machine.highMemory && t("highMem"), t(machine.managed ? "managed" : "external"),
    observedAt !== null && machine.startedAt !== null && t("uptime", { time: leaseAge(machine.startedAt, observedAt, copy) })]
    .filter(Boolean).join(" · ");
  return <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7 }}>
    <View style={{ marginTop: 2 }}><Icon name="Server" size={13} color={theme.colors.foregroundMuted} /></View>
    <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
      <Text style={{ fontSize: 13, color: theme.colors.foreground, fontWeight: "500" }}>{machine.name ?? t("unnamed")}</Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{details}</Text>
    </View>
  </View>;
}

function BalanceKpi({ theme, copy, amount, partial, reliable, scope, shares }: {
  theme: PluginTheme; copy: Labels; amount: number | null; partial: boolean;
  reliable: boolean; scope: string; shares: BalanceShare[];
}) {
  const { t, locale } = copy;
  const shown = useKpiReading(amount, { reliable, scope });
  const format = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }), [locale]);
  const splitLabel = t("balanceSplit");
  return <Kpi theme={theme} label={t(partial ? "knownBalance" : "remaining")} unit="CU" valueId="colab-balance-value"
    valueLabel={t("balance", { n: amount === null ? "—" : format.format(amount) })} value={shown === null ? "—" : format.format(shown)}>
    {shares.length > 0 && <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 22 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>{splitLabel}</Text>
      <View style={{ flex: 1 }}>
        <BalanceBar theme={theme} shares={shares} label={splitLabel + " · " + shares.map(s =>
          s.name + " " + Math.round(s.share * 100) + "%").join(", ")} />
      </View>
    </View>}
  </Kpi>;
}

function AccountGroup({ account, checkedAt, theme, copy, transportError, shares }: {
  account: ColabAccount; checkedAt: number; theme: PluginTheme; copy: Labels; transportError: boolean; shares: BalanceShare[];
}) {
  const { t, locale } = copy;
  const staleUsage = account.usageAt !== null && (transportError || account.usageAt !== checkedAt);
  const staleMachines = account.machinesAt !== null && (transportError || account.machinesAt !== checkedAt);
  const caption: TextStyle = { color: theme.colors.foregroundMuted, fontSize: 11 };
  return <View style={{ borderTopWidth: 1, borderColor: theme.colors.border, paddingTop: 8, gap: 7 }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 6, rowGap: 2 }}>
      <AccountSwatch theme={theme} shares={shares} name={account.name} />
      <Text style={{ flexGrow: 1, flexShrink: 1, fontSize: 13, color: theme.colors.foreground, fontWeight: "600" }}>{account.name}</Text>
      <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
        {t("balance", { n: formatReading(account.balance, locale) })}
      </Text>
      {account.rate !== null && <Text style={caption}>{t("rate", { n: formatReading(account.rate, locale) })}</Text>}
    </View>
    {staleUsage && <Text style={caption}>{t("cachedAt", { time: timeLabel(account.usageAt!, locale) })} · CU</Text>}
    {staleMachines && <Text style={caption}>{t("available")} · {t("cachedAt", { time: timeLabel(account.machinesAt!, locale) })}</Text>}
    {account.machines?.map((machine, i) => <MachineRow key={(machine.name ?? "") + "-" + i} machine={machine}
      observedAt={account.machinesAt} theme={theme} copy={copy} />)}
    {!account.machines?.length && <Text style={caption}>{t(account.machines === null ? "noInventory" : "empty")}</Text>}
    {account.issue && <Text style={{ ...caption, color: theme.colors.statusWarning }}>
      {account.issue === "auth" ? t("auth", { name: account.name }) : t("accountError")}
    </Text>}
  </View>;
}

export function ColabStatusPanel({ host, theme, layout }: PluginPopoverProps) {
  const { query, refresh } = useStatus(host.id);
  const copy = useLabels();
  const { t, locale } = copy;
  const { data } = query;
  const total = summarize(data);
  const accounts = data?.accounts ?? [];
  const freshUsage = !!data && !query.isError && !data.issue && accounts.length > 0
    && accounts.every(a => a.usageAt === data.checkedAt);
  const scope = JSON.stringify([host.id, ...accounts.map(a => a.name).sort()]);
  const shares = query.isError ? [] : balanceShares(data);
  const rates = freshUsage && !total.partialRate ? data?.rateHistory ?? [] : [];
  const span = rates.length >= 3 ? Math.round((rates[rates.length - 1].at - rates[0].at) / 60_000) : 0;
  const error = query.isError ? t("disconnected") : data?.issue ? t(data.issue) : null;
  const warning = total.stale || query.isRefetchError;
  const caption = { color: theme.colors.foregroundMuted, fontSize: 12 };
  return <ScrollView testID="colab-status-panel" style={{ width: layout.compact ? undefined : 328, maxWidth: "100%" }}
    contentContainerStyle={{ padding: layout.compact ? 4 : 0, gap: 10 }}>
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 7 }}>
      {!layout.compact && <>
        <View style={{ padding: 5, borderRadius: 7, backgroundColor: "#F59E0B17" }}>
          <Icon name="Link2" size={16} color={theme.colors.statusWarning} />
        </View>
        <Text accessibilityRole="header" style={{ flex: 1, fontSize: 16, fontWeight: "600", color: theme.colors.foreground }}>{t("title")}</Text>
      </>}
      {data && <Text style={{ ...caption, flexGrow: layout.compact ? 1 : 0, fontSize: 11 }}>{t("checked", { time: timeLabel(data.checkedAt, locale) })}</Text>}
      <Pressable testID="colab-status-refresh" accessibilityRole="button" accessibilityLabel={t("refresh")}
        accessibilityState={{ disabled: query.isFetching, busy: query.isFetching }} disabled={query.isFetching} onPress={refresh}
        style={({ hovered, pressed }: Hover) => ({ minWidth: layout.compact ? 44 : 30, minHeight: layout.compact ? 44 : 30, borderRadius: 6,
          alignItems: "center", justifyContent: "center", opacity: query.isFetching ? 0.45 : 1, backgroundColor: hovered || pressed ? theme.colors.surface2 : undefined })}>
        <Icon name="RefreshCw" size={15} color={theme.colors.foregroundMuted} />
      </Pressable>
    </View>
    {query.isPending && <Text style={caption}>{t("loading")}</Text>}
    {!!data?.accounts.length && <>
      <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 8, padding: 12, borderWidth: 1,
        borderColor: theme.colors.border, backgroundColor: theme.colors.surface0, borderRadius: 9 }}>
        <BalanceKpi theme={theme} copy={copy} amount={total.balance} partial={total.partialBalance}
          reliable={freshUsage && !total.partialBalance} scope={scope} shares={shares} />
        <Kpi theme={theme} label={t(total.partialRate ? "knownRate" : "burn")} value={formatReading(total.rate, locale)} unit="CU/h">
          {span > 0 && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 5 }}>
            <RateSparkline theme={theme} points={rates} label={t("rateTrend", {
              span, from: formatReading(rates[0].rate, locale), to: formatReading(rates[rates.length - 1].rate, locale),
            })} />
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>{t("trendSpan", { n: span })}</Text>
          </View>}
        </Kpi>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
        <Text accessibilityRole="header" style={{ flexGrow: 1, fontSize: 13, fontWeight: "600", color: theme.colors.foreground }}>{t("available")}</Text>
        {warning || total.partial ? <StatusBadge theme={theme} tone="warning" label={t(warning ? "cached" : "partial")} /> : null}
        <StatusBadge theme={theme} label={total.partialCount ? t("known", { value: runtimeLabel(total.count, copy) }) : runtimeLabel(total.count, copy)} tone={!warning && total.count ? "live" : "neutral"} />
      </View>
    </>}
    {error && <Text accessibilityLiveRegion="polite" style={{ ...caption, color: theme.colors.statusWarning }}>{error}</Text>}
    {data && !data.accounts.length && !error && <Text style={caption}>{t("noAccounts")}</Text>}
    {data?.accounts.map(account => <AccountGroup key={account.name} account={account} checkedAt={data.checkedAt}
      shares={shares} transportError={query.isError} theme={theme} copy={copy} />)}
  </ScrollView>;
}
