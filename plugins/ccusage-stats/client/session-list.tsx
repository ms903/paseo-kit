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
import { kit } from "./ui-kit";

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
      style={({ hovered, pressed }: HoverState) => ({
        flexDirection: "row", alignItems: "center", gap: 6, minHeight: 38,
        paddingHorizontal: 9, borderRadius: 6, borderWidth: 1,
        borderColor: kit(theme).c.lineSoft,
        backgroundColor: active || pressed ? kit(theme).c.press : hovered ? kit(theme).c.hover : theme.colors.surface0,
        opacity: disabled ? 0.5 : 1,
      })}
    >
      {icon ? <Icon name={icon} size={14} color={theme.colors.foregroundMuted} /> : null}
      <Text style={{ fontSize: FONT.body, color: theme.colors.foreground }}>{label}</Text>
      {expanded !== undefined ? (
        <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={14} color={theme.colors.foregroundMuted} />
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
  const muted = { fontSize: FONT.body, color: theme.colors.foregroundMuted };
  const title = { fontSize: FONT.body, fontWeight: "600" as const, color: theme.colors.foreground };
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
          borderRadius: 6, borderWidth: 1, borderColor: kit(theme).c.lineSoft, backgroundColor: theme.colors.surface0,
        }}>
          <Icon name="Search" size={14} color={theme.colors.foregroundMuted} />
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
            style={{ flex: 1, minWidth: 0, minHeight: 36, color: theme.colors.foreground, fontSize: narrow ? 16 : FONT.body }}
          />
          {text ? (
            <Pressable accessibilityRole="button" accessibilityLabel={t("clearSessionSearch")} hitSlop={8}
              onPress={() => { setText(""); setSearch(""); setExpanded(null); }}>
              <Icon name="X" size={14} color={theme.colors.foregroundMuted} />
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
        <Text style={[muted, { color: kit(theme).tone("warning").fg }]}>{t("sessionRefreshFailedBanner", { error: report.sessionRefreshError })}</Text>
      ) : null}
      {rows.length ? (
        <View>
          <UsageTableHeader theme={theme} label={t("sessionHeader")} columns={columns} trailing={14} />
          {rows.map((session, index) => {
            const key = JSON.stringify([session.agent, session.id]);
            const open = expanded === key;
            const name = agentLabel(session.agent, locale);
            const id = shortSessionId(session.id);
            const lastActivity = Date.parse(session.lastActivity ?? "");
            const date = Number.isFinite(lastActivity) ? clock.format(lastActivity) : null;
            const model = session.models[0]?.model;
            const caption = model && date ? `${model} · ${date}` : model ?? date;
            return (
              <View key={key} style={{ borderTopWidth: index > 0 ? 1 : 0, borderTopColor: kit(theme).c.lineSoft }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${name} ${t("sessionHeader")} ${id}, ${t("tokensUnit", { value: formatTokens(session.usage.totalTokens) })}, ${formatUsageCost(session.usage)}`}
                  accessibilityState={{ expanded: open }}
                  aria-expanded={open}
                  onPress={() => setExpanded(open ? null : key)}
                  style={({ hovered, pressed }: HoverState) => ({
                    flexDirection: "row", alignItems: "center", gap: 10, minHeight: 46, paddingVertical: 8,
                    marginHorizontal: -6, paddingHorizontal: 6, borderRadius: 6,
                    backgroundColor: open || pressed ? kit(theme).c.press : hovered ? kit(theme).c.hover : undefined,
                  })}
                >
                  <SwatchDot swatch={agentSwatch(theme, swatchOrder, session.agent)} />
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={{ fontSize: FONT.body, color: theme.colors.foreground }}>
                      {name}
                      <Text style={{ color: theme.colors.foregroundMuted, fontVariant: ["tabular-nums"] }}>
                        {`  ${id}`}
                      </Text>
                    </Text>
                    {caption ? <Text style={[muted, { fontSize: FONT.caption }]}>{caption}</Text> : null}
                  </View>
                  <UsageAmounts theme={theme} usage={session.usage} columns={columns} />
                  <Icon name={open ? "ChevronUp" : "ChevronDown"} size={14} color={theme.colors.foregroundMuted} />
                </Pressable>
                {open ? (
                  <View style={{ gap: 10, marginVertical: 6, padding: 12, borderRadius: 6, backgroundColor: theme.colors.surface0 }}>
                    <SessionSpeed theme={theme} hostId={hostId} target={{ sessionId: session.id, provider: session.agent }} clock={clock} />
                    <Text accessibilityRole="header" style={title}>{t("tokenBreakdown")}</Text>
                    <Composition theme={theme} usage={session.usage} />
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
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <Text style={muted}>{t("loadSessionsFailed")}</Text>
          <SessionControl theme={theme} label={t("tryAgain")} onPress={() => void query.refetch()} />
        </View>
      ) : !result || !result.complete ? (
        report.sessionRefreshError || report.refreshError ? null : <Text style={muted}>{t("readingSessionHistory")}</Text>
      ) : !rows.length ? (
        <Text style={muted}>{agent !== null || search || dateRange ? t("noMatchingSessions") : t("noSessionsYet")}</Text>
      ) : null}
      {total > SESSION_PAGE_SIZE ? (
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
          <Text accessibilityLiveRegion="polite" style={[muted, { flexGrow: 1 }]}>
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
