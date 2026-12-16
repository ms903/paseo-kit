import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, Text, TextInput, View, type PressableStateCallbackType } from "react-native";
import { SESSION_PAGE_SIZE, type SessionUsage } from "../shared/usage";
import { agentSwatch } from "./data";
import { useFleetSessionList, type CurrentHost, type FleetScope, type FleetSessionUsage, type FleetUsageReport } from "./fleet-data";
import { fleetHostError } from "./fleet-error";
import { agentLabel, formatTokens, formatUsageCost, shortSessionId } from "./format";
import { formatFleetError, useUsageMessages } from "./messages";
import { canNavigateToAgent, ProviderGlyph } from "./provider-icon";
import { SessionSpeed } from "./speed";
import { Composition, FONT, ModelRows, UsageAmounts, UsageTableHeader, usageColumns } from "./summary";
import { Badge, Button, EmptyState, font, HostBadge, IconButton, kit, mix, mono, motion, Notice, Segmented, Skeleton, tabular } from "./ui-kit";

type HoverState = PressableStateCallbackType & { hovered?: boolean };
type SourcedSession = SessionUsage & { hostId?: string; hostLabel?: string };

function SessionControl({ theme, icon, label, onPress, active, expanded, disabled, testID }: {
  theme: PluginTheme;
  icon?: string;
  label: string;
  onPress(): void;
  active?: boolean;
  expanded?: boolean;
  disabled?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ selected: active, expanded, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ hovered, pressed }: HoverState) => [{
        flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36,
        paddingHorizontal: 11, borderRadius: 8, borderWidth: 1,
        borderColor: active ? kit(theme).tone("accent").line : kit(theme).c.lineSoft,
        backgroundColor: pressed ? kit(theme).c.press : active ? kit(theme).tone("accent").soft : hovered ? kit(theme).c.hover : kit(theme).c.raised,
        opacity: disabled ? 0.5 : 1,
      }, motion()]}
    >
      {icon ? <Icon name={icon} size={14} color={active ? kit(theme).tone("accent").fg : kit(theme).c.muted} /> : null}
      <Text style={{ fontSize: FONT.body, fontWeight: active ? "600" : "500", color: active ? kit(theme).tone("accent").fg : kit(theme).c.fg }}>{label}</Text>
      {expanded !== undefined ? (
        <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={14} color={kit(theme).c.faint} />
      ) : null}
    </Pressable>
  );
}

export function SessionList({
  theme,
  host,
  scope = "all",
  multiHost = false,
  navigation,
  report,
  agent,
  swatchOrder,
  clock,
  narrow,
  period,
  lifetime,
}: {
  theme: PluginTheme;
  host: CurrentHost;
  scope?: FleetScope;
  multiHost?: boolean;
  navigation?: PluginScreenProps["navigation"];
  report: FleetUsageReport;
  agent: string | null;
  swatchOrder: readonly string[];
  clock: Intl.DateTimeFormat;
  narrow: boolean;
  period?: { since: string; until: string; label: string };
  lifetime: boolean;
}) {
  const { t, locale } = useUsageMessages();
  const toast = useToast();
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [openDateFilter, setOpenDateFilter] = useState(false);
  const [withinPeriod, setWithinPeriod] = useState(false);
  const [ranked, setRanked] = useState(true);
  const [foldTree, setFoldTree] = useState(true);
  const [page, setPage] = useState({ filter: "", offset: 0 });
  const [expanded, setExpanded] = useState<string | null>(null);
  const [drawerScope, setDrawerScope] = useState<"tree" | "self">("tree");
  const dateRange = withinPeriod ? period : undefined;
  const sort = lifetime && ranked ? "tokens" : undefined;
  const hierarchy = foldTree ? "tree" : "all";
  const filter = JSON.stringify([scope, agent, text.trim(), dateRange?.since, dateRange?.until, sort, hierarchy]);
  const offset = page.filter === filter ? page.offset : 0;
  const ready = text.trim() === search;
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text.trim()), 220);
    return () => clearTimeout(timer);
  }, [text]);
  useEffect(() => {
    setPage({ filter: "", offset: 0 });
    setExpanded(null);
    setDrawerScope("tree");
  }, [agent, scope]);

  const query = useFleetSessionList(
    host,
    scope,
    {
      agent: agent ?? undefined,
      search: search || undefined,
      since: dateRange?.since,
      until: dateRange?.until,
      sort,
      hierarchy,
      offset,
    },
    ready,
  );

  const result = ready ? query.data : undefined;
  const rows: SourcedSession[] = result?.sessions ?? (
    !foldTree && agent === null && !text.trim() && !dateRange && !sort && offset === 0
      ? (report.recentSessions as FleetSessionUsage[])
      : []
  );
  const first = result?.offset ?? 0;
  const total = result?.total ?? rows.length;
  const rowUsageOf = (session: SessionUsage) => (foldTree ? session.treeUsage ?? session.usage : session.usage);
  const columns = narrow ? undefined : usageColumns(rows.map(rowUsageOf));
  const k = kit(theme);
  const muted = { fontSize: FONT.body, color: k.c.muted };
  const peakTokens = Math.max(1, ...rows.map((session) => rowUsageOf(session).totalTokens));
  const canJump = canNavigateToAgent(navigation);
  const attributeHostErrors = scope === "all" && (multiHost || query.fleet.totalCount > 1);
  const showHostBadges = multiHost || rows.some(row => row.hostId && row.hostId !== host.id);
  const showLoadError = Boolean(query.error && ready);
  const reportSessionErrorText = !showLoadError && report.sessionRefreshError
    ? formatFleetError(report.sessionRefreshError, locale)
    : "";
  const partialErrorText = !query.error && query.partialError
    ? formatFleetError(query.partialError, locale)
    : "";
  const showPartialNotice = Boolean(partialErrorText && partialErrorText !== reportSessionErrorText);
  const pageTo = (next: number) => {
    setPage({ filter, offset: next });
    setExpanded(null);
    setDrawerScope("tree");
  };

  return (
    <>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        <View style={{
          flexDirection: "row", alignItems: "center", gap: 7, minHeight: 38,
          flexBasis: narrow ? "100%" : 220, flexGrow: 1, minWidth: 0, paddingHorizontal: 9,
          borderRadius: 8, borderWidth: 1, borderColor: k.c.lineSoft, backgroundColor: k.c.well,
        }}>
          <Icon name="Search" size={14} color={k.c.muted} />
          <TextInput
            accessibilityLabel={t("searchSessionsA11y")}
            placeholder={t("searchSessionsPlaceholder")}
            placeholderTextColor={kit(theme).c.faint}
            value={text}
            onChangeText={(next) => { setText(next); setExpanded(null); }}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            maxLength={120}
            style={{ flex: 1, minWidth: 0, minHeight: 36, color: k.c.fg, fontSize: narrow ? 16 : FONT.body }}
          />
          {text ? (
            <Pressable accessibilityRole="button" accessibilityLabel={t("clearSessionSearch")} hitSlop={8}
              onPress={() => { setText(""); setSearch(""); setExpanded(null); }}>
              <Icon name="CircleX" size={14} color={k.c.muted} />
            </Pressable>
          ) : null}
        </View>
        <SessionControl
          theme={theme}
          testID="session-fold-tree-toggle"
          icon="GitBranch"
          active={foldTree}
          label={foldTree ? t("groupSubagents") : t("allSessionsFlat")}
          onPress={() => {
            setFoldTree(prev => !prev);
            setExpanded(null);
            setDrawerScope("tree");
          }}
        />
        {period ? (
          <SessionControl theme={theme} icon="Calendar" active={!!dateRange}
            label={dateRange ? dateRange.label : t("allDates")} expanded={openDateFilter}
            onPress={() => setOpenDateFilter(open => !open)} />
        ) : null}
        {lifetime ? (
          <SessionControl theme={theme} icon={ranked ? "ArrowDownWideNarrow" : "Clock"} active={ranked}
            label={ranked ? t("lifetimeTokens") : t("recentActivity")}
            onPress={() => { setRanked(!ranked); setExpanded(null); }} />
        ) : null}
      </View>
      {openDateFilter && period ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {[false, true].map((limit) => (
            <SessionControl key={String(limit)} theme={theme} label={limit ? period.label : t("allDates")}
              active={withinPeriod === limit}
              onPress={() => { setWithinPeriod(limit); setOpenDateFilter(false); setExpanded(null); }} />
          ))}
        </View>
      ) : null}
      {reportSessionErrorText ? (
        <Notice theme={theme} tone="warning" body={t("sessionRefreshFailedBanner", { error: reportSessionErrorText })} />
      ) : null}
      {showPartialNotice ? (
        <Notice theme={theme} testID="session-partial-error" tone="warning" body={t("sessionRefreshFailedBanner", { error: partialErrorText })} />
      ) : null}
      {rows.length ? (
        <View style={{ gap: 6 }}>
          {!narrow ? <UsageTableHeader theme={theme} label={t("sessionHeader")} columns={columns} trailing={14} /> : null}
          {rows.map((session) => {
            const rowHostId = session.hostId ?? host.id;
            const rowHostLabel = session.hostLabel ?? host.label;
            const key = JSON.stringify([rowHostId, session.agent, session.id]);
            const open = expanded === key;
            const name = agentLabel(session.agent, locale);
            const cleanTitle = session.title?.trim() || null;
            const id = shortSessionId(session.id);
            const subagentCount = session.subagentCount ?? 0;
            const subagentCountLabel = subagentCount === 1
              ? t("subagentCountOne")
              : subagentCount > 1
                ? t("subagentCountMany", { count: subagentCount })
                : null;
            const rowUsage = rowUsageOf(session);
            const lastActivity = Date.parse(session.lastActivity ?? "");
            const date = Number.isFinite(lastActivity) ? clock.format(lastActivity) : null;
            const displayModels = foldTree && session.treeModels?.length ? session.treeModels : session.models;
            const model = displayModels.length > 1
              ? `${displayModels[0]!.model} +${displayModels.length - 1}`
              : displayModels[0]?.model;
            const flatTreeHint = !foldTree && subagentCount > 0 && session.treeUsage
              ? (session.treeUsage.cost !== null
                ? t("sessionTreeHintCost", {
                    tokens: formatTokens(session.treeUsage.totalTokens),
                    cost: formatUsageCost(session.treeUsage),
                  })
                : t("sessionTreeHintTokens", { tokens: formatTokens(session.treeUsage.totalTokens) }))
              : null;
            const swatch = agentSwatch(theme, swatchOrder, session.agent);
            const share = rowUsage.totalTokens / peakTokens;
            const hasSubagentTree = subagentCount > 0 && Boolean(session.treeUsage);
            const showDrawerTree = hasSubagentTree && drawerScope === "tree";
            const drawerUsage = showDrawerTree ? (session.treeUsage ?? session.usage) : session.usage;
            const drawerModels = showDrawerTree ? (session.treeModels ?? session.models) : session.models;
            const drawerColumns = narrow ? undefined : usageColumns([drawerUsage, ...drawerModels.map(m => m.usage)], columns);
            const canOpenSession = Boolean(session.paseoAgentId && canJump);
            const jumpToSession = () => {
              if (!session.paseoAgentId || !canJump) return;
              const targetAgentId = session.paseoAgentId;
              const notifyOpenError = (error: unknown) => {
                const formatted = formatFleetError(
                  attributeHostErrors && rowHostLabel ? fleetHostError(rowHostLabel, error) : error,
                  locale,
                );
                const fallback = t("peerErrorRequestFailed");
                const message = formatted ||
                  formatFleetError(
                    attributeHostErrors && rowHostLabel ? fleetHostError(rowHostLabel, fallback) : fallback,
                    locale,
                  ) ||
                  fallback;
                toast?.show?.(message);
              };
              let openResult: unknown;
              try {
                openResult = navigation!.openAgent({ agentId: targetAgentId, serverId: rowHostId });
              } catch (error) {
                notifyOpenError(error);
                return;
              }
              void Promise.resolve(openResult).catch(notifyOpenError);
            };
            const badges = (
              <>
                {showHostBadges ? (
                  <HostBadge
                    theme={theme}
                    label={rowHostLabel}
                    testID={`session-host-badge-${rowHostId}`}
                  />
                ) : null}
                {subagentCountLabel ? (
                  <Badge theme={theme} size="xs" tone="accent" icon="GitBranch" label={subagentCountLabel} />
                ) : null}
                {session.subagent ? (
                  <Badge theme={theme} size="xs" tone="neutral" label={t("subagentBadge")} />
                ) : null}
              </>
            );
            return (
              <View key={key} style={{ borderRadius: 12, borderWidth: 1, overflow: "hidden",
                borderColor: open ? mix(swatch.color, k.c.raised, 0.45) : k.c.lineSoft, backgroundColor: k.c.raised }}>
                <View style={{
                  flexDirection: "row",
                  alignItems: "center",
                  backgroundColor: open ? k.c.overlay : undefined,
                }}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${cleanTitle ?? name}${showHostBadges ? ` · ${rowHostLabel}` : ""} ${t("sessionHeader")} ${id}, ${t("tokensUnit", { value: formatTokens(rowUsage.totalTokens) })}, ${formatUsageCost(rowUsage)}`}
                    accessibilityState={{ expanded: open }}
                    aria-expanded={open}
                    onPress={() => {
                      setExpanded(open ? null : key);
                      setDrawerScope("tree");
                    }}
                    style={({ hovered, pressed }: HoverState) => [{
                      flex: 1,
                      minWidth: 0,
                      flexDirection: "row", alignItems: "center", gap: narrow ? 10 : 12, minHeight: narrow ? 62 : 56,
                      paddingVertical: 9, paddingLeft: 12, paddingRight: canOpenSession ? 6 : 12,
                      backgroundColor: pressed ? k.c.press : hovered ? k.c.hover : "transparent",
                    }, motion()]}
                  >
                    <View style={{ width: 30, height: 30, borderRadius: 9, alignItems: "center", justifyContent: "center", flexShrink: 0,
                      backgroundColor: mix(swatch.color, k.c.raised, k.dark ? 0.22 : 0.14) }}>
                      <ProviderGlyph
                        provider={session.agent}
                        hostId={rowHostId}
                        size={15}
                        color={swatch.color}
                        fallback={<Text style={{ color: swatch.color, fontSize: 13, fontWeight: "700" }}>{name.trim()[0]?.toUpperCase() ?? "·"}</Text>}
                      />
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                      {narrow ? (
                        <>
                          <Text numberOfLines={1} style={{ fontSize: FONT.body, fontWeight: "600", color: k.c.fg }}>
                            {cleanTitle ?? name}
                          </Text>
                          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 5 }}>
                            {badges}
                            {cleanTitle ? <Text numberOfLines={1} style={{ fontSize: FONT.caption, color: k.c.muted }}>{name}</Text> : null}
                            <Text numberOfLines={1} style={[mono(), { fontSize: 10, color: k.c.faint }]}>{id}</Text>
                          </View>
                        </>
                      ) : (
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, minWidth: 0 }}>
                          <Text numberOfLines={1} style={{ fontSize: FONT.body, fontWeight: "600", color: k.c.fg, flexShrink: 1 }}>
                            {cleanTitle ?? name}
                          </Text>
                          {cleanTitle ? (
                            <Text numberOfLines={1} style={{ fontSize: FONT.caption, color: k.c.muted, flexShrink: 0 }}>{name}</Text>
                          ) : null}
                          <Text numberOfLines={1} style={[mono(), { fontSize: 11, color: k.c.faint, flexShrink: 0 }]}>{id}</Text>
                          {badges}
                        </View>
                      )}
                      <Text numberOfLines={1} style={[tabular, { fontSize: FONT.caption, color: k.c.muted }]}>
                        {[model, date, flatTreeHint].filter(Boolean).join("  ·  ")}
                      </Text>
                      <View style={{ height: 3, borderRadius: 2, backgroundColor: k.c.track, overflow: "hidden", maxWidth: 260 }}>
                        <View style={{ height: 3, borderRadius: 2, width: `${Math.max(2, share * 100)}%`, backgroundColor: swatch.color }} />
                      </View>
                    </View>
                    <UsageAmounts theme={theme} usage={rowUsage} columns={columns} />
                    <Icon name={open ? "ChevronUp" : "ChevronDown"} size={14} color={k.c.faint} />
                  </Pressable>
                  {canOpenSession ? (
                    <View style={{ paddingRight: 10 }}>
                      <IconButton
                        theme={theme}
                        testID={`session-row-open-${session.paseoAgentId}`}
                        icon="ArrowUpRight"
                        label={`${t("openSession")} · ${cleanTitle ?? name}`}
                        variant="outline"
                        size={narrow ? 34 : 30}
                        onPress={jumpToSession}
                      />
                    </View>
                  ) : null}
                </View>
                {open ? (
                  <View style={{ gap: 14, padding: narrow ? 12 : 16, borderTopWidth: 1, borderTopColor: k.c.lineSoft, backgroundColor: k.c.well }}>
                    {hasSubagentTree || canOpenSession ? (
                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                        {hasSubagentTree ? (
                          <Segmented<"tree" | "self">
                            theme={theme}
                            size="sm"
                            stretch={narrow}
                            value={drawerScope}
                            onChange={setDrawerScope}
                            accessibilityLabel={t("sessionScopeLabel")}
                            options={[
                              { value: "tree", icon: "GitBranch", label: t("wholeTreeScope"), count: subagentCount },
                              { value: "self", icon: "MessageSquare", label: t("selfSessionScope") },
                            ]}
                          />
                        ) : showHostBadges ? (
                          <HostBadge theme={theme} size="sm" label={rowHostLabel} />
                        ) : <View />}
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                          {hasSubagentTree && !narrow ? (
                            <Text style={[font.caption, tabular, { color: k.c.muted }]}>
                              {formatTokens(drawerUsage.totalTokens)} · {formatUsageCost(drawerUsage)}
                            </Text>
                          ) : null}
                          {canOpenSession ? (
                            <Button
                              theme={theme}
                              testID={`session-open-agent-${session.paseoAgentId}`}
                              size="sm"
                              variant="secondary"
                              trailingIcon="ArrowUpRight"
                              label={t("openSession")}
                              onPress={jumpToSession}
                            />
                          ) : null}
                        </View>
                      </View>
                    ) : null}
                    <SessionSpeed
                      theme={theme}
                      currentHost={host}
                      hostId={rowHostId}
                      agentId={session.paseoAgentId}
                      target={{ sessionId: session.id, provider: session.agent }}
                      clock={clock}
                    />
                    <View style={{ gap: 8 }}>
                      <Text accessibilityRole="header" style={[font.micro, { color: k.c.muted }]}>{t("tokenBreakdown")}</Text>
                      <Composition theme={theme} usage={drawerUsage} />
                    </View>
                    {drawerModels.length ? (
                      <View>
                        <UsageTableHeader theme={theme} label={t("modelHeader")} columns={drawerColumns} />
                        <ModelRows theme={theme} models={drawerModels} columns={drawerColumns} />
                      </View>
                    ) : null}
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}
      {showLoadError ? (
        <Notice
          theme={theme}
          tone="danger"
          body={(() => {
            const detail = formatFleetError(query.error, locale);
            return detail ? `${t("loadSessionsFailed")} ${detail}` : t("loadSessionsFailed");
          })()}
          action={<SessionControl theme={theme} icon="RefreshCw" label={t("tryAgain")} onPress={() => void query.refetch()} />}
        />
      ) : !result || !result.complete ? (
        report.sessionRefreshError || report.refreshError || query.partialError ? null : (
          <View accessibilityLabel={t("readingSessionHistory")} style={{ gap: 6 }}>
            {rows.length ? null : [0, 1, 2].map((i) => <Skeleton key={i} theme={theme} height={54} />)}
            <Text style={[muted, { fontSize: FONT.caption }]}>{t("readingSessionHistory")}</Text>
          </View>
        )
      ) : !rows.length ? (
        <EmptyState theme={theme} compact icon={agent !== null || search || dateRange ? "SearchX" : "MessagesSquare"}
          title={agent !== null || search || dateRange ? t("noMatchingSessions") : t("noSessionsYet")} />
      ) : null}
      {total > SESSION_PAGE_SIZE ? (
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
          <Text accessibilityLiveRegion="polite" style={[muted, tabular, { flexGrow: 1 }]}>
            {t("pageRange", { start: first + 1, end: first + rows.length, total })}
          </Text>
          {first > 0 ? (
            <SessionControl theme={theme} label={t("previous")} disabled={query.isFetching && !result}
              onPress={() => pageTo(first - SESSION_PAGE_SIZE)} />
          ) : null}
          {first + rows.length < total ? (
            <SessionControl theme={theme} label={t("next")} disabled={query.isFetching && !result}
              onPress={() => pageTo(first + SESSION_PAGE_SIZE)} />
          ) : null}
        </View>
      ) : null}
    </>
  );
}
