import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, useTranslation, type PluginHostProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { RpcOutput } from "@getpaseo/plugin";
import { list, refreshQuotas, SYSTEM, type QuotaIssue } from "../shared/accounts";
import { messages } from "./messages";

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
  const queries = useQueries({ queries: entries.map(({ id }) => {
    const key = ["kit-agy-quotas", hostId, id];
    return {
      queryKey: key, staleTime: 60_000, retry: false,
      refetchInterval: (query: { state: { data?: boolean } }) => query.state.data ? 2_000 : 90_000,
      queryFn: async () => {
        const followingProbe = client.getQueryData<boolean>(key) === true;
        const result = await rpc({ accountId: id, force: !followingProbe });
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
      if (!id || entries[index].id === id) void query.refetch({ cancelRefetch: false });
    }),
  };
}

const problems = {
  "sign-in": "quotaSignIn", "agy-unavailable": "quotaAgy", "no-quota": "quotaUnavailable",
  network: "quotaNetwork", timeout: "quotaTimeout", error: "quotaFailed",
} as const satisfies Record<QuotaIssue, string>;
const periods = { "5h": "periodFiveHours", weekly: "periodWeekly", daily: "periodDaily", monthly: "periodMonthly" } as const;

function resetCountdown(until: string | null) {
  if (!until) return null;
  const minutes = Math.ceil((Date.parse(until) - Date.now()) / 60_000);
  if (!Number.isFinite(minutes) || minutes <= 0) return null;
  if (minutes < 60) return { key: "resetInMinutes", remaining: minutes } as const;
  if (minutes < 1440) return { key: "resetInHours", remaining: Math.ceil(minutes / 60) } as const;
  return { key: "resetInDays", remaining: Math.ceil(minutes / 1440) } as const;
}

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
  const target = model?.toLowerCase();
  const modelWindows = target ? value.windows.filter(({ pool }) =>
    /claude|gpt|third.party/i.test(target) ? /claude|gpt|third.party/i.test(pool) : /gemini/i.test(pool)) : [];
  const windows = modelWindows.length ? modelWindows : value.windows;
  const groups = new Map<string, typeof windows>();
  for (const bucket of windows) groups.set(bucket.pool, [...(groups.get(bucket.pool) ?? []), bucket]);
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const observed = new Intl.DateTimeFormat(locale,
    { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(value.observedAt));
  return <View style={{ gap: 12 }}>
    {[...groups].map(([group, buckets]) => <View key={group} style={{ gap: 9 }}>
      <Text accessibilityRole="header" style={{ color: theme.colors.foreground, fontWeight: "600", fontSize: 13 }}>
        {/gemini/i.test(group) ? "Gemini" : /claude|gpt|third.party/i.test(group) ? "Claude / GPT" : group}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {buckets.map(bucket => {
          const period = periods[bucket.period as keyof typeof periods];
          const label = period ? t(period) : bucket.label;
          const reset = resetCountdown(bucket.resetAt);
          const color = quotaColor(theme, bucket.remaining);
          const amount = bucket.remaining === null ? "—" : percent.format(bucket.remaining);
          return <View key={bucket.id} style={{ flex: 1, flexBasis: "44%", minWidth: 98, gap: 5, borderRadius: 8,
            backgroundColor: theme.colors.surface1, borderWidth: 1, borderColor: theme.colors.border, padding: 10 }}>
            <Text style={muted}>{label}</Text>
            <Text style={{ fontSize: 22, color: theme.colors.foreground, fontWeight: "600", letterSpacing: -0.6,
              fontVariant: ["tabular-nums"] }}>{amount}</Text>
            <View accessibilityRole="progressbar" accessibilityLabel={group + " · " + label}
              accessibilityValue={bucket.remaining === null ? { text: t("quotaUnavailable") } :
                { min: 0, max: 100, now: Math.round(bucket.remaining * 100) }}
              style={{ height: 4, marginTop: 3, borderRadius: 2, backgroundColor: theme.colors.surface2, overflow: "hidden" }}>
              {bucket.remaining !== null && <View style={{ height: 4, borderRadius: 2, backgroundColor: color, width: `${bucket.remaining * 100}%` }} />}
            </View>
            {reset && <Text style={{ ...muted, fontSize: 11 }}>{t(reset.key, { remaining: reset.remaining })}</Text>}
          </View>;
        })}
      </View>
    </View>)}
    <Text style={{ ...muted, fontSize: 11 }}>
      {checking ? t("checkingQuota") : t(value.source === "agy" && !problem ? "liveReading" : "history", { time: observed })}
    </Text>
    {!!problem && <Text accessibilityLiveRegion="polite" style={{ ...muted, color: theme.colors.statusWarning }}>{problem}</Text>}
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
