import { useEffect, useRef } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, useTranslation, type PluginHostProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { RpcOutput } from "@getpaseo/plugin";
import { list, refreshQuotas, SYSTEM, type QuotaIssue } from "../shared/accounts";
import { messages } from "./messages";
import { groupQuotaWindows } from "./quota-windows";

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

export function AccountHeader({ entry, theme, current, children }: {
  entry: Entry; theme: Theme; current?: boolean; children?: React.ReactNode;
}) {
  const { t } = useTranslation(messages);
  const signedIn = selectable(entry);
  const status = entry.quotaIssue === "sign-in" ? t("sign-in") :
    entry.id === SYSTEM ? t("system") : t(entry.availability);
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 11 }}>
    <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: theme.colors.surface2,
      alignItems: "center", justifyContent: "center" }}>
      <Icon name={entry.id === SYSTEM ? "Monitor" : "UserRound"} size={19} color={theme.colors.accent} />
    </View>
    <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
      <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 17, fontWeight: "700" }}>{entry.label}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: signedIn ? theme.colors.statusSuccess : theme.colors.foregroundMuted }} />
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, flexShrink: 1 }}>
          {[status, entry.quota?.plan, current && t("defaultBadge")].filter(Boolean).join(" · ")}
        </Text>
      </View>
      {!!entry.note && <Text numberOfLines={2} style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{entry.note}</Text>}
    </View>
    {children}
  </View>;
}

export function Quotas({ entry, theme, checking = false, model }: {
  entry?: Entry; theme: Theme; checking?: boolean; model?: string | null;
}) {
  const { t, locale } = useTranslation(messages);
  const value = entry?.quota;
  const problem = entry?.quotaIssue && t(problems[entry.quotaIssue]);
  const muted = { color: theme.colors.foregroundMuted, fontSize: 12 } as const;
  if (!value) return <Text accessibilityLiveRegion="polite" style={muted}>
    {checking ? t("checkingQuota") : problem ?? t("noQuota")}
  </Text>;
  const groups = groupQuotaWindows(value.windows, model);
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const dateTime = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const observed = dateTime.format(new Date(value.observedAt));
  return <View style={{ gap: 10 }}>
    {groups.length === 0 && <Text style={muted}>{t("noModelQuota")}</Text>}
    {groups.map(({ pool, label: name, buckets }) => <View key={pool} style={{ gap: 3 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
        <Text accessibilityRole="header" style={{ flexShrink: 1, color: theme.colors.foreground, fontWeight: "600", fontSize: 13 }}>{name}</Text>
        <Text style={{ ...muted, fontSize: 11 }}>{t("remainingLabel")}</Text>
      </View>
      {buckets.map(bucket => {
        const period = periods[bucket.period as keyof typeof periods];
        const label = period ? t(period) : bucket.label;
        const amount = bucket.remaining === null ? "—" : percent.format(bucket.remaining);
        const reset = bucket.resetAt ? t("resetsAt", { time: dateTime.format(new Date(bucket.resetAt)) }) : null;
        // Tremor ProgressBar's horizontal track + trailing value (MIT). License in client/licenses.
        return <View key={bucket.id} accessible accessibilityRole="progressbar"
          accessibilityLabel={[name, label, t("remainingLabel"), reset].filter(Boolean).join(" · ")}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={bucket.remaining === null ? undefined : bucket.remaining * 100}
          aria-valuetext={bucket.remaining === null ? t("unknownRemaining") : amount}
          style={{ flexDirection: "row", alignItems: "center", gap: 9, paddingVertical: 3 }}>
          <View style={{ flex: 3, minWidth: 0 }}>
            <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>{label}</Text>
            {reset && <Text style={{ ...muted, fontSize: 11 }}>{reset}</Text>}
          </View>
          <View style={{ flex: 2, height: 5, borderRadius: 3, overflow: "hidden",
            backgroundColor: bucket.remaining === null ? undefined : theme.colors.surface2 }}>
            {bucket.remaining !== null && Number.isFinite(bucket.remaining) && <View style={{ height: 5, borderRadius: 3,
              backgroundColor: quotaColor(theme, bucket.remaining), width: `${Math.max(0, Math.min(1, bucket.remaining)) * 100}%` }} />}
          </View>
          <Text style={{ minWidth: 51, textAlign: "right", fontSize: 14,
            color: bucket.remaining !== null && bucket.remaining <= 0.2 ? quotaColor(theme, bucket.remaining) : theme.colors.foreground,
            fontWeight: "600", fontVariant: ["tabular-nums"] }}>{amount}</Text>
        </View>;
      })}
    </View>)}
    <Text style={{ ...muted, fontSize: 11 }}>
      {t(value.source === "agy" && !checking && !problem ? "liveReading" : "history", { time: observed })}
    </Text>
    {!!problem && !checking && <Text accessibilityLiveRegion="polite" style={{ ...muted, color: theme.colors.statusWarning }}>{problem}</Text>}
  </View>;
}

export function RefreshButton({ theme, busy, onPress, iconOnly = false }: {
  theme: Theme; busy: boolean; onPress(): void; iconOnly?: boolean;
}) {
  const { t } = useTranslation(messages);
  return <Pressable accessibilityRole="button" accessibilityLabel={t("refreshQuota")} disabled={busy} onPress={onPress}
    style={({ pressed }) => ({ minWidth: 40, minHeight: 42, justifyContent: "center", flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 9,
      opacity: busy ? 0.46 : pressed ? 0.7 : 1, borderRadius: 8, backgroundColor: theme.colors.surface2 })}>
    {busy ? <ActivityIndicator size="small" color={theme.colors.accent} /> : <Icon name="RefreshCw" size={15} color={theme.colors.accent} />}
    {!iconOnly && <Text style={{ color: theme.colors.foreground, fontWeight: "600", fontSize: 12 }}>{t("refresh")}</Text>}
  </Pressable>;
}
