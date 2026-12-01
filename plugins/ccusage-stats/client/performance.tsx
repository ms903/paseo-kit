import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/react-native";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { agyPerformanceRpc, diagnosticsRpc, metricIds, rosterRpc,
  type Measures, type MetricId, type PerformanceTarget, type Point, type TurnPerformance } from "../shared/performance";
import { formatDuration, outputRate, type ObservedTurn } from "./live-speed-display";
import type { SessionSpeedSample } from "../shared/speed";
import { useSpeedMessages } from "./speed-messages";
import { FONT } from "./summary";

type Copy = ReturnType<typeof useSpeedMessages>;
type Key = Parameters<Copy["t"]>[0];
const labels: Record<MetricId, Key> = {
  first: "firstLatency", stepFirst: "stepLatency", output: "speed", thinking: "thinkingRate",
  toolTime: "toolTime", success: "toolSuccess", cache: "cacheRate",
};
const sources: Record<Point["basis"], Key> = {
  clientEstimate: "estimated", clientStream: "streamObserved", provider: "provider", observed: "daemonObservation", decode: "decode", response: "response",
  "model-time": "modelTime", "whole-turn": "wholeTurn", estimated: "estimated",
  requests: "requestMeasurement", reportedCache: "provider", countedCache: "countedCache",
};

function reading(id: MetricId, p: Point, copy: Copy) {
  if (id === "first" || id === "stepFirst" || id === "toolTime") return formatDuration(p.value, copy);
  if (id === "success" || id === "cache") return new Intl.NumberFormat(copy.locale, { style: "percent", maximumFractionDigits: 1 }).format(p.value);
  return outputRate(p.value, p.approximate === true || p.basis === "estimated" || p.basis === "clientEstimate", copy);
}
function Metrics({ values, baseline, theme, copy, requests = false }: { values: Measures; baseline: Measures; theme: PluginTheme; copy: Copy; requests?: boolean }) {
  const { t } = copy;
  const muted = { fontSize: FONT.caption, color: theme.colors.foregroundMuted };
  const value = { color: theme.colors.foreground, fontSize: FONT.body };
  return <View style={{ gap: 5 }}>
    <View style={{ flexDirection: "row", gap: 8 }}>
      <Text style={[muted, { flex: 1.2 }]}>{t("measure")}</Text>
      <Text style={[muted, { flex: 1 }]}>{t("sample")}</Text>
      <Text style={[muted, { flex: 1 }]}>{t("baseline")}</Text>
    </View>
    {metricIds.filter(id => (id !== "stepFirst" || values.stepFirst) && (!requests || id !== "toolTime" && id !== "success")).map(id => {
      const current = values[id], past = baseline[id];
      return <View key={id} style={{ flexDirection: "row", gap: 8, paddingVertical: 6, borderTopWidth: 1, borderTopColor: theme.colors.border }}>
        <Text style={[value, { flex: 1.2 }]}>{t(labels[id])}</Text>
        <View style={{ flex: 1 }}><Text style={value}>{current ? reading(id, current, copy) : "—"}</Text>
          {current && <Text style={muted}>{t(sources[current.basis])}</Text>}</View>
        <View style={{ flex: 1 }}><Text style={value}>{past ? reading(id, past, copy) : "—"}</Text>
          {past && <Text style={muted}>{t("samples", { value: String(past.samples) })}</Text>}</View>
      </View>;
    })}
    {!requests && <Text style={muted}>{t("baselineHint")}</Text>}
  </View>;
}

function Disclosure({ label, open, toggle, theme, id }: { label: string; open: boolean; toggle(): void; theme: PluginTheme; id: string }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} testID={id} onPress={toggle}
    style={{ minHeight: 38, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
    <Text style={{ fontSize: FONT.title, color: theme.colors.foreground, fontWeight: "600", flexShrink: 1 }}>{label}</Text>
    <Icon name={open ? "ChevronUp" : "ChevronDown"} size={14} color={theme.colors.foregroundMuted} />
  </Pressable>;
}

function Roster({ hostId, agentId, theme, copy }: { hostId: string; agentId: string; theme: PluginTheme; copy: Copy }) {
  const read = useRpc(rosterRpc);
  const [scope, setScope] = useState<"session" | "active">("session");
  const { t } = copy;
  const query = useQuery({ queryKey: ["usage-roster", hostId, agentId, scope], queryFn: () => read({ agentId, scope }),
    refetchInterval: 5000, retry: false });
  const muted = { color: theme.colors.foregroundMuted, fontSize: FONT.caption };
  return <View style={{ gap: 6 }}>
    <View style={{ flexDirection: "row", gap: 4, flexWrap: "wrap" }}>
      {(["session", "active"] as const).map(k => <Pressable key={k} onPress={() => setScope(k)} accessibilityRole="button"
        accessibilityState={{ selected: k === scope }} style={{ paddingHorizontal: 10, paddingVertical: 6,
          borderRadius: 7, backgroundColor: k === scope ? theme.colors.surface2 : undefined }}>
        <Text style={{ color: k === scope ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: FONT.body }}>{t(k === "session" ? "sessionTree" : "hostActive")}</Text>
      </Pressable>)}
    </View>
    {query.data?.members.map(m => <View key={m.id} style={{ borderTopWidth: 1, borderTopColor: theme.colors.border,
      paddingVertical: 6, paddingLeft: m.parent ? 12 : 0, gap: 2 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8, justifyContent: "space-between" }}>
        <Text style={{ flex: 1, color: theme.colors.foreground, fontSize: FONT.body }}>{m.title}</Text>
        <Text style={{ color: m.phase === "idle" ? theme.colors.foregroundMuted : theme.colors.accent, fontSize: FONT.body }}>{t(m.phase)}</Text>
      </View>
      <Text style={muted}>{[m.parent ? t("subagent") : t("agent"), m.model || m.provider, m.mode, m.effort,
        m.thinking && t("thinkingAt", { value: reading("thinking", m.thinking, copy) })].filter(Boolean).join(" · ")}</Text>
      {m.request && <Text style={muted}>{[t("lastRequestMeta"), m.request.model, m.request.mode,
        m.request.thinking && t("thinkingAt", { value: reading("thinking", m.request.thinking, copy) })].filter(Boolean).join(" · ")}</Text>}
    </View>)}
    {query.isPending || query.isError || !query.data?.members.length ? <Text style={muted}>{t(query.isPending ? "loadingRoster" : query.isError ? "rosterError" : "noActive")}</Text> : null}
    {query.data?.partial && <Text style={muted}>{t("rosterPartial")}</Text>}
  </View>;
}

export function PerformancePanel({ theme, hostId, target, active, observed, saved, provider, basic }: {
  theme: PluginTheme; hostId: string; target: PerformanceTarget; active: boolean; observed?: ObservedTurn | null;
  saved?: SessionSpeedSample; provider?: string | null;
  basic?: { turn: TurnPerformance | null; baseline: Measures; liveFirst?: { id: string; ms: number } };
}) {
  const copy = useSpeedMessages();
  const { t } = copy;
  const [details, setDetails] = useState(false), [roster, setRoster] = useState(false);
  const read = useRpc(diagnosticsRpc), readAgy = useRpc(agyPerformanceRpc);
  const key = "agentId" in target ? ["agent", target.agentId] : [target.provider, target.sessionId];
  const q = useQuery({ queryKey: ["usage-diagnostics", hostId, ...key, details], queryFn: () => read({ target, backfill: details }), staleTime: 15_000, retry: false, enabled: details,
    refetchInterval: ({ state }) => state.data?.backfilling ? 2500 : false });
  const native = useQuery({ queryKey: ["usage-agy-request-metrics", hostId, ...key], queryFn: () => readAgy(target),
    enabled: details && provider?.split("/")[0] === "antigravity", staleTime: 60_000, retry: false });
  const latest = details && q.data && (!basic?.turn || (q.data.turn?.at ?? 0) >= basic.turn.at) ? q.data : basic;
  const turn = latest?.turn;
  const latestId = [turn && { id: turn.id, at: turn.at }, saved && { id: saved.turnId, at: Date.parse(saved.measuredAt) },
    observed?.turnId && observed.state.endedAt != null && { id: observed.turnId, at: observed.state.endedAt }]
    .filter((r): r is { id: string; at: number } => !!r).sort((a,b) => b.at - a.at)[0]?.id;
  const current = observed?.summary.prefillMs;
  const live = basic?.liveFirst;
  const last = latestId && turn?.id === latestId ? turn.values.first : undefined;
  const first = active
    ? current ?? (live && (!observed?.turnId || live.id === observed.turnId) ? live.ms : undefined)
    : last?.value ?? (observed?.turnId === latestId ? current : undefined) ?? (saved?.turnId === latestId ? saved?.ttftMs : undefined);
  const waiting = active && observed?.phase === "running" && !observed.summary.partial && observed.state.firstTextAt === null;
  const muted = { color: theme.colors.foregroundMuted, fontSize: FONT.caption };
  return <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.border, gap: 4, paddingTop: 7 }}>
    <View testID="usage-first-token" style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: FONT.body }}>{t("firstLatency")}</Text>
      <Text style={{ color: theme.colors.foreground, fontSize: FONT.title, fontWeight: "600" }}>
        {first != null ? formatDuration(first, copy) : waiting ? t("awaitingFirst") : "—"}</Text>
    </View>
    <Text style={muted}>{t(first != null ? !active && last?.basis === "provider" ? "provider" : "firstHint"
      : waiting ? "firstWaitHint" : "noFirst")}</Text>
    {"agentId" in target && <>
      <Disclosure label={t("roster")} open={roster} toggle={() => setRoster(!roster)} theme={theme} id="usage-agent-roster"/>
      {roster && <Roster agentId={target.agentId} hostId={hostId} theme={theme} copy={copy} />}
    </>}
    <Disclosure label={t("performance")} open={details} toggle={() => setDetails(!details)} theme={theme} id="usage-performance"/>
    {details && <View style={{ gap: 8 }}>
      <Text style={muted}>{turn ? [t("last"), turn.model, new Date(turn.at).toLocaleString(copy.locale)].filter(Boolean).join(" · ")
        : t(q.isPending ? "loading" : q.isError ? "diagnosticsError" : "noTurn")}</Text>
      {q.data?.backfilling && <Text style={muted}>{t("backfilling")}</Text>}
      <Metrics values={turn?.values ?? {}} baseline={latest?.baseline ?? {}} theme={theme} copy={copy}/>
      {native.data && <>
        <Text style={{ color: theme.colors.foreground, fontWeight: "600", fontSize: FONT.title }}>{t("agyRequests")}</Text>
        <Text style={muted}>{[native.data.model, native.data.mode, new Date(native.data.at).toLocaleString(copy.locale),
          t("requestCount", { value: String(native.data.requests) })].filter(Boolean).join(" · ")}</Text>
        <Metrics requests values={native.data.values} baseline={native.data.baseline} copy={copy} theme={theme}/>
      </>}
      {native.isFetching && <Text style={muted}>{t("readingAgy")}</Text>}
      {native.isError && <Text style={muted}>{t("agyReadError")}</Text>}
    </View>}
  </View>;
}
