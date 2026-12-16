import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSettings, type PluginPopoverProps, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Text, View, type TextStyle } from "react-native";
import { useMemo } from "react";
import { defaults, settingsDefinition } from "../shared/settings";
import { colabStatusRpc, type ColabAccount, type ColabMachine } from "../shared/status";
import { useLabels, type Labels } from "./messages";
import { formatReading, summarize } from "./summary";
import { AccountSwatch, BalanceBar, balanceShares, RateSparkline, type BalanceShare } from "./charts";
import { useKpiReading } from "./motion";
import { Kpi, StatusBadge } from "./tremor/blocks";
import { alpha, Card, FOOTER, FooterItem, IconButton, kit, Notice, PanelHeader, PopoverShell, SectionTitle, Skeleton, font, tabular } from "./ui-kit";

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
  const k = kit(theme);
  const muted = query.isPending || total.count === 0;
  return <FooterItem theme={theme} testID="colab-status-line" accessibilityLabel={label} icon="Link2"
    iconColor={warning ? theme.colors.statusWarning : k.c.muted} onPress={() => openPopover(ColabStatusPanel)}>
    <Text numberOfLines={1} style={{ fontSize: FOOTER.font, fontWeight: "600", color: k.c.fg }}>Colab</Text>
    <Text numberOfLines={1} style={[tabular, { flexShrink: 1, fontSize: FOOTER.font, fontWeight: "500", color: query.isPending ? k.c.muted : k.c.fg }]}>
      {query.isPending ? t("loading") : units}
    </Text>
    {showRate && !query.isPending && <Text numberOfLines={1} style={[tabular, { flexShrink: 2, fontSize: FOOTER.font, color: k.c.muted }]}>{rate}</Text>}
    <View style={{ flex: 1 }} />
    {warning && <Icon name={total.stale || query.isRefetchError ? "History" : "TriangleAlert"} size={12} color={theme.colors.statusWarning} />}
    {!query.isPending && <View accessibilityLabel={machines} style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: muted || warning ? k.c.faint : theme.colors.statusSuccess }} />
      <Text numberOfLines={1} style={[tabular, { fontSize: FOOTER.font - 1, color: k.c.muted }]}>{total.count ?? "—"}</Text>
    </View>}
  </FooterItem>;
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
  const k = kit(theme);
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6 }}>
    <View style={{ width: 28, height: 28, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: k.c.well }}>
      <Icon name={machine.accelerator ? "Cpu" : "Server"} size={13} color={machine.managed ? k.c.accent : k.c.muted} />
    </View>
    <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
      <Text numberOfLines={1} style={[font.small, { color: k.c.fg, fontWeight: "600" }]}>{machine.name ?? t("unnamed")}</Text>
      <Text numberOfLines={2} style={[font.caption, tabular, { color: k.c.muted }]}>{details}</Text>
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
    {shares.length > 0 && <View style={{ gap: 5, marginTop: 6, paddingRight: 2 }}>
      <Text style={[font.caption, { color: kit(theme).c.muted }]}>{splitLabel}</Text>
      <View>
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
  const k = kit(theme);
  const caption: TextStyle = { ...font.caption, color: k.c.muted };
  return <Card theme={theme} variant="inset" padding={14} style={{ gap: 8 }} tone={account.issue ? "warning" : undefined}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 3 }}>
      <AccountSwatch theme={theme} shares={shares} name={account.name} />
      <Text numberOfLines={1} style={[font.label, { flexGrow: 1, flexShrink: 1, color: k.c.fg }]}>{account.name}</Text>
      <Text style={[font.label, tabular, { color: k.c.fg }]}>{t("balance", { n: formatReading(account.balance, locale) })}</Text>
      {account.rate !== null && <Text style={[caption, tabular]}>{t("rate", { n: formatReading(account.rate, locale) })}</Text>}
    </View>
    {staleUsage && <Text style={caption}>{t("cachedAt", { time: timeLabel(account.usageAt!, locale) })} · CU</Text>}
    {staleMachines && <Text style={caption}>{t("available")} · {t("cachedAt", { time: timeLabel(account.machinesAt!, locale) })}</Text>}
    {account.machines?.length ? <View style={{ height: 1, backgroundColor: alpha(k.c.lineSoft, 0.7) }} /> : null}
    {account.machines?.map((machine, i) => <MachineRow key={(machine.name ?? "") + "-" + i} machine={machine}
      observedAt={account.machinesAt} theme={theme} copy={copy} />)}
    {!account.machines?.length && <Text style={caption}>{t(account.machines === null ? "noInventory" : "empty")}</Text>}
    {account.issue && <Text style={[caption, { color: k.tone("warning").fg }]}>
      {account.issue === "auth" ? t("auth", { name: account.name }) : t("accountError")}
    </Text>}
  </Card>;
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
  const k = kit(theme);
  return <PopoverShell theme={theme} compact={layout.compact} width={368} gap={14} testID="colab-status-panel">
    <PanelHeader theme={theme} icon="Link2" title={t("title")}
      subtitle={data ? t("checked", { time: timeLabel(data.checkedAt, locale) }) : query.isPending ? t("loading") : null}
      trailing={<IconButton theme={theme} testID="colab-status-refresh" icon="RefreshCw" label={t("refresh")}
        busy={query.isFetching} onPress={refresh} size={layout.compact ? 38 : 30} />} />
    {query.isPending && <Card theme={theme} variant="inset" padding={14}><Skeleton theme={theme} width="45%" height={22} /><Skeleton theme={theme} height={6} /></Card>}
    {!!data?.accounts.length && <>
      <Card theme={theme} variant="inset" padding={14} style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 18, rowGap: 12 }}>
        <BalanceKpi theme={theme} copy={copy} amount={total.balance} partial={total.partialBalance}
          reliable={freshUsage && !total.partialBalance} scope={scope} shares={shares} />
        <Kpi theme={theme} label={t(total.partialRate ? "knownRate" : "burn")} value={formatReading(total.rate, locale)} unit="CU/h">
          {span > 0 && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 4, marginTop: 6 }}>
            <RateSparkline theme={theme} points={rates} label={t("rateTrend", {
              span, from: formatReading(rates[0].rate, locale), to: formatReading(rates[rates.length - 1].rate, locale),
            })} />
            <Text style={[font.caption, { color: k.c.muted }]}>{t("trendSpan", { n: span })}</Text>
          </View>}
        </Kpi>
      </Card>
      <View style={{ marginTop: 2 }}>
        <SectionTitle theme={theme} title={t("available")} trailing={<View style={{ flexDirection: "row", gap: 6 }}>
          {warning || total.partial ? <StatusBadge theme={theme} tone="warning" label={t(warning ? "cached" : "partial")} /> : null}
          <StatusBadge theme={theme} label={total.partialCount ? t("known", { value: runtimeLabel(total.count, copy) }) : runtimeLabel(total.count, copy)} tone={!warning && total.count ? "live" : "neutral"} />
        </View>} />
      </View>
    </>}
    {error && <Notice theme={theme} tone="warning" body={error} />}
    {data && !data.accounts.length && !error && <Notice theme={theme} icon="Inbox" body={t("noAccounts")} />}
    {data?.accounts.map(account => <AccountGroup key={account.name} account={account} checkedAt={data.checkedAt}
      shares={shares} transportError={query.isError} theme={theme} copy={copy} />)}
  </PopoverShell>;
}
