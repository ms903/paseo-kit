import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Select } from "@getpaseo/plugin/client/ui";
import { canonicalRequestSession, requestsRpc, type RequestFilters, type RequestPage } from "../shared/requests";
import { REQUEST_TABLE_MIN_WIDTH, RequestTable } from "./request-table";
import { useRequestText } from "./request-messages";
import { Tabs } from "./tremor/blocks";
import { agentLabel } from "./format";

/** Agy Powertools' search + scoped filters + dense ledger, adapted to Paseo surfaces. */
export function RequestRecords({ theme, host, layout, navigation, params }: PluginScreenProps) {
  const { t } = useRequestText(), rpc = useRpc(requestsRpc), force = useRef(false);
  const [width, setWidth] = useState(layout.compact ? 360 : 1080);
  const [text, setText] = useState("");
  const initialSession = params.session ? canonicalRequestSession(params.provider ?? "", params.session) : undefined;
  const [filters, setFilters] = useState<RequestFilters>({
    provider: ["antigravity", "codex", "grok"].includes(params.provider) ? params.provider as RequestFilters["provider"] : undefined,
    session: initialSession,
    range: initialSession ? "90d" : "7d", result: "all", order: "newest", offset: 0,
  });
  const change = (patch: Partial<RequestFilters>) => setFilters(old => ({ ...old, ...patch, offset: 0 }));
  useEffect(() => {
    const nextSearch = text.trim() || undefined;
    const timer = setTimeout(() => setFilters(old => (
      old.search === nextSearch ? old : { ...old, search: nextSearch, offset: 0 }
    )), 220);
    return () => clearTimeout(timer);
  }, [text]);
  const query = useQuery({ queryKey: ["usage-requests", host.id, filters],
    queryFn: () => { const refresh = force.current; force.current = false; return rpc({ ...filters, refresh }); },
    placeholderData: (prev) => prev,
    staleTime: 20_000, gcTime: 60_000, retry: false, refetchIntervalInBackground: false,
    refetchInterval: ({ state }) => state.data?.indexing ? 2_000 : 30_000,
  });
  const data = query.data, compact = layout.compact || width < 720;
  const refresh = () => { force.current = true; void query.refetch(); };
  const shortSession = (id: string) => (id.length > 14 ? id.slice(0, 6) + "…" + id.slice(-4) : id);
  const options = (
    all: string,
    entries: { value: string; label: string; description?: string }[],
    value?: string,
    fallback?: { label: string; description?: string },
  ) => [
    { value: "", label: all },
    ...(value && !entries.some(entry => entry.value === value)
      ? [{ value, label: fallback?.label ?? value, ...(fallback?.description ? { description: fallback.description } : {}) }]
      : []),
    ...entries,
  ];
  const controls = (result: RequestPage) => <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, marginRight: 5, fontVariant: ["tabular-nums"] }}>
      {result.total ? `${result.offset + 1}–${Math.min(result.offset + result.pageSize, result.total)} / ${result.total.toLocaleString()}` : "0"}
    </Text>
    {([false, true] as const).map(next => {
      const offset = result.offset + (next ? result.pageSize : -result.pageSize);
      const disabled = query.isFetching || offset < 0 || offset >= result.total;
      return <Pressable key={String(next)} accessibilityRole="button" accessibilityLabel={t(next ? "next" : "previous")}
        accessibilityState={{ disabled }} disabled={disabled} onPress={() => setFilters(old => ({ ...old, offset }))}
        style={{ padding: 6, minWidth: 32, minHeight: 32, alignItems: "center", justifyContent: "center", borderWidth: 1,
          borderColor: theme.colors.border, borderRadius: 6, opacity: disabled ? 0.35 : 1, backgroundColor: theme.colors.surface1 }}>
        <Icon name={next ? "ChevronRight" : "ChevronLeft"} size={14} color={theme.colors.foreground} />
      </Pressable>;
    })}
  </View>;
  return <View testID="request-ledger" style={{ gap: 12 }} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
        <Text accessibilityRole="header" style={{ color: theme.colors.foreground, fontSize: 19, fontWeight: "600", letterSpacing: -0.4 }}>{t("requests")}</Text>
        {data && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{data.total.toLocaleString()} {t("entries")}</Text>}
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={t("refresh")} accessibilityState={{ busy: query.isFetching || !!data?.indexing }}
        disabled={query.isFetching || data?.indexing} onPress={refresh}
        style={{ width: 34, height: 34, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 7, alignItems: "center", justifyContent: "center" }}>
        {query.isFetching ? <ActivityIndicator size="small" color={theme.colors.accent} /> : <Icon name="RefreshCw" size={15} color={theme.colors.foregroundMuted} />}
      </Pressable>
    </View>
    <View style={{ alignSelf: "flex-start", maxWidth: "100%" }}>
      <Tabs theme={theme} label={t("all")} solid dense selected={filters.provider ?? "all"}
        items={[{ key: "all", text: t("all") }, { key: "antigravity", text: "Antigravity" }, { key: "codex", text: "Codex" }, { key: "grok", text: "Grok" }]}
        onSelect={value => change({ provider: value === "all" ? undefined : value as RequestFilters["provider"], model: undefined, account: undefined, session: undefined })} />
    </View>
    <View testID="request-filters" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flexGrow: 1, minWidth: compact ? "100%" : 220,
        borderWidth: 1, borderColor: theme.colors.border, borderRadius: 7, backgroundColor: theme.colors.surface1, paddingHorizontal: 10, height: 36 }}>
        <Icon name="Search" size={14} color={theme.colors.foregroundMuted} />
        <TextInput accessibilityLabel={t("search")} value={text} maxLength={200} onChangeText={setText} placeholder={t("search")}
          placeholderTextColor={theme.colors.foregroundMuted} style={{ flex: 1, minWidth: 0, color: theme.colors.foreground, fontSize: 12, padding: 0 }} />
      </View>
      <Select title={t("range")} icon="Calendar" value={filters.range} options={[
        { value: "24h", label: t("day") }, { value: "7d", label: t("week") }, { value: "30d", label: t("month") }, { value: "90d", label: t("quarter") },
      ]} onValueChange={({ value }) => change({ range: value })} />
      <Select title={t("model")} icon="Bot" value={filters.model ?? ""} options={options(t("allModels"),
        data?.models.map(model => ({ value: model, label: model })) ?? [], filters.model)} onValueChange={({ value }) => change({ model: value || undefined })} />
      {(!!data?.accounts.length || filters.account) && <Select title={t("account")} icon="UserRound" value={filters.account ?? ""}
        options={options(t("allAccounts"), data?.accounts.map(account => ({ value: account.id, label: account.label })) ?? [], filters.account)}
        onValueChange={({ value }) => change({ account: value || undefined })} />}
      <Select title={t("session")} icon="MessagesSquare" value={filters.session && filters.provider ? JSON.stringify([filters.provider, filters.session]) : filters.session ?? ""}
        options={options(
          t("allSessions"),
          data?.sessions.map(session => ({
            value: JSON.stringify([session.provider, session.id]),
            label: agentLabel(session.provider) + " · " + (session.label === session.id ? shortSession(session.id) : session.label),
            description: session.id,
          })) ?? [],
          filters.session && filters.provider ? JSON.stringify([filters.provider, filters.session]) : filters.session,
          filters.session
            ? {
                label: filters.provider ? `${agentLabel(filters.provider)} · ${shortSession(filters.session)}` : shortSession(filters.session),
                description: filters.session,
              }
            : undefined,
        )}
        onValueChange={({ value }) => {
          if (!value) change({ session: undefined });
          else {
            try {
              const [provider, session] = JSON.parse(value) as [RequestFilters["provider"], string];
              if (["antigravity", "codex", "grok"].includes(provider ?? "") && typeof session === "string")
                change({ provider, session, ...(provider !== filters.provider ? { model: undefined, account: undefined } : {}) });
              else change({ session: value });
            } catch { change({ session: value }); }
          }
        }} />
      <Select title={t("result")} icon="ListFilter" value={filters.result} options={[
        { value: "all", label: t("allResults") }, { value: "success", label: t("success") }, { value: "recorded", label: t("recorded") },
        { value: "error", label: t("error") }, { value: "cache", label: t("anomalies") },
      ]} onValueChange={({ value }) => change({ result: value })} />
      <Select title={t("order")} icon="ArrowDownUp" value={filters.order} options={[
        { value: "newest", label: t("newest") }, { value: "oldest", label: t("oldest") }, { value: "cache", label: t("lowestCache") },
      ]} onValueChange={({ value }) => change({ order: value })} />
    </View>
    {query.error && <Pressable accessibilityRole="button" onPress={refresh} style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36 }}>
      <Icon name="CircleAlert" size={14} color={theme.colors.statusDanger} />
      <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{t("failed")} · {t("retry")}</Text>
    </Pressable>}
    {data && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
      <View style={{ flex: 1, gap: 3 }}>
        {data.indexing && <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.accent, fontSize: 11 }}>
          {t("indexing")}{data.sources ? ` · ${data.scanned} / ${data.sources} ${t("sources")}` : "…"}
        </Text>}
        {!!data.skipped && <Text style={{ color: theme.colors.statusWarning, fontSize: 11 }}>{t("skipped")} · {data.skipped}</Text>}
      </View>
      {controls(data)}
    </View>}
    {query.isPending ? <View style={{ alignItems: "center", padding: 32 }}><ActivityIndicator color={theme.colors.accent} /></View> :
      data?.rows.length ? compact ? <RequestTable key={host.id + ":" + JSON.stringify(filters)} theme={theme} rows={data.rows} compact
        openAgent={agentId => navigation?.openAgent({ agentId, serverId: host.id })} /> :
        <ScrollView horizontal contentContainerStyle={{ flexGrow: 1 }} style={{ maxWidth: "100%" }}>
          <View style={{ flex: 1, minWidth: Math.max(width, REQUEST_TABLE_MIN_WIDTH) }}><RequestTable key={host.id + ":" + JSON.stringify(filters)} theme={theme} rows={data.rows}
            compact={false} openAgent={agentId => navigation?.openAgent({ agentId, serverId: host.id })} /></View>
        </ScrollView> : data && !data.indexing ? <View style={{ paddingVertical: 42, gap: 6, alignItems: "center" }}>
          <Icon name="ListFilter" size={22} color={theme.colors.foregroundMuted} />
          <Text style={{ color: theme.colors.foreground, fontSize: 14 }}>{t("empty")}</Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{t("noSource")}</Text>
        </View> : null}
    {data && data.total > data.pageSize && <View style={{ alignItems: "flex-end" }}>{controls(data)}</View>}
  </View>;
}
