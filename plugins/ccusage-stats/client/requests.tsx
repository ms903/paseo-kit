import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { Pressable, ScrollView, Text, TextInput, View, type PressableStateCallbackType } from "react-native";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { AgentChat, Icon, Modal, Select, useToast } from "@getpaseo/plugin/client/ui";
import { canonicalRequestSession, type RequestFilters, type RequestPage } from "../shared/requests";
import { fleetHostError } from "./fleet-error";
import { useFleetRequests, type FleetScope } from "./fleet-data";
import { HostUnavailableNotice } from "./host-scope";
import { canNavigateToAgent, hasNativeComponent, ProviderGlyph } from "./provider-icon";
import { REQUEST_TABLE_MIN_WIDTH, RequestTable, requestTime, type RequestTableRow } from "./request-table";
import { formatFleetError } from "./messages";
import { useRequestText } from "./request-messages";
import { Tabs, toneColors } from "./tremor/blocks";
import { agentLabel, formatCost, formatPercent, formatTokens } from "./format";
import { Badge, Button, EmptyState, font, HostBadge, IconButton, kit, mix, motion, Notice, Skeleton, tabular } from "./ui-kit";

type HoverState = PressableStateCallbackType & { hovered?: boolean };

function formatSummaryCost(cost: number | null, unpricedRequests: number): string {
  if (cost === null || !Number.isFinite(cost)) return "—";
  return unpricedRequests > 0 ? `~${formatCost(cost)}` : formatCost(cost);
}

function parseProviderParam(provider?: string): RequestFilters["provider"] {
  return provider && ["antigravity", "codex", "grok"].includes(provider)
    ? provider as RequestFilters["provider"]
    : undefined;
}

export function createInitialRequestFilters(params: PluginScreenProps["params"]): RequestFilters {
  const treeAgentId = params.treeAgentId?.trim() || undefined;
  const provider = parseProviderParam(params.provider);
  const session = !treeAgentId && params.session
    ? canonicalRequestSession(params.provider ?? "", params.session)
    : undefined;
  return {
    treeAgentId,
    scope: "all",
    provider,
    session,
    range: treeAgentId || session ? "90d" : "7d",
    result: "all",
    order: "newest",
    offset: 0,
  };
}

/** Agy Powertools' search + scoped filters + dense ledger, adapted to Paseo surfaces. */
export function RequestRecords({
  theme,
  host,
  layout,
  navigation,
  params,
  scope,
  fleetQuery,
  controlledFilters,
}: PluginScreenProps & {
  scope?: FleetScope;
  fleetQuery?: ReturnType<typeof useFleetRequests>;
  controlledFilters?: {
    filters: RequestFilters;
    setFilters: Dispatch<SetStateAction<RequestFilters>>;
  };
}) {
  const { t, locale } = useRequestText(), toast = useToast();
  const effectiveScope: FleetScope = scope ?? (params.host || "all");
  const [width, setWidth] = useState(layout.compact ? 360 : 1080);
  const [text, setText] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [previewRow, setPreviewRow] = useState<RequestTableRow | null>(null);
  const openAgent = canNavigateToAgent(navigation)
    ? (agentId: string, targetHostId?: string) => navigation!.openAgent({ agentId, serverId: targetHostId ?? host.id })
    : undefined;
  const canPreview = hasNativeComponent(Modal) && hasNativeComponent(AgentChat);
  const [internalFilters, setInternalFilters] = useState<RequestFilters>(() => createInitialRequestFilters(params));
  const filters = controlledFilters?.filters ?? internalFilters;
  const setFilters = controlledFilters?.setFilters ?? setInternalFilters;
  const routeRef = useRef({
    treeAgentId: params.treeAgentId,
    provider: params.provider,
    session: params.session,
  });
  const scopeRef = useRef(effectiveScope);
  useEffect(() => {
    if (scopeRef.current !== effectiveScope) {
      scopeRef.current = effectiveScope;
      setPreviewRow(null);
      setFilters(old => (old.offset === 0 ? old : { ...old, offset: 0 }));
    }
  }, [effectiveScope]);
  useEffect(() => {
    const prev = routeRef.current;
    if (
      prev.treeAgentId === params.treeAgentId &&
      prev.provider === params.provider &&
      prev.session === params.session
    ) {
      return;
    }
    routeRef.current = {
      treeAgentId: params.treeAgentId,
      provider: params.provider,
      session: params.session,
    };
    const nextTreeAgentId = params.treeAgentId?.trim() || undefined;
    const nextProvider = parseProviderParam(params.provider);
    const nextSession = !nextTreeAgentId && params.session
      ? canonicalRequestSession(params.provider ?? "", params.session)
      : undefined;
    setFilters(old => ({
      ...old,
      treeAgentId: nextTreeAgentId,
      provider: nextProvider,
      session: nextSession,
      model: undefined,
      account: undefined,
      range: nextTreeAgentId || nextSession ? "90d" : old.range,
      offset: 0,
    }));
  }, [params.treeAgentId, params.provider, params.session]);
  const change = (patch: Partial<RequestFilters>) => setFilters(old => ({ ...old, ...patch, offset: 0 }));
  useEffect(() => {
    const nextSearch = text.trim() || undefined;
    const timer = setTimeout(() => setFilters(old => (
      old.search === nextSearch ? old : { ...old, search: nextSearch, offset: 0 }
    )), 220);
    return () => clearTimeout(timer);
  }, [text]);

  const internalQuery = useFleetRequests(host, effectiveScope, filters, !fleetQuery);
  const query = fleetQuery ?? internalQuery;
  const selectedHost = effectiveScope === "all" ? undefined : query.fleet.hosts.find(h => h.serverId === effectiveScope);
  const unavailableHost = selectedHost && selectedHost.status !== "ready" ? selectedHost : undefined;
  const data = unavailableHost ? undefined : query.data;
  const compact = layout.compact || width < 720;
  const k = kit(theme);
  const attributeHostErrors = effectiveScope === "all" && query.fleet.totalCount > 1;
  const showHost = attributeHostErrors ||
    Boolean(data?.rows.some(r => r.hostId && r.hostId !== host.id));

  const activeFilters = [
    Boolean(filters.treeAgentId),
    filters.scope !== "all",
    filters.model,
    filters.account,
    filters.session,
    filters.result !== "all",
    filters.order !== "newest",
    filters.range !== "7d",
  ]
    .filter(Boolean).length;
  const filtersOpen = !compact || showFilters;
  const refresh = () => { void query.refresh(); };
  const shortSession = (id: string) => (id.length > 14 ? id.slice(0, 6) + "…" + id.slice(-4) : id);
  const treeMeta = filters.treeAgentId && data?.tree?.agentId === filters.treeAgentId ? data.tree : undefined;
  const treeTitle = filters.treeAgentId ? (treeMeta?.title?.trim() || shortSession(filters.treeAgentId)) : null;
  const treeBadgeText = treeMeta
    ? treeMeta.subagentCount <= 0
      ? t("treeBadgeZero", { sessions: treeMeta.sessionCount })
      : treeMeta.subagentCount === 1
        ? (treeMeta.sessionCount === 1 ? t("treeBadgeOneOne") : t("treeBadgeOneMany", { sessions: treeMeta.sessionCount }))
        : (treeMeta.sessionCount === 1
          ? t("treeBadgeManyOne", { subagents: treeMeta.subagentCount })
          : t("treeBadgeMany", { subagents: treeMeta.subagentCount, sessions: treeMeta.sessionCount }))
    : null;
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
  const controls = (result: Pick<RequestPage, "total" | "offset" | "pageSize">) => <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
    <Text style={[font.caption, tabular, { color: k.c.muted, marginRight: 6 }]}>
      {result.total ? `${result.offset + 1}–${Math.min(result.offset + result.pageSize, result.total)} / ${result.total.toLocaleString(locale)}` : "0"}
    </Text>
    {([false, true] as const).map(next => {
      const offset = result.offset + (next ? result.pageSize : -result.pageSize);
      const disabled = query.isFetching || offset < 0 || offset >= result.total;
      return <IconButton key={String(next)} theme={theme} icon={next ? "ChevronRight" : "ChevronLeft"} label={t(next ? "next" : "previous")}
        disabled={disabled} variant="outline" size={compact ? 36 : 30} onPress={() => setFilters(old => ({ ...old, offset }))} />;
    })}
  </View>;

  const totals = data?.summary.totals;
  const byAccount = data?.summary.byAccount ?? [];
  const [accentInk, accentTint] = toneColors(theme, "blue");
  const cellBasis = width < 440 ? "45%" : compact ? "30%" : 112;
  const summaryCells = totals ? [
    { key: "requests", label: t("summaryRequests"), value: totals.requests.toLocaleString(locale) },
    { key: "tokens", label: t("summaryTokens"), value: formatTokens(totals.totalTokens) },
    { key: "cost", label: t("summaryCost"), value: formatSummaryCost(totals.cost, totals.unpricedRequests) },
    {
      key: "speed",
      label: t("summarySpeed"),
      value: totals.avgSpeed !== null && Number.isFinite(totals.avgSpeed) ? `${totals.avgSpeed.toFixed(1)} tok/s` : "—",
    },
    { key: "ttft", label: t("summaryTtft"), value: requestTime(totals.avgTtftMs) },
    {
      key: "cache",
      label: t("summaryCache"),
      value: totals.cacheHitRate !== null && Number.isFinite(totals.cacheHitRate) ? formatPercent(totals.cacheHitRate) : "—",
    },
  ] : null;
  const previewHostId = previewRow?.hostId ?? host.id;

  return <View testID="request-ledger" style={{ gap: 14 }} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8, flexShrink: 1 }}>
        <Text accessibilityRole="header" style={[font.heading, { color: k.c.fg }]}>{t("requests")}</Text>
        {data && <Text style={[font.small, tabular, { color: k.c.muted }]}>{data.total.toLocaleString(locale)} {t("entries")}</Text>}
      </View>
      <IconButton theme={theme} icon="RefreshCw" label={t("refresh")} busy={query.isFetching} disabled={data?.indexing || !!unavailableHost}
        variant="outline" size={compact ? 40 : 32} onPress={refresh} />
    </View>
    {unavailableHost ? (
      <HostUnavailableNotice theme={theme} host={unavailableHost} />
    ) : (
      <>
        <View style={{ alignSelf: compact ? "stretch" : "flex-start", maxWidth: "100%" }}>
          <Tabs theme={theme} label={t("all")} solid dense fit={!compact} selected={filters.provider ?? "all"}
            items={[{ key: "all", text: t("all") }, { key: "antigravity", text: "Antigravity" }, { key: "codex", text: "Codex" }, { key: "grok", text: "Grok" }]}
            onSelect={value => change({ provider: value === "all" ? undefined : value as RequestFilters["provider"], model: undefined, account: undefined, session: undefined })} />
        </View>
        <View testID="request-filters" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexGrow: 1, flexBasis: compact ? 0 : 240, minWidth: compact ? 0 : 220,
            borderWidth: 1, borderColor: k.c.lineSoft, borderRadius: 8, backgroundColor: k.c.well, paddingHorizontal: 10, height: compact ? 40 : 34 }}>
            <Icon name="Search" size={14} color={k.c.muted} />
            <TextInput accessibilityLabel={t("search")} value={text} maxLength={200} onChangeText={setText} placeholder={t("search")}
              placeholderTextColor={k.c.faint} style={{ flex: 1, minWidth: 0, color: k.c.fg, fontSize: compact ? 15 : 12, padding: 0 }} />
            {text ? <Pressable accessibilityRole="button" accessibilityLabel={t("clearSearch")} onPress={() => setText("")} hitSlop={8}>
              <Icon name="CircleX" size={14} color={k.c.muted} />
            </Pressable> : null}
          </View>
          {compact ? <Pressable accessibilityRole="button" accessibilityState={{ expanded: showFilters }} accessibilityLabel={t("filters")}
            onPress={() => setShowFilters(open => !open)}
            style={({ pressed }) => [{ height: 40, paddingHorizontal: 12, borderRadius: 8, flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1,
              borderColor: showFilters || activeFilters ? mix(k.c.accent, k.c.raised, 0.5) : k.c.line,
              backgroundColor: pressed ? k.c.press : showFilters ? k.tone("accent").soft : k.c.raised }, motion()]}>
            <Icon name="SlidersHorizontal" size={14} color={activeFilters ? k.c.accent : k.c.muted} />
            <Text style={[font.small, { fontWeight: "600", color: k.c.fg }]}>{t("filters")}</Text>
            {activeFilters ? <View style={{ minWidth: 18, height: 18, paddingHorizontal: 5, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: k.c.accent }}>
              <Text style={[font.caption, tabular, { color: k.c.onAccent, fontWeight: "700" }]}>{activeFilters}</Text>
            </View> : null}
          </Pressable> : null}
        </View>
        {filtersOpen ? <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: compact ? -4 : -6 }}>
          <Select title={t("range")} icon="Calendar" value={filters.range} options={[
            { value: "24h", label: t("day") }, { value: "7d", label: t("week") }, { value: "30d", label: t("month") }, { value: "90d", label: t("quarter") },
          ]} onValueChange={({ value }) => change({ range: value })} />
          <Select title={t("scope")} icon="GitBranch" value={filters.scope ?? "all"} options={[
            { value: "all", label: t("allScopes") },
            { value: "main", label: t("mainScope") },
            { value: "subagent", label: t("subagentScope") },
          ]} onValueChange={({ value }) => change({ scope: value })} />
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
                label: agentLabel(session.provider, locale) + " · " + (session.label === session.id ? shortSession(session.id) : session.label),
                description: session.id,
              })) ?? [],
              filters.session && filters.provider ? JSON.stringify([filters.provider, filters.session]) : filters.session,
              filters.session
                ? {
                    label: filters.provider ? `${agentLabel(filters.provider, locale)} · ${shortSession(filters.session)}` : shortSession(filters.session),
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
                    change({ treeAgentId: undefined, provider, session, ...(provider !== filters.provider ? { model: undefined, account: undefined } : {}) });
                  else change({ treeAgentId: undefined, session: value });
                } catch { change({ treeAgentId: undefined, session: value }); }
              }
            }} />
          <Select title={t("result")} icon="ListFilter" value={filters.result} options={[
            { value: "all", label: t("allResults") }, { value: "success", label: t("success") }, { value: "recorded", label: t("recorded") },
            { value: "error", label: t("error") }, { value: "cache", label: t("anomalies") },
          ]} onValueChange={({ value }) => change({ result: value })} />
          <Select title={t("order")} icon="ArrowDownUp" value={filters.order} options={[
            { value: "newest", label: t("newest") }, { value: "oldest", label: t("oldest") }, { value: "cache", label: t("lowestCache") },
          ]} onValueChange={({ value }) => change({ order: value })} />
        </View> : null}

        {filters.treeAgentId && treeTitle ? (
          <View
            testID="request-tree-banner"
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: k.tone("accent").line,
              backgroundColor: k.tone("accent").soft,
            }}
          >
            <View style={{ flex: 1, minWidth: 200, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 7 }}>
              <Icon name="GitBranch" size={14} color={k.tone("accent").fg} />
              <Text style={[font.caption, { fontWeight: "600", color: k.tone("accent").fg }]}>{t("treeScopeLabel")}</Text>
              <Text style={{ color: k.c.faint, fontSize: 12 }}>·</Text>
              <Text numberOfLines={1} style={[font.small, { fontWeight: "600", color: k.c.fg, flexShrink: 1 }]}>{treeTitle}</Text>
              {treeBadgeText ? <Badge theme={theme} size="xs" tone="accent" variant="outline" label={treeBadgeText} /> : null}
            </View>
            <Button
              theme={theme}
              testID="request-clear-tree"
              size="sm"
              variant="secondary"
              icon="X"
              label={t("clearTreeScope")}
              onPress={() => change({ treeAgentId: undefined })}
            />
          </View>
        ) : null}

        {query.partialError && !query.error ? (
          <Notice
            theme={theme}
            testID="request-partial-error"
            tone="warning"
            body={t("partialHostsWarning", { error: formatFleetError(query.partialError, locale) })}
          />
        ) : null}

        {summaryCells ? (
          <View
            testID="request-summary"
            style={{ borderRadius: 14, borderWidth: 1, borderColor: k.c.lineSoft, backgroundColor: k.c.raised, overflow: "hidden" }}
          >
            <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
              {summaryCells.map((cell, index) => (
                <View
                  key={cell.key}
                  style={{
                    flexBasis: cellBasis,
                    flexGrow: 1,
                    minWidth: 0,
                    paddingHorizontal: compact ? 12 : 16,
                    paddingVertical: compact ? 10 : 14,
                    gap: 4,
                    borderLeftWidth: index > 0 && !compact ? 1 : 0,
                    borderTopWidth: compact && index >= (width < 440 ? 2 : 3) ? 1 : 0,
                    borderColor: k.c.lineSoft,
                  }}
                >
                  <Text numberOfLines={1} style={[font.micro, { color: k.c.muted }]}>
                    {cell.label}
                  </Text>
                  <Text
                    adjustsFontSizeToFit
                    numberOfLines={1}
                    style={[tabular, { fontSize: compact ? 17 : 20, lineHeight: compact ? 22 : 25, letterSpacing: -0.4, fontWeight: "600",
                      color: cell.key === "cost" && (totals?.unpricedRequests ?? 0) > 0 ? k.tone("warning").fg : k.c.fg }]}
                  >
                    {cell.value}
                  </Text>
                  {cell.key === "cost" && (totals?.unpricedRequests ?? 0) > 0 ? <View style={{ alignSelf: "flex-start" }}><Badge theme={theme} size="xs" tone="warning" label={t("partialCost")} /></View> : null}
                  {cell.key === "cache" && totals?.cacheHitRate !== null && totals?.cacheHitRate !== undefined && Number.isFinite(totals.cacheHitRate) ? (
                    <View style={{ height: 3, borderRadius: 2, backgroundColor: k.c.track, overflow: "hidden", marginTop: 2 }}>
                      <View style={{ height: 3, width: `${Math.max(0, Math.min(1, totals.cacheHitRate)) * 100}%`, borderRadius: 2,
                        backgroundColor: totals.cacheHitRate < 0.5 ? k.tone("warning").solid : k.tone("success").solid }} />
                    </View>
                  ) : null}
                </View>
              ))}
            </View>

            {byAccount.length > 0 ? (
              <View
                testID="request-account-pills"
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: compact ? 12 : 16,
                  paddingVertical: 10,
                  borderTopWidth: 1,
                  borderTopColor: k.c.lineSoft,
                  backgroundColor: k.c.well,
                }}
              >
                <Text style={[font.micro, { color: k.c.muted, marginRight: 4 }]}>{t("byAccount")}</Text>
                {byAccount.map((item) => {
                  const isUnattributed = item.id === "~unknown";
                  const active = filters.account === item.id;
                  const canFilter = !isUnattributed || active;
                  const displayLabel = isUnattributed && item.label === "Unattributed" ? t("unattributed") : item.label;
                  const costText = formatSummaryCost(item.cost, item.unpricedRequests);
                  return (
                    <Pressable
                      key={item.id}
                      testID={`request-account-pill-${item.id}`}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active, disabled: !canFilter }}
                      disabled={!canFilter}
                      onPress={() => change({ account: active ? undefined : item.id })}
                      style={({ hovered, pressed }: HoverState) => [{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        minHeight: compact ? 34 : 28,
                        paddingHorizontal: 10,
                        borderRadius: 999,
                        borderWidth: 1,
                        borderColor: active ? accentInk : k.c.lineSoft,
                        backgroundColor: active
                          ? accentTint
                          : canFilter && pressed ? k.c.press : canFilter && hovered ? k.c.hover : k.c.raised,
                      }, motion()]}
                    >
                      <Icon name={isUnattributed ? "CircleHelp" : "UserRound"} size={12} color={active ? accentInk : k.c.muted} />
                      <Text numberOfLines={1} style={{ fontSize: 12, fontWeight: active ? "600" : "500", color: isUnattributed ? k.c.muted : k.c.fg }}>
                        {displayLabel}
                      </Text>
                      <Text style={[tabular, { fontSize: 11, color: k.c.muted }]}>{item.requests.toLocaleString(locale)}</Text>
                      <Text style={[tabular, { fontSize: 11, fontWeight: "600", color: item.unpricedRequests > 0 ? k.tone("warning").fg : k.c.fg }]}>{costText}</Text>
                      {active ? <Icon name="X" size={12} color={accentInk} /> : null}
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
          </View>
        ) : query.isPending && !data ? (
          <View style={{ flexDirection: "row", gap: 10 }}>
            {[0, 1, 2].map(i => <View key={i} style={{ flex: 1, gap: 6, padding: 14, borderRadius: 12, backgroundColor: k.c.raised, borderWidth: 1, borderColor: k.c.lineSoft }}>
              <Skeleton theme={theme} width="50%" height={9} /><Skeleton theme={theme} width="70%" height={18} />
            </View>)}
          </View>
        ) : null}

        {query.error && (() => {
          const errDetail = formatFleetError(query.error, locale);
          const sep = locale.toLowerCase().startsWith("zh") ? "：" : ": ";
          return (
            <Notice
              theme={theme}
              testID="request-load-error"
              tone="danger"
              body={errDetail ? `${t("failed")}${sep}${errDetail}` : t("failed")}
              action={<Button theme={theme} size="sm" icon="RefreshCw" label={t("retry")} onPress={refresh} />}
            />
          );
        })()}
        {data && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
          <View style={{ flex: 1, gap: 3 }}>
            {data.indexing && <Text accessibilityLiveRegion="polite" style={[font.caption, tabular, { color: k.c.accent, fontWeight: "500" }]}>
              {t("indexing")}{data.sources ? ` · ${data.scanned} / ${data.sources} ${t("sources")}` : "…"}
            </Text>}
            {!!data.skipped && <Text style={[font.caption, tabular, { color: k.tone("warning").fg }]}>{t("skipped")} · {data.skipped}</Text>}
          </View>
          {controls(data)}
        </View>}
        {query.isPending && !data ? <View style={{ gap: 8 }}>{[0, 1, 2, 3, 4].map(i => <Skeleton key={i} theme={theme} height={compact ? 54 : 34} />)}</View> :
          data?.rows.length ? compact ? <RequestTable key={effectiveScope + ":" + JSON.stringify(filters)} theme={theme} hostId={host.id} rows={data.rows} compact
            showHost={showHost} attributeHostErrors={attributeHostErrors} openAgent={openAgent} onPreview={canPreview ? setPreviewRow : undefined} /> :
            <ScrollView horizontal contentContainerStyle={{ flexGrow: 1 }} style={{ maxWidth: "100%" }}>
              <View style={{ flex: 1, minWidth: Math.max(width, REQUEST_TABLE_MIN_WIDTH) }}><RequestTable key={effectiveScope + ":" + JSON.stringify(filters)} theme={theme} hostId={host.id} rows={data.rows}
                compact={false} showHost={showHost} attributeHostErrors={attributeHostErrors} openAgent={openAgent} onPreview={canPreview ? setPreviewRow : undefined} /></View>
            </ScrollView> : data && !data.indexing ? <EmptyState theme={theme} icon="ListFilter" title={t("empty")} body={t("noSource")} /> : null}
        {data && data.total > data.pageSize && <View style={{ alignItems: "flex-end" }}>{controls(data)}</View>}
      </>
    )}
    {canPreview ? (
      <Modal
        title={previewRow?.title?.trim() || previewRow?.model || t("previewTitle")}
        icon={previewRow ? <ProviderGlyph provider={previewRow.provider} hostId={previewHostId} size={16} color={k.c.fg} /> : undefined}
        open={Boolean(previewRow?.agentId)}
        onOpenChange={(open) => { if (!open) setPreviewRow(null); }}
      >
        <Modal.Content scrollable={false} style={{ padding: 0, flex: 1 }}>
          {previewRow?.agentId ? (
            <View testID="request-preview-modal-body" style={{ flex: 1, minHeight: 0 }}>
              <View
                testID="request-preview-summary"
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                  borderBottomWidth: 1,
                  borderBottomColor: k.c.lineSoft,
                  backgroundColor: k.c.well,
                }}
              >
                <View style={{ flex: 1, minWidth: 180, gap: 3 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
                    <ProviderGlyph provider={previewRow.provider} hostId={previewHostId} size={14} color={k.c.fg} />
                    <Text numberOfLines={1} style={[font.small, { fontWeight: "600", color: k.c.fg, flexShrink: 1 }]}>
                      {previewRow.model ?? t("unknown")}{previewRow.effort ? ` · ${previewRow.effort}` : ""}
                    </Text>
                    {showHost && previewRow.hostLabel ? (
                      <HostBadge theme={theme} label={previewRow.hostLabel} testID="request-preview-host-badge" />
                    ) : null}
                    <Badge theme={theme} size="xs" tone="neutral" variant="outline" label={t("readOnlyPreview")} />
                  </View>
                  <Text numberOfLines={1} style={[font.caption, tabular, { color: k.c.muted }]}>
                    {[
                      requestTime(previewRow.durationMs ?? previewRow.ttftMs),
                      previewRow.speed !== null && Number.isFinite(previewRow.speed) ? `${previewRow.speed.toFixed(1)} tok/s` : null,
                      previewRow.cost !== null && Number.isFinite(previewRow.cost) ? formatCost(previewRow.cost) : null,
                      previewRow.cacheHit !== null && Number.isFinite(previewRow.cacheHit)
                        ? `${previewRow.cacheHit.toFixed(1)}% ${t("cacheShort")}`
                        : null,
                    ].filter((item): item is string => Boolean(item && item !== "—")).join(" · ") || (
                      Number.isFinite(previewRow.at) ? new Date(previewRow.at).toLocaleString(locale) : "—"
                    )}
                  </Text>
                </View>
                {openAgent ? (
                  <Button
                    theme={theme}
                    testID="request-preview-open-agent"
                    size="sm"
                    variant="secondary"
                    trailingIcon="ArrowUpRight"
                    label={t("openConversationShort")}
                    onPress={() => {
                      const agentId = previewRow.agentId;
                      const targetHostId = previewHostId;
                      const targetHostLabel = previewRow.hostLabel;
                      setPreviewRow(null);
                      if (!agentId) return;
                      void Promise.resolve()
                        .then(() => openAgent(agentId, targetHostId))
                        .catch((error) => toast.show(formatFleetError(
                          attributeHostErrors && targetHostLabel ? fleetHostError(targetHostLabel, error) : error,
                          locale,
                        ) || t("unknown")));
                    }}
                  />
                ) : null}
              </View>
              <View testID="request-preview-chat-container" style={{ flex: 1, minHeight: 420, backgroundColor: k.c.bg }}>
                <AgentChat
                  testID="request-preview-agent-chat"
                  agentId={previewRow.agentId}
                  hostId={previewHostId}
                  composer={false}
                />
              </View>
            </View>
          ) : null}
        </Modal.Content>
      </Modal>
    ) : null}
  </View>;
}
