import { useEffect, useRef } from "react";
import { Text, View } from "react-native";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, useTranslation, type PluginHostProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { RpcOutput } from "@getpaseo/plugin";
import { list, refreshQuotas, SYSTEM, type QuotaIssue } from "../shared/accounts";
import { messages } from "./messages";
import { groupQuotaWindows } from "./quota-windows";
import { Badge, Button, font, IconButton, kit, Meter, Notice, Skeleton, tabular } from "./ui-kit";

export type Entry = RpcOutput<typeof list>["entries"][number];
export type Theme = PluginHostProps["theme"];
export const queryKey = (host: string) => ["kit-agy-accounts", host] as const;
export const selectable = (entry: Entry) => (entry.availability === "ready" || entry.availability === "system") &&
  entry.quotaIssue !== "sign-in";

export function useAccounts(hostId: string, enabled = true) {
  const rpc = useRpc(list);
  return useQuery({ queryKey: queryKey(hostId), enabled, queryFn: () => rpc({}), staleTime: 10_000 });
}

export function useQuotaPanel(hostId: string, entries: readonly Entry[] = []) {
  const rpc = useRpc(refreshQuotas);
  const client = useQueryClient();
  const epochs = useRef(new Map<string, number>());
  const sessionEpoch = useRef(0);
  useEffect(() => {
    const current = ++sessionEpoch.current;
    return () => {
      if (sessionEpoch.current === current) sessionEpoch.current += 1;
      epochs.current.clear();
    };
  }, [hostId]);
  const queries = useQueries({ queries: entries.map(({ id }) => {
    const key = ["kit-agy-quotas", hostId, id];
    return {
      queryKey: key, staleTime: 60_000, retry: false,
      refetchInterval: (query: { state: { data?: boolean } }) => query.state.data ? 2_000 : 90_000,
      queryFn: async () => {
        const runSession = sessionEpoch.current;
        const epochKey = `${hostId}:${id}`;
        const epoch = (epochs.current.get(epochKey) ?? 0) + 1;
        epochs.current.set(epochKey, epoch);
        const followingProbe = client.getQueryData<boolean>(key) === true;
        const result = await rpc({ accountId: id, force: !followingProbe });
        if (sessionEpoch.current !== runSession || epochs.current.get(epochKey) !== epoch) {
          return client.getQueryData<boolean>(key) ?? false;
        }
        const refreshed = result.entries.find(entry => entry.id === id);
        if (refreshed) client.setQueryData<RpcOutput<typeof list>>(queryKey(hostId), current => current && ({
          ...current, entries: current.entries.map(entry => entry.id === id
            ? { ...entry, quota: refreshed.quota, quotaIssue: refreshed.quotaIssue, quotaRefreshing: refreshed.quotaRefreshing } : entry),
        }));
        return !!refreshed?.quotaRefreshing;
      },
    };
  }) });
  const checking = queries.map(query => query.isFetching || query.data === true);
  return {
    checking: checking.some(Boolean),
    error: queries.find(query => query.error)?.error,
    checkingAccount: (id: string) => !!checking[entries.findIndex(entry => entry.id === id)],
    refresh: (id?: string) => queries.forEach((query, index) => {
      if (!id || entries[index]?.id === id) void query.refetch({ cancelRefetch: false });
    }),
  };
}

const problems = {
  "sign-in": "quotaSignIn", "agy-unavailable": "quotaAgy", "no-quota": "quotaUnavailable",
  network: "quotaNetwork", timeout: "quotaTimeout", error: "quotaFailed",
} as const satisfies Record<QuotaIssue, string>;
const periods = { "5h": "periodFiveHours", weekly: "periodWeekly", daily: "periodDaily", monthly: "periodMonthly" } as const;

export function quotaColor(theme: Theme, fraction: number | null) {
  if (fraction === null) return theme.colors.foregroundMuted;
  if (fraction <= 0.05) return theme.colors.statusDanger;
  if (fraction <= 0.2) return theme.colors.statusWarning;
  return theme.colors.statusSuccess;
}

export function AccountHeader({ entry, theme, current, surface = "raised", children }: {
  entry: Entry; theme: Theme; current?: boolean; surface?: "raised" | "inset"; children?: React.ReactNode;
}) {
  const { t } = useTranslation(messages);
  const k = kit(theme);
  const signedIn = selectable(entry);
  const status = entry.quotaIssue === "sign-in" ? t("sign-in") :
    entry.id === SYSTEM ? t("system") : t(entry.availability);
  const initial = entry.id === SYSTEM ? null : (entry.label.trim()[0] ?? "?").toUpperCase();
  const cutout = surface === "inset" ? k.c.inset : k.c.raised;
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
    <View style={{ width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center",
      backgroundColor: current ? k.tone("accent").soft : surface === "inset" ? k.c.well : k.c.inset,
      borderWidth: current ? 1 : 0, borderColor: current ? k.tone("accent").line : "transparent" }}>
      {initial ? <Text style={{ color: current ? k.tone("accent").fg : k.c.fg, fontSize: 16, fontWeight: "700" }}>{initial}</Text>
        : <Icon name="Monitor" size={18} color={current ? k.tone("accent").fg : k.c.muted} />}
      <View style={{ position: "absolute", right: -2, bottom: -2, width: 12, height: 12, borderRadius: 6, borderWidth: 2, borderColor: cutout,
        backgroundColor: signedIn ? theme.colors.statusSuccess : entry.quotaIssue === "sign-in" ? theme.colors.statusWarning : k.c.faint }} />
    </View>
    <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <Text numberOfLines={1} style={[font.title, { color: k.c.fg, flexShrink: 1 }]}>{entry.label}</Text>
        {current ? <Badge theme={theme} size="xs" variant="solid" tone="accent" icon="Star" label={t("defaultBadge")} /> : null}
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
        <Badge theme={theme} size="xs" dot tone={signedIn ? "success" : entry.quotaIssue === "sign-in" ? "warning" : "neutral"} label={status} />
        {entry.quota?.plan ? <Badge theme={theme} size="xs" variant="outline" label={entry.quota.plan} /> : null}
      </View>
      {!!entry.note && <Text numberOfLines={2} style={[font.small, { color: k.c.muted }]}>{entry.note}</Text>}
    </View>
    {children}
  </View>;
}

export function Quotas({ entry, theme, checking = false, model, surface = "raised" }: {
  entry?: Entry; theme: Theme; checking?: boolean; model?: string | null; surface?: "raised" | "inset";
}) {
  const { t, locale } = useTranslation(messages);
  const k = kit(theme);
  const value = entry?.quota;
  const problem = entry?.quotaIssue && t(problems[entry.quotaIssue]);
  const muted = { color: k.c.muted, fontSize: 12 } as const;
  if (!value) return checking
    ? <View style={{ gap: 8 }}><Skeleton theme={theme} width="35%" height={10} /><Skeleton theme={theme} height={6} round /><Skeleton theme={theme} height={6} round /></View>
    : <Notice theme={theme} tone={problem ? "warning" : "neutral"} icon={problem ? undefined : "Gauge"} body={problem ?? t("noQuota")} />;
  const groups = groupQuotaWindows(value.windows, model);
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const dateTime = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const observed = dateTime.format(new Date(value.observedAt));
  return <View style={{ gap: 10 }}>
    {groups.length === 0 && <Text style={muted}>{t("noModelQuota")}</Text>}
    {groups.map(({ pool, label: name, buckets }) => <View key={pool} style={{ gap: 8, padding: 12, borderRadius: 10,
      backgroundColor: surface === "inset" ? k.c.well : k.c.inset }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <Text accessibilityRole="header" style={[font.label, { flexShrink: 1, color: k.c.fg }]}>{name}</Text>
        <Text style={[font.micro, { color: k.c.muted }]}>{t("remainingLabel")}</Text>
      </View>
      {buckets.map(bucket => {
        const period = periods[bucket.period as keyof typeof periods];
        const label = period ? t(period) : bucket.label;
        const amount = bucket.remaining === null ? "—" : percent.format(bucket.remaining);
        const reset = bucket.resetAt ? t("resetsAt", { time: dateTime.format(new Date(bucket.resetAt)) }) : null;
        const low = bucket.remaining !== null && bucket.remaining <= 0.2;
        // Tremor ProgressBar's horizontal track + trailing value (MIT). License in client/licenses.
        return <View key={bucket.id} accessible accessibilityRole="progressbar"
          accessibilityLabel={[name, label, t("remainingLabel"), reset].filter(Boolean).join(" · ")}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={bucket.remaining === null ? undefined : bucket.remaining * 100}
          aria-valuetext={bucket.remaining === null ? t("unknownRemaining") : amount}
          style={{ gap: 5 }}>
          <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
            <Text style={[font.small, { color: k.c.fg, fontWeight: "500" }]}>{label}</Text>
            {reset ? <Text numberOfLines={1} style={[font.caption, tabular, { color: k.c.faint, flex: 1 }]}>{reset}</Text> : <View style={{ flex: 1 }} />}
            <Text style={[tabular, { fontSize: 14, fontWeight: "600", color: low ? quotaColor(theme, bucket.remaining) : k.c.fg }]}>{amount}</Text>
          </View>
          <Meter theme={theme} height={6} value={bucket.remaining !== null && Number.isFinite(bucket.remaining) ? bucket.remaining : null}
            color={quotaColor(theme, bucket.remaining)} />
        </View>;
      })}
    </View>)}
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: value.source === "agy" && !checking && !problem ? theme.colors.statusSuccess : k.c.faint }} />
      <Text style={[font.caption, tabular, { color: k.c.muted }]}>
        {t(value.source === "agy" && !checking && !problem ? "liveReading" : "history", { time: observed })}
      </Text>
    </View>
    {!!problem && !checking && <Notice theme={theme} tone="warning" body={problem} />}
  </View>;
}

export function RefreshButton({ theme, busy, onPress, iconOnly = false }: {
  theme: Theme; busy: boolean; onPress(): void; iconOnly?: boolean;
}) {
  const { t } = useTranslation(messages);
  return iconOnly
    ? <IconButton theme={theme} icon="RefreshCw" label={t("refreshQuota")} busy={busy} onPress={onPress} variant="outline" size={34} />
    : <Button theme={theme} icon="RefreshCw" label={t("refresh")} accessibilityLabel={t("refreshQuota")} busy={busy} onPress={onPress} />;
}
