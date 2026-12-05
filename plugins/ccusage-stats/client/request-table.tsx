// Table geometry, dual-line speed cells, semantic cache badges and disclosure are
// adapted from Agy Powertools' Events/pt-requests table (MIT), commit 8042a511385aaa97b8b912504720a3bd071d212d.
import { useState } from "react";
import { Pressable, Text, View, type PressableStateCallbackType, type ViewStyle } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { copyText, Icon, useToast } from "@getpaseo/plugin/client/ui";
import type { RequestRow } from "../shared/requests";
import { formatCost, formatTokens } from "./format";
import { useRequestText, type RequestText } from "./request-messages";

type Hover = PressableStateCallbackType & { hovered?: boolean };
const number = (value: number | null) => value === null || !Number.isFinite(value) ? "—" : formatTokens(value);
const percent = (value: number | null) => value === null || !Number.isFinite(value) ? "—" : value.toFixed(1) + "%";
export const requestTime = (ms: number | null) => ms === null || !Number.isFinite(ms) ? "—" : ms < 1000 ? Math.round(ms) + " ms" : (ms / 1000).toFixed(1) + " s";
const COLUMN_GAP = 6;
const ROW_PADDING_X = 12;
const TABLE_BORDER = 1;
const columns: ViewStyle[] = [{ width: 122 }, { flex: 1, minWidth: 180 }, { width: 68 }, { width: 94 },
  { width: 68 }, { width: 80 }, { width: 82 }, { width: 68 }, { width: 78 }];
export const REQUEST_TABLE_MIN_WIDTH =
  122 + 180 + 68 + 94 + 68 + 80 + 82 + 68 + 78 +
  COLUMN_GAP * (columns.length - 1) +
  ROW_PADDING_X * 2 +
  TABLE_BORDER * 2;
const providerNames = { antigravity: "Antigravity", codex: "Codex", grok: "Grok" };

function tone(theme: PluginTheme, row: RequestRow) {
  return row.anomaly ? theme.colors.statusWarning : row.cacheHit !== null && Number.isFinite(row.cacheHit) && row.cacheHit >= 80 ? theme.colors.statusSuccess : theme.colors.foregroundMuted;
}
function Tag({ theme, label, color }: { theme: PluginTheme; label: string; color?: string }) {
  return <View style={{ borderWidth: 1, borderColor: color ?? theme.colors.border, borderRadius: 4, paddingHorizontal: 4, paddingVertical: 1 }}>
    <Text style={{ color: color ?? theme.colors.foregroundMuted, fontSize: 10, lineHeight: 13 }}>{label}</Text>
  </View>;
}
function Model({ theme, row, t }: { theme: PluginTheme; row: RequestRow; t: RequestText }) {
  return <View style={{ flex: 1, gap: 3, minWidth: 0 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
      <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "500", flexShrink: 1 }}>
        {row.model ?? t("unknown")}{row.effort ? " · " + row.effort : ""}
      </Text>
      {row.kind !== "request" && <Tag theme={theme} label={t(row.kind === "turn" ? "turn" : "compaction")} />}
      {row.subagent && <Tag theme={theme} label={t("subagentTag")} />}
    </View>
    <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 10, lineHeight: 13 }}>
      {[providerNames[row.provider], row.accountLabel, row.title].filter(Boolean).join(" · ")}
    </Text>
  </View>;
}
function Status({ theme, row, t }: { theme: PluginTheme; row: RequestRow; t: RequestText }) {
  const color = row.status === "error" ? theme.colors.statusDanger : row.status === "success" ? theme.colors.statusSuccess : theme.colors.foregroundMuted;
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
    <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: color }} />
    <Text style={{ color, fontSize: 11 }}>{t(row.status)}</Text>
  </View>;
}
function Cache({ theme, row, t }: { theme: PluginTheme; row: RequestRow; t: RequestText }) {
  return <View style={{ alignItems: "flex-end", gap: 2 }}>
    <Text style={{ color: tone(theme, row), fontSize: 12, fontWeight: row.anomaly ? "600" : "500", fontVariant: ["tabular-nums"] }}>
      {percent(row.cacheHit)}
    </Text>
    {row.anomaly && <Tag theme={theme} color={theme.colors.statusWarning} label={t(row.anomaly.kind)} />}
  </View>;
}
function Details({ theme, row, locale, t, openAgent }: { theme: PluginTheme; row: RequestRow; locale: string; t: RequestText; openAgent(id: string): void | Promise<unknown> }) {
  const toast = useToast();
  const cells = [
    [t("time"), Number.isFinite(row.at) ? new Date(row.at).toLocaleString(locale) : "—"], [t("session"), row.title ?? row.session],
    [t("modelBasis"), t(row.modelBasis === "response" ? "responseModel" : row.modelBasis === "session" ? "sessionModel" : "unknown")],
    [t("account"), row.accountLabel ?? "—"], [t("effort"), row.effort ?? "—"], [t("tier"), row.tier ?? "—"],
    [t(row.timing === "turn" ? "turnFirst" : "first"), requestTime(row.ttftMs)], [t("decode"), requestTime(row.decodeMs)],
    [t("duration"), requestTime(row.durationMs)], [t("timing"), t(row.timing === "provider" ? "providerTiming" : row.timing === "turn" ? "turnTiming" : "unknown")],
    [t("basis"), row.speedBasis ? t(row.speedBasis === "decode" ? "generation" : row.speedBasis === "turn" ? "turn" : "whole") : "—"],
    [t("costBasis"), t(row.costKind === "recorded" ? "invoice" : row.costKind === "estimated" ? "estimate" : "unknown")],
    [t("input"), number(row.input)], [t("cached"), number(row.cached)], [t("cacheWrite"), number(row.cacheWrite)], [t("output"), number(row.output)],
  ];
  return <View testID="request-details" style={{ padding: 12, gap: 10, backgroundColor: theme.colors.surface0,
    borderTopWidth: 1, borderColor: theme.colors.border }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 24, rowGap: 8 }}>
      {cells.map(([label, value]) => <View key={label} style={{ minWidth: 130, maxWidth: "100%", flexBasis: "21%", flexGrow: 1, gap: 2 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>{label}</Text>
        <Text selectable style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 17 }}>{value}</Text>
      </View>)}
    </View>
    {row.anomaly && <View style={{ borderLeftWidth: 2, borderColor: theme.colors.statusWarning, paddingLeft: 9, gap: 2 }}>
      <Text style={{ color: theme.colors.statusWarning, fontSize: 12 }}>{t("anomaly")} · {t(row.anomaly.kind)}</Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
        {t("before")} {percent(row.anomaly.previousHit)} → {t("after")} {percent(row.anomaly.hit)} · {t("gap")} {requestTime(row.anomaly.gapMs)}
      </Text>
    </View>}
    {row.error && <Text selectable style={{ color: theme.colors.statusDanger, fontSize: 12, lineHeight: 18 }}>{row.error}</Text>}
    <View style={{ flexDirection: "row", gap: 14 }}>
      {row.agentId && <Pressable accessibilityRole="button" onPress={() => {
        void Promise.resolve()
          .then(() => openAgent(row.agentId!))
          .catch((error) => toast.show(error instanceof Error && error.message ? error.message : t("unknown")));
      }} style={{ minHeight: 32, flexDirection: "row", alignItems: "center", gap: 4 }}>
        <Icon name="MessagesSquare" size={13} color={theme.colors.accent} />
        <Text style={{ color: theme.colors.accent, fontSize: 12 }}>{t("open")}</Text>
      </Pressable>}
      <Pressable accessibilityRole="button" onPress={() => { void copyText(JSON.stringify({ ...row, session: row.session }, null, 2))
        .then(() => toast.show(t("copied")), error => toast.error(String(error))); }}
        style={{ minHeight: 32, flexDirection: "row", alignItems: "center", gap: 4 }}>
        <Icon name="Copy" size={13} color={theme.colors.foregroundMuted} />
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{t("copy")}</Text>
      </Pressable>
    </View>
  </View>;
}

export function RequestTable({ theme, rows, compact, openAgent }: {
  theme: PluginTheme; rows: RequestRow[]; compact: boolean; openAgent(id: string): void | Promise<unknown>;
}) {
  const { t, locale } = useRequestText(), [expanded, setExpanded] = useState<string | null>(null);
  const smallTime = (at: number) => Number.isFinite(at)
    ? new Date(at).toLocaleString(locale, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })
    : "—";
  const ink = { color: theme.colors.foreground, fontSize: 12, fontVariant: ["tabular-nums"] as "tabular-nums"[] };
  const muted = { color: theme.colors.foregroundMuted, fontSize: 10 };
  const headers = ["time", "model", "result", "speedLatency", "input", "cached", "cache", "output", "cost"] as const;
  return <View testID={compact ? "request-cards" : "request-table"} style={{ overflow: "hidden", borderRadius: 10,
    borderWidth: TABLE_BORDER, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1, minWidth: compact ? 0 : REQUEST_TABLE_MIN_WIDTH }}>
    {!compact && <View style={{ flexDirection: "row", alignItems: "center", columnGap: COLUMN_GAP, paddingHorizontal: ROW_PADDING_X, minHeight: 34,
      backgroundColor: theme.colors.surface0, borderBottomWidth: 1, borderColor: theme.colors.border }}>
      {headers.map((key, index) => <View key={key} style={columns[index]}><Text style={{ ...muted, textAlign: index >= 3 ? "right" : "left" }}>{t(key)}</Text></View>)}
    </View>}
    {rows.map(row => {
      const open = row.id === expanded;
      const speed = row.speed === null || !Number.isFinite(row.speed) ? "—" : row.speed.toFixed(1) + " tok/s";
      const cost = row.cost === null || !Number.isFinite(row.cost) ? "—" : formatCost(row.cost);
      const label = [row.model ?? t("unknown"), t(row.status), smallTime(row.at), speed, t("cache"),
        percent(row.cacheHit), t("cost"), cost].join(" · ");
      const cell = (index: number, content: React.ReactNode) => <View key={index} style={[columns[index], index >= 3 ? { alignItems: "flex-end" } : {}]}>{content}</View>;
      return <View key={row.id} style={{ borderBottomWidth: 1, borderColor: theme.colors.border }}>
        <Pressable testID="request-row" accessibilityRole="button" accessibilityLabel={label}
          accessibilityHint={t(open ? "collapse" : "details")} accessibilityState={{ expanded: open }}
          onPress={() => setExpanded(open ? null : row.id)} style={({ hovered, pressed }: Hover) => ({
            paddingHorizontal: ROW_PADDING_X, paddingVertical: compact ? 10 : 8, minHeight: compact ? 74 : 50,
            backgroundColor: open || hovered || pressed ? theme.colors.surface2 : theme.colors.surface1,
            ...(compact ? { gap: 7 } : { flexDirection: "row", alignItems: "center", columnGap: COLUMN_GAP }),
          })}>
          {compact ? <>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Model theme={theme} row={row} t={t} /><Status theme={theme} row={row} t={t} />
              <Icon name={open ? "ChevronUp" : "ChevronDown"} size={12} color={theme.colors.foregroundMuted} />
            </View>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 7 }}>
              <Text style={muted}>{smallTime(row.at)}</Text><Text style={{ ...ink, fontSize: 11 }}>{speed}</Text>
              <Cache theme={theme} row={row} t={t} /><Text style={ink}>{cost}</Text>
            </View>
          </> : <>
            {cell(0, <Text style={muted}>{smallTime(row.at)}</Text>)}
            {cell(1, <Model theme={theme} row={row} t={t} />)}
            {cell(2, <Status theme={theme} row={row} t={t} />)}
            {cell(3, <><Text style={ink}>{speed}</Text><Text style={muted}>{requestTime(row.ttftMs)}</Text></>)}
            {cell(4, <Text style={ink}>{number(row.input)}</Text>)}
            {cell(5, <Text style={ink}>{number(row.cached)}</Text>)}
            {cell(6, <Cache theme={theme} row={row} t={t} />)}
            {cell(7, <Text style={ink}>{number(row.output)}</Text>)}
            {cell(8, <Text style={ink}>{cost}</Text>)}
          </>}
        </Pressable>
        {open && <Details theme={theme} row={row} t={t} locale={locale} openAgent={openAgent} />}
      </View>;
    })}
  </View>;
}
