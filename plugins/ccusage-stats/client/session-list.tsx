import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/react-native";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, Text, TextInput, View, type PressableStateCallbackType } from "react-native";
import { SESSION_PAGE_SIZE, sessionListRpc, type UsageReport } from "../shared/usage";
import { SwatchDot } from "./charts";
import { agentSwatch } from "./data";
import { agentLabel, formatTokens, formatUsageCost, shortSessionId } from "./format";
import { useUsageMessages } from "./messages";
import { SessionSpeed } from "./speed";
import { Composition, FONT, ModelRows, UsageAmounts, UsageTableHeader, usageColumns } from "./summary";
import { EmptyState, font, kit, mix, mono, motion, Notice, Skeleton, tabular } from "./ui-kit";

type HoverState = PressableStateCallbackType & { hovered?: boolean };

function SessionControl({ theme, icon, label, onPress, active, expanded, disabled }: {
  theme: PluginTheme;
  icon?: string;
  label: string;
  onPress(): void;
  active?: boolean;
  expanded?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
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

export function SessionList({ theme, hostId, report, agent, swatchOrder, clock, narrow, period, lifetime }: {
  theme: PluginTheme;
  hostId: string;
  report: UsageReport;
  agent: string | null;
  swatchOrder: readonly string[];
  clock: Intl.DateTimeFormat;
  narrow: boolean;
  period?: { since: string; until: string; label: string };
  lifetime: boolean;
}) {
  const { t, locale } = useUsageMessages();
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [openDateFilter, setOpenDateFilter] = useState(false);
  const [withinPeriod, setWithinPeriod] = useState(false);
  const [ranked, setRanked] = useState(true);
  const [page, setPage] = useState({ filter: "", offset: 0 });
  const [expanded, setExpanded] = useState<string | null>(null);
  const dateRange = withinPeriod ? period : undefined;
  const sort = lifetime && ranked ? "tokens" : undefined;
  const filter = JSON.stringify([agent, text.trim(), dateRange?.since, dateRange?.until, sort]);
  const offset = page.filter === filter ? page.offset : 0;
  const list = useRpc(sessionListRpc);
  const ready = text.trim() === search;
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text.trim()), 220);
    return () => clearTimeout(timer);
  }, [text]);
  useEffect(() => {
    setPage({ filter: "", offset: 0 });
    setExpanded(null);
  }, [agent]);
  const query = useQuery({
    queryKey: ["usage-session-list", hostId, report.revision, filter, offset],
    queryFn: () => list({
      agent: agent ?? undefined, search: search || undefined,
      since: dateRange?.since, until: dateRange?.until, sort, offset,
    }),
    enabled: ready,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === hostId && previousQuery.queryKey[3] === filter ? previous : undefined,
    retry: false,
    refetchInterval: ({ state }) => state.data?.complete === false && !report.sessionRefreshError && !report.refreshError
      ? 10_000 : false,
    staleTime: Infinity,
    gcTime: 60_000,
  });
  const result = ready ? query.data : undefined;
  const rows = result?.sessions ?? (agent === null && !text.trim() && !dateRange && !sort && offset === 0 ? report.recentSessions : []);
  const first = result?.offset ?? 0;
  const total = result?.total ?? rows.length;
  const columns = narrow ? undefined : usageColumns(rows.map((session) => session.usage));
  const k = kit(theme);
  const muted = { fontSize: FONT.body, color: k.c.muted };
  const peakTokens = Math.max(1, ...rows.map((session) => session.usage.totalTokens));
  const pageTo = (next: number) => {
    setPage({ filter, offset: next });
    setExpanded(null);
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
      {report.sessionRefreshError ? (
        <Notice theme={theme} tone="warning" body={t("sessionRefreshFailedBanner", { error: report.sessionRefreshError })} />
      ) : null}
      {rows.length ? (
        <View style={{ gap: 6 }}>
          {!narrow ? <UsageTableHeader theme={theme} label={t("sessionHeader")} columns={columns} trailing={14} /> : null}
          {rows.map((session) => {
            const key = JSON.stringify([session.agent, session.id]);
            const open = expanded === key;
            const name = agentLabel(session.agent, locale);
            const id = shortSessionId(session.id);
            const lastActivity = Date.parse(session.lastActivity ?? "");
            const date = Number.isFinite(lastActivity) ? clock.format(lastActivity) : null;
            const model = session.models[0]?.model;
            const swatch = agentSwatch(theme, swatchOrder, session.agent);
            const share = session.usage.totalTokens / peakTokens;
            return (
              <View key={key} style={{ borderRadius: 12, borderWidth: 1, overflow: "hidden",
                borderColor: open ? mix(swatch.color, k.c.raised, 0.45) : k.c.lineSoft, backgroundColor: k.c.raised }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${name} ${t("sessionHeader")} ${id}, ${t("tokensUnit", { value: formatTokens(session.usage.totalTokens) })}, ${formatUsageCost(session.usage)}`}
                  accessibilityState={{ expanded: open }}
                  aria-expanded={open}
                  onPress={() => setExpanded(open ? null : key)}
                  style={({ hovered, pressed }: HoverState) => [{
                    flexDirection: "row", alignItems: "center", gap: 12, minHeight: narrow ? 60 : 54, paddingVertical: 9, paddingHorizontal: 12,
                    backgroundColor: pressed ? k.c.press : open ? k.c.overlay : hovered ? k.c.hover : undefined,
                  }, motion()]}
                >
                  <View style={{ width: 30, height: 30, borderRadius: 9, alignItems: "center", justifyContent: "center",
                    backgroundColor: mix(swatch.color, k.c.raised, k.dark ? 0.22 : 0.14) }}>
                    <Text style={{ color: swatch.color, fontSize: 13, fontWeight: "700" }}>{name.trim()[0]?.toUpperCase() ?? "·"}</Text>
                  </View>
                  <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                    <View style={{ flexDirection: "row", alignItems: "baseline", gap: 7, minWidth: 0 }}>
                      <Text numberOfLines={1} style={{ fontSize: FONT.body, fontWeight: "600", color: k.c.fg, flexShrink: 1 }}>{name}</Text>
                      <Text numberOfLines={1} style={[mono(), { fontSize: 11, color: k.c.faint }]}>{id}</Text>
                    </View>
                    <Text numberOfLines={1} style={[tabular, { fontSize: FONT.caption, color: k.c.muted }]}>
                      {[model, date].filter(Boolean).join("  ·  ")}
                    </Text>
                    <View style={{ height: 3, borderRadius: 2, backgroundColor: k.c.track, overflow: "hidden", maxWidth: 260 }}>
                      <View style={{ height: 3, borderRadius: 2, width: `${Math.max(2, share * 100)}%`, backgroundColor: swatch.color }} />
                    </View>
                  </View>
                  <UsageAmounts theme={theme} usage={session.usage} columns={columns} />
                  <Icon name={open ? "ChevronUp" : "ChevronDown"} size={14} color={k.c.faint} />
                </Pressable>
                {open ? (
                  <View style={{ gap: 14, padding: narrow ? 12 : 16, borderTopWidth: 1, borderTopColor: k.c.lineSoft, backgroundColor: k.c.well }}>
                    <SessionSpeed theme={theme} hostId={hostId} target={{ sessionId: session.id, provider: session.agent }} clock={clock} />
                    <View style={{ gap: 8 }}>
                      <Text accessibilityRole="header" style={[font.micro, { color: k.c.muted }]}>{t("tokenBreakdown")}</Text>
                      <Composition theme={theme} usage={session.usage} />
                    </View>
                    {session.models.length ? (
                      <View>
                        <UsageTableHeader theme={theme} label={t("modelHeader")} columns={columns} />
                        <ModelRows theme={theme} models={session.models} columns={columns} />
                      </View>
                    ) : null}
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}
      {query.isError && ready ? (
        <Notice theme={theme} tone="danger" body={t("loadSessionsFailed")}
          action={<SessionControl theme={theme} icon="RefreshCw" label={t("tryAgain")} onPress={() => void query.refetch()} />} />
      ) : !result || !result.complete ? (
        report.sessionRefreshError || report.refreshError ? null : (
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
            <SessionControl theme={theme} label={t("previous")} disabled={query.isPlaceholderData}
              onPress={() => pageTo(first - SESSION_PAGE_SIZE)} />
          ) : null}
          {first + rows.length < total ? (
            <SessionControl theme={theme} label={t("next")} disabled={query.isPlaceholderData}
              onPress={() => pageTo(first + SESSION_PAGE_SIZE)} />
          ) : null}
        </View>
      ) : null}
    </>
  );
}
