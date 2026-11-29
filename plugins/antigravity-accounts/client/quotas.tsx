import { Fragment } from "react";
import { Pressable, Text, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, useTranslation, type PluginHostProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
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

export function useQuotaPanel(hostId: string, enabled = true) {
  const rpc = useRpc(refreshQuotas);
  const client = useQueryClient();
  const toast = useToast();
  const updated = async () => { await client.invalidateQueries({ queryKey: queryKey(hostId), exact: true }); };
  const background = useQuery({
    queryKey: ["kit-agy-quotas", hostId], enabled, staleTime: 60_000, refetchInterval: 90_000, retry: false,
    queryFn: async () => {
      const result = await rpc({});
      await updated();
      return result;
    },
  });
  const action = useMutation({
    mutationFn: (accountId?: string) => rpc({ accountId, force: true }),
    onSuccess: updated,
    onError: (error) => toast.error(error.message),
  });
  return { checking: background.isFetching || action.isPending, error: background.error,
    checkingAccount: (id: string) => background.isFetching ||
      (action.isPending && (!action.variables || action.variables === id)),
    refresh: (accountId?: string) => action.mutate(accountId) };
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
    {[...groups].map(([group, buckets]) => <Fragment key={group}>
      <View style={{ gap: 7 }}>
        <Text style={{ ...muted, fontWeight: "600" }}>
          {/gemini/i.test(group) ? "Gemini" : /claude|gpt|third.party/i.test(group) ? "Claude / GPT" : group}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 12, rowGap: 8 }}>
          {buckets.map((bucket) => {
            const label = periods[bucket.period as keyof typeof periods];
            const reset = resetCountdown(bucket.resetAt);
            const color = quotaColor(theme, bucket.remaining);
            return <View key={bucket.id} style={{ flexGrow: 1, flexBasis: "43%", minWidth: 100, gap: 5 }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 7 }}>
                <Text numberOfLines={1} style={{ ...muted, flex: 1 }}>{label ? t(label) : bucket.label}</Text>
                <Text style={{ fontSize: 14, fontWeight: "700", fontVariant: ["tabular-nums"], color }}>
                  {bucket.remaining === null ? "—" : percent.format(bucket.remaining)}
                </Text>
              </View>
              <View accessibilityRole="progressbar" accessibilityLabel={bucket.label}
                accessibilityValue={bucket.remaining === null ? { text: t("quotaUnavailable") } :
                  { min: 0, max: 100, now: Math.round(bucket.remaining * 100) }}
                style={{ height: 4, borderRadius: 2, backgroundColor: theme.colors.surface2, overflow: "hidden" }}>
                {bucket.remaining !== null && <View style={{ height: 4, borderRadius: 2, backgroundColor: color, width: `${bucket.remaining * 100}%` }} />}
              </View>
              {reset && <Text style={{ ...muted, fontSize: 10 }} numberOfLines={1}>
                {t(reset.key, { remaining: reset.remaining })}
              </Text>}
            </View>;
          })}
        </View>
      </View>
    </Fragment>)}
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
    style={({ pressed }) => ({ minHeight: 38, flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 9,
      opacity: busy ? 0.46 : pressed ? 0.7 : 1, borderRadius: 8, backgroundColor: theme.colors.surface2 })}>
    <Icon name="RefreshCw" size={15} color={theme.colors.accent} />
    {!iconOnly && <Text style={{ color: theme.colors.foreground, fontWeight: "600", fontSize: 12 }}>{t("refresh")}</Text>}
  </Pressable>;
}
