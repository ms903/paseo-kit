// Table geometry, dual-line speed cells, semantic cache badges and disclosure are
// adapted from Agy Powertools' Events/pt-requests table (MIT), commit 8042a511385aaa97b8b912504720a3bd071d212d.
import { useState } from "react";
import { Pressable, Text, View, type PressableStateCallbackType, type ViewStyle } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { copyText, Icon, useToast } from "@getpaseo/plugin/client/ui";
import type { RequestRow } from "../shared/requests";
import { formatCost, formatTokens } from "./format";
import { ProviderGlyph } from "./provider-icon";
import { fleetHostError } from "./fleet-error";
import { formatFleetError } from "./messages";
import { useRequestText, type RequestText } from "./request-messages";
import { Button, font, HostBadge, kit, mix, mono, motion, tabular } from "./ui-kit";

export type RequestTableRow = RequestRow & { hostId?: string; hostLabel?: string };

type Hover = PressableStateCallbackType & { hovered?: boolean };
const number = (value: number | null) => value === null || !Number.isFinite(value) ? "—" : formatTokens(value);
const percent = (value: number | null) => value === null || !Number.isFinite(value) ? "—" : value.toFixed(1) + "%";
export const requestTime = (ms: number | null) => ms === null || !Number.isFinite(ms) ? "—" : ms < 1000 ? Math.round(ms) + " ms" : (ms / 1000).toFixed(1) + " s";
const COLUMN_GAP = 6;
const ROW_PADDING_X = 12;
const TABLE_BORDER = 1;
const ROW_RAIL_WIDTH = 2;
const ACTION_COLUMN_WIDTH = 34;
const columns: ViewStyle[] = [{ width: 122 }, { flex: 1, minWidth: 204 }, { width: 68 }, { width: 94 },
  { width: 68 }, { width: 80 }, { width: 82 }, { width: 68 }, { width: 78 }];
export const REQUEST_TABLE_MIN_WIDTH =
  122 + 204 + 68 + 94 + 68 + 80 + 82 + 68 + 78 + ACTION_COLUMN_WIDTH +
  COLUMN_GAP * columns.length +
  ROW_PADDING_X * 2 +
  ROW_RAIL_WIDTH +
  TABLE_BORDER * 2;
const providerNames = { antigravity: "Antigravity", codex: "Codex", grok: "Grok" };

function tone(theme: PluginTheme, row: RequestRow) {
  const k = kit(theme);
  return row.anomaly ? k.tone("warning").fg : row.cacheHit !== null && Number.isFinite(row.cacheHit) && row.cacheHit >= 80 ? k.tone("success").fg : k.c.muted;
}
function Tag({ theme, label, color }: { theme: PluginTheme; label: string; color?: string }) {
  const k = kit(theme);
  return <View style={{ borderRadius: 999, paddingHorizontal: 6, minHeight: 16, justifyContent: "center",
    backgroundColor: color ? mix(color, k.c.raised, k.dark ? 0.18 : 0.12) : k.c.well, borderWidth: 1, borderColor: color ? mix(color, k.c.raised, 0.35) : k.c.lineSoft }}>
    <Text style={{ color: color ?? k.c.muted, fontSize: 10, lineHeight: 13, fontWeight: "600" }}>{label}</Text>
  </View>;
}
function Model({ theme, hostId, row, showHost, t }: {
  theme: PluginTheme; hostId: string; row: RequestTableRow; showHost?: boolean; t: RequestText;
}) {
  const k = kit(theme);
  const rowHostId = row.hostId ?? hostId;
  return <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 }}>
    <View style={{ width: 22, height: 22, borderRadius: 6, alignItems: "center", justifyContent: "center", flexShrink: 0,
      backgroundColor: k.c.well, borderWidth: 1, borderColor: k.c.lineSoft }}>
      <ProviderGlyph provider={row.provider} hostId={rowHostId} size={14} color={k.c.fg} />
    </View>
    <View style={{ flex: 1, gap: 2, minWidth: 0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: k.c.fg, fontSize: 12, fontWeight: "500", flexShrink: 1 }}>
          {row.model ?? t("unknown")}{row.effort ? " · " + row.effort : ""}
        </Text>
        {showHost && row.hostLabel ? (
          <HostBadge theme={theme} label={row.hostLabel} testID={`request-row-host-${rowHostId}`} />
        ) : null}
        {row.kind !== "request" && <Tag theme={theme} label={t(row.kind === "turn" ? "turn" : "compaction")} />}
        {row.subagent && <Tag theme={theme} label={t("subagentTag")} />}
      </View>
      <Text numberOfLines={1} style={{ color: k.c.muted, fontSize: 11, lineHeight: 14 }}>
        {[providerNames[row.provider], row.accountLabel, row.title].filter(Boolean).join(" · ")}
      </Text>
    </View>
  </View>;
}
function Status({ theme, row, t }: { theme: PluginTheme; row: RequestRow; t: RequestText }) {
  const k = kit(theme);
  const toneName = row.status === "error" ? "danger" : row.status === "success" ? "success" : "neutral";
  const tone = k.tone(toneName);
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 5, alignSelf: "flex-start", paddingHorizontal: 7, minHeight: 20,
    borderRadius: 999, backgroundColor: tone.soft }}>
    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: toneName === "neutral" ? k.c.faint : tone.solid }} />
    <Text style={{ color: toneName === "neutral" ? k.c.muted : tone.fg, fontSize: 11, fontWeight: "500" }}>{t(row.status)}</Text>
  </View>;
}
function Cache({ theme, row, t }: { theme: PluginTheme; row: RequestRow; t: RequestText }) {
  return <View style={{ alignItems: "flex-end", gap: 2 }}>
    <Text style={{ color: tone(theme, row), fontSize: 12, fontWeight: row.anomaly ? "600" : "500", fontVariant: ["tabular-nums"] }}>
      {percent(row.cacheHit)}
    </Text>
    {row.anomaly && <Tag theme={theme} color={kit(theme).tone("warning").solid} label={t(row.anomaly.kind)} />}
  </View>;
}
function PreviewIconButton({ theme, label, onPress, compact }: {
  theme: PluginTheme; label: string; onPress(): void; compact?: boolean;
}) {
  const k = kit(theme);
  const size = compact ? 30 : 28;
  return <Pressable
    testID="request-preview-chat"
    accessibilityRole="button"
    accessibilityLabel={label}
    hitSlop={4}
    onPress={onPress}
    style={({ hovered, pressed }: Hover) => [{
      width: size,
      height: size,
      borderRadius: 7,
      alignItems: "center",
      justifyContent: "center",
      borderWidth: 1,
      borderColor: hovered || pressed ? k.c.line : k.c.lineSoft,
      backgroundColor: pressed ? k.c.press : hovered ? k.c.hover : k.c.well,
    }, motion()]}
  >
    <Icon name="Eye" size={14} color={k.c.fg} />
  </Pressable>;
}
function Details({ theme, hostId, row, showHost, attributeHostErrors, locale, t, openAgent, onPreview }: {
  theme: PluginTheme; hostId: string; row: RequestTableRow; showHost?: boolean; attributeHostErrors?: boolean; locale: string; t: RequestText;
  openAgent?: (id: string, targetHostId?: string) => void | Promise<unknown>;
  onPreview?: (row: RequestTableRow) => void;
}) {
  const toast = useToast();
  const rowHostId = row.hostId ?? hostId;
  const cells = [
    ...(showHost && row.hostLabel ? [[t("host"), row.hostLabel] as const] : []),
    [t("time"), Number.isFinite(row.at) ? new Date(row.at).toLocaleString(locale) : "—"], [t("session"), row.title ?? row.session],
    [t("modelBasis"), t(row.modelBasis === "response" ? "responseModel" : row.modelBasis === "session" ? "sessionModel" : "unknown")],
    [t("account"), row.accountLabel ?? "—"], [t("effort"), row.effort ?? "—"], [t("tier"), row.tier ?? "—"],
    [t(row.timing === "turn" ? "turnFirst" : "first"), requestTime(row.ttftMs)], [t("decode"), requestTime(row.decodeMs)],
    [t("duration"), requestTime(row.durationMs)], [t("timing"), t(row.timing === "provider" ? "providerTiming" : row.timing === "turn" ? "turnTiming" : "unknown")],
    [t("basis"), row.speedBasis ? t(row.speedBasis === "decode" ? "generation" : row.speedBasis === "turn" ? "turn" : "whole") : "—"],
    [t("costBasis"), t(row.costKind === "recorded" ? "invoice" : row.costKind === "estimated" ? "estimate" : "unknown")],
    [t("input"), number(row.input)], [t("cached"), number(row.cached)], [t("cacheWrite"), number(row.cacheWrite)], [t("output"), number(row.output)],
  ];
  const k = kit(theme);
  return <View testID="request-details" style={{ padding: 14, gap: 12, backgroundColor: k.c.well,
    borderTopWidth: 1, borderColor: k.c.lineSoft }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 24, rowGap: 10 }}>
      {cells.map(([label, value]) => <View key={label} style={{ minWidth: 130, maxWidth: "100%", flexBasis: "21%", flexGrow: 1, gap: 2 }}>
        <Text style={[font.micro, { color: k.c.muted }]}>{label}</Text>
        <Text selectable style={[tabular, { color: k.c.fg, fontSize: 12, lineHeight: 17 }]}>{value}</Text>
      </View>)}
    </View>
    {row.anomaly && <View style={{ borderLeftWidth: 2, borderColor: k.tone("warning").solid, paddingLeft: 10, paddingVertical: 6, gap: 2,
      backgroundColor: k.tone("warning").soft, borderRadius: 6 }}>
      <Text style={{ color: k.tone("warning").fg, fontSize: 12, fontWeight: "600" }}>{t("anomaly")} · {t(row.anomaly.kind)}</Text>
      <Text style={[tabular, { color: k.c.muted, fontSize: 11 }]}>
        {t("before")} {percent(row.anomaly.previousHit)} → {t("after")} {percent(row.anomaly.hit)} · {t("gap")} {requestTime(row.anomaly.gapMs)}
      </Text>
    </View>}
    {row.error && <Text selectable style={[mono(), { color: k.tone("danger").fg, fontSize: 12, lineHeight: 18, padding: 10, borderRadius: 6,
      backgroundColor: k.tone("danger").soft }]}>{row.error}</Text>}
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {row.agentId && onPreview && <Button theme={theme} testID="request-details-preview" size="sm" variant="primary" icon="Eye" label={t("previewConversation")} onPress={() => onPreview(row)} />}
      {row.agentId && openAgent && <Button theme={theme} testID="request-details-open" size="sm" variant="secondary" icon="ArrowUpRight" label={t("open")} onPress={() => {
        void Promise.resolve()
          .then(() => openAgent(row.agentId!, rowHostId))
          .catch((error) => toast.show(formatFleetError(
            attributeHostErrors && row.hostLabel ? fleetHostError(row.hostLabel, error) : error,
            locale,
          ) || t("unknown")));
      }} />}
      <Button theme={theme} size="sm" variant="ghost" icon="Copy" label={t("copy")} onPress={() => { void copyText(JSON.stringify({ ...row, session: row.session }, null, 2))
        .then(() => toast.show(t("copied")), error => toast.error(formatFleetError(error, locale) || t("unknown"))); }} />
    </View>
  </View>;
}

export function RequestTable({ theme, hostId, rows, compact, showHost = false, attributeHostErrors = showHost, openAgent, onPreview }: {
  theme: PluginTheme; hostId: string; rows: RequestTableRow[]; compact: boolean; showHost?: boolean; attributeHostErrors?: boolean;
  openAgent?: (id: string, targetHostId?: string) => void | Promise<unknown>;
  onPreview?: (row: RequestTableRow) => void;
}) {
  const { t, locale } = useRequestText(), [expanded, setExpanded] = useState<string | null>(null);
  const smallTime = (at: number) => Number.isFinite(at)
    ? new Date(at).toLocaleString(locale, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })
    : "—";
  const k = kit(theme);
  const ink = { color: k.c.fg, fontSize: 12, fontVariant: ["tabular-nums"] as "tabular-nums"[] };
  const muted = { color: k.c.muted, fontSize: 11, fontVariant: ["tabular-nums"] as "tabular-nums"[] };
  const headers = ["time", "model", "result", "speedLatency", "input", "cached", "cache", "output", "cost"] as const;
  const hasPreview = Boolean(onPreview);
  return <View testID={compact ? "request-cards" : "request-table"} style={{ overflow: "hidden", borderRadius: 14,
    borderWidth: TABLE_BORDER, borderColor: k.c.lineSoft, backgroundColor: k.c.raised, minWidth: compact ? 0 : REQUEST_TABLE_MIN_WIDTH }}>
    {!compact && <View style={{ flexDirection: "row", alignItems: "center", columnGap: COLUMN_GAP, paddingHorizontal: ROW_PADDING_X, minHeight: 34,
      borderLeftWidth: 2, borderLeftColor: "transparent", backgroundColor: k.c.well, borderBottomWidth: 1, borderColor: k.c.lineSoft }}>
      {headers.map((key, index) => <View key={key} style={columns[index]}><Text numberOfLines={1} style={[font.micro, { color: k.c.muted, textAlign: index >= 3 ? "right" : "left" }]}>{t(key)}</Text></View>)}
      {hasPreview ? <View style={{ width: ACTION_COLUMN_WIDTH }} /> : null}
    </View>}
    {rows.map(row => {
      const rowKey = row.hostId ? `${row.hostId}:${row.id}` : row.id;
      const open = rowKey === expanded;
      const canPreviewRow = Boolean(row.agentId && onPreview);
      const speed = row.speed === null || !Number.isFinite(row.speed) ? "—" : row.speed.toFixed(1) + " tok/s";
      const cost = row.cost === null || !Number.isFinite(row.cost) ? "—" : formatCost(row.cost);
      const label = [
        row.model ?? t("unknown"),
        showHost && row.hostLabel ? row.hostLabel : null,
        t(row.status),
        smallTime(row.at),
        speed,
        t("cache"),
        percent(row.cacheHit),
        t("cost"),
        cost,
      ].filter(Boolean).join(" · ");
      const cell = (index: number, content: React.ReactNode) => <View key={index} style={[columns[index], index >= 3 ? { alignItems: "flex-end" } : {}]}>{content}</View>;
      const rowTint = open ? k.c.overlay
        : row.anomaly ? mix(k.tone("warning").solid, k.c.raised, k.dark ? 0.06 : 0.04) : k.c.raised;
      const railColor = row.status === "error" ? k.tone("danger").solid : row.anomaly ? k.tone("warning").solid : "transparent";
      return <View key={rowKey} style={{ borderBottomWidth: 1, borderColor: k.c.lineSoft }}>
        <View style={{
          flexDirection: "row",
          alignItems: compact ? "flex-start" : "center",
          borderLeftWidth: 2,
          borderLeftColor: railColor,
          backgroundColor: rowTint,
        }}>
          <Pressable testID="request-row" accessibilityRole="button" accessibilityLabel={label}
            accessibilityHint={t(open ? "collapse" : "details")} accessibilityState={{ expanded: open }}
            onPress={() => setExpanded(open ? null : rowKey)} style={({ hovered, pressed }: Hover) => [{
              flex: 1,
              minWidth: 0,
              paddingLeft: ROW_PADDING_X,
              paddingRight: compact && canPreviewRow ? 6 : compact || !hasPreview ? ROW_PADDING_X : 0,
              paddingVertical: compact ? 12 : 8,
              minHeight: compact ? 78 : 50,
              backgroundColor: pressed ? k.c.press : hovered ? k.c.hover : "transparent",
              ...(compact ? { gap: 8 } : { flexDirection: "row", alignItems: "center", columnGap: COLUMN_GAP }),
            }, motion()]}>
            {compact ? <>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Model theme={theme} hostId={hostId} row={row} showHost={showHost} t={t} /><Status theme={theme} row={row} t={t} />
                <Icon name={open ? "ChevronUp" : "ChevronDown"} size={12} color={k.c.faint} />
              </View>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 7 }}>
                <Text style={muted}>{smallTime(row.at)}</Text><Text style={{ ...ink, fontSize: 11 }}>{speed}</Text>
                <Cache theme={theme} row={row} t={t} /><Text style={ink}>{cost}</Text>
              </View>
            </> : <>
              {cell(0, <Text style={muted}>{smallTime(row.at)}</Text>)}
              {cell(1, <Model theme={theme} hostId={hostId} row={row} showHost={showHost} t={t} />)}
              {cell(2, <Status theme={theme} row={row} t={t} />)}
              {cell(3, <><Text style={ink}>{speed}</Text><Text style={muted}>{requestTime(row.ttftMs)}</Text></>)}
              {cell(4, <Text style={ink}>{number(row.input)}</Text>)}
              {cell(5, <Text style={ink}>{number(row.cached)}</Text>)}
              {cell(6, <Cache theme={theme} row={row} t={t} />)}
              {cell(7, <Text style={ink}>{number(row.output)}</Text>)}
              {cell(8, <Text style={ink}>{cost}</Text>)}
            </>}
          </Pressable>
          {compact ? (
            canPreviewRow ? (
              <View style={{ paddingTop: 12, paddingRight: ROW_PADDING_X, alignItems: "center", justifyContent: "center" }}>
                <PreviewIconButton theme={theme} compact label={t("previewConversation")} onPress={() => onPreview!(row)} />
              </View>
            ) : null
          ) : hasPreview ? (
            <View style={{ width: COLUMN_GAP + ACTION_COLUMN_WIDTH + ROW_PADDING_X, paddingLeft: COLUMN_GAP, paddingRight: ROW_PADDING_X, alignItems: "center", justifyContent: "center" }}>
              {canPreviewRow ? <PreviewIconButton theme={theme} label={t("previewConversation")} onPress={() => onPreview!(row)} /> : null}
            </View>
          ) : null}
        </View>
        {open && <Details theme={theme} hostId={hostId} row={row} showHost={showHost} attributeHostErrors={attributeHostErrors} t={t} locale={locale} openAgent={openAgent} onPreview={onPreview} />}
      </View>;
    })}
  </View>;
}
