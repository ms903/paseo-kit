import { diagnosticsRpc } from "../shared/performance";
import type { PluginTheme } from "@getpaseo/plugin";
import { useAgent, useSettings } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View, type TextStyle } from "react-native";
import { CCUSAGE_SETTINGS } from "../shared/settings";
import { sessionSpeedRpc, type SessionSpeedSample } from "../shared/speed";
import { useFocusedAgentComposer, type ReadAgentComposer } from "./composer-focus";
import { chartColors } from "./data";
import { usePeerRpc, type CurrentHost } from "./fleet-data";
import { formatDuration, LiveTurnDetails, observedMeasurement, observedPause, outputRate, type ObservedTurn } from "./live-speed-display";
import { groupTurnSpeeds, recentSpeedReference } from "./speed-format";
import { PerformancePanel } from "./performance";
import { useSpeedMessages } from "./speed-messages";
import { FONT } from "./summary";
import { useLiveSpeed, type TurnSpeedRuntime } from "./turn-speed";
import { TREND_SECONDS } from "./turn-speed/trend";
import { Button, font, kit, motion, Notice, tabular, type PressState } from "./ui-kit";

type SpeedTarget = { agentId: string } | { sessionId: string; provider: string };
type Copy = ReturnType<typeof useSpeedMessages>;

const basisLabels = {
  response: "response",
  "whole-turn": "wholeTurn",
  decode: "decode",
  "model-time": "modelTime",
} as const;
const RECENT_TURNS = 5;

export function speedQueryKey(hostId: string, target: SpeedTarget) {
  return "agentId" in target
    ? ["usage-session-speed", hostId, "agent", target.agentId] as const
    : ["usage-session-speed", hostId, "provider", target.provider, target.sessionId] as const;
}

function labelRate(sample: SessionSpeedSample, copy: Copy): string {
  return outputRate(sample.tokensPerSecond, sample.approximate, copy);
}

function sourceLabel(sample: SessionSpeedSample, { t }: Copy): string {
  const basis = sample.source === "observed" && sample.basis === "whole-turn" ? "adjustedTurn" : basisLabels[sample.basis];
  return `${t(basis)} · ${t(sample.source)}`;
}

function details(sample: SessionSpeedSample, copy: Copy): string {
  const { t, locale } = copy;
  return [
    sample.outputTokens === undefined ? null
      : t("tokens", { value: new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(sample.outputTokens) }),
    sample.durationMs === undefined ? null : t("duration", { value: formatDuration(sample.durationMs, copy) }),
  ].filter(Boolean).join(" · ");
}

function measurementTime(sample: SessionSpeedSample, clock: Intl.DateTimeFormat): string | null {
  const at = Date.parse(sample.measuredAt);
  return Number.isFinite(at) ? clock.format(at) : null;
}

type SpeedPanelProps = {
  theme: PluginTheme;
  hostId: string;
  currentHost?: CurrentHost;
  agentId?: string;
  target: SpeedTarget;
  clock?: Intl.DateTimeFormat;
  readAgentComposer?: ReadAgentComposer;
  runtime?: TurnSpeedRuntime;
  dense?: boolean;
  surface?: "raised" | "inset";
  usageSummary?: ReactNode;
  tokenBreakdown?: ReactNode;
  children?: ReactNode;
};

export function SessionSpeed(props: SpeedPanelProps) {
  const settings = useSettings(CCUSAGE_SETTINGS);
  if (settings.status !== "ready" || !settings.values.showSessionSpeed) return <>{props.usageSummary}{props.tokenBreakdown}{props.children}</>;
  if ("agentId" in props.target) {
    return <AgentSpeed key={`${props.hostId}:${props.target.agentId}`} {...props} agentId={props.target.agentId} windowSeconds={settings.values.speedWindowSeconds} />;
  }
  return <SessionSpeedContent {...props} windowSeconds={settings.values.speedWindowSeconds} />;
}

function AgentSpeed({ agentId, readAgentComposer, runtime, ...props }: SpeedPanelProps & { agentId: string; windowSeconds: number }) {
  const status = useAgent(agentId, (agent) => agent.status);
  const provider = useAgent(agentId, agent => agent.provider);
  const focused = useFocusedAgentComposer(agentId, readAgentComposer, true);
  const observed = useLiveSpeed({ runtime: focused ? runtime : undefined, agentId, windowSeconds: props.windowSeconds });
  return <SessionSpeedContent {...props} agentId={agentId} observed={observed} provider={provider} agentRunning={status === null ? undefined : status === "running"} />;
}

function SessionSpeedContent({ theme, hostId, currentHost, agentId, target, clock, windowSeconds, agentRunning, observed, provider, dense = false, surface = "raised", usageSummary, tokenBreakdown, children }: SpeedPanelProps & {
  windowSeconds: number;
  agentRunning?: boolean;
  observed?: ObservedTurn | null;
  provider?: string | null;
}) {
  const copy = useSpeedMessages();
  const { t, locale } = copy;
  const peerOrigin = currentHost ?? { id: hostId, label: hostId };
  const read = usePeerRpc(peerOrigin, hostId, sessionSpeedRpc);
  const readDiagnostics = usePeerRpc(peerOrigin, hostId, diagnosticsRpc);
  const current = "agentId" in target;
  const [expanded, setExpanded] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const query = useQuery({
    queryKey: speedQueryKey(hostId, target),
    queryFn: () => read(target),
    retry: false,
    staleTime: current ? 0 : 30_000,
    refetchOnReconnect: true,
    refetchOnWindowFocus: false,
  });
  const diagnostics = useQuery({ queryKey: [...speedQueryKey(hostId, target), "diagnostics"],
    queryFn: () => readDiagnostics({ target }), staleTime: 15_000, retry: false,
    refetchInterval: ({ state }) => agentRunning && observed?.summary.prefillMs == null && !state.data?.liveFirst ? 4000 : false });
  const refetchDiagnostics = diagnostics.refetch;
  const previousRunning = useRef(agentRunning);
  const { refetch } = query;
  useEffect(() => {
    if (previousRunning.current !== agentRunning) {
      previousRunning.current = agentRunning;
      void refetch();
      void refetchDiagnostics();
    }
  }, [agentRunning, refetch, refetchDiagnostics]);
  const completedTurnId = observed?.phase === "completed" ? observed.turnId : null;
  useEffect(() => {
    if (!completedTurnId) return;
    // Completed measurements can arrive after the stream has announced its terminal event.
    const timer = setTimeout(() => { void refetch(); void refetchDiagnostics(); }, 750);
    return () => clearTimeout(timer);
  }, [completedTurnId, refetch, refetchDiagnostics]);
  const groups = groupTurnSpeeds(query.data?.turns ?? []);
  const active = observed && observed.phase !== "idle" ? observed.phase === "running" : agentRunning ?? query.data?.active === true;
  const pause = observedPause(observed);
  const measured = observedMeasurement(observed);
  const latest = groups[0];
  const performance = diagnostics.data?.turn;
  const captured = performance?.values.output;
  const fallback: SessionSpeedSample | undefined = performance && captured ? {
    turnId: performance.id, measuredAt: new Date(performance.at).toISOString(), tokensPerSecond: captured.value,
    approximate: captured.approximate || captured.basis === "estimated" || captured.basis === "clientEstimate",
    basis: captured.basis === "response" || captured.basis === "model-time" || captured.basis === "whole-turn" ? captured.basis : "decode",
    source: ["response", "model-time", "whole-turn", "provider"].includes(captured.basis) ? "provider" : "observed",
  } : undefined;
  const recorded = latest?.[0];
  const primary = fallback && (!recorded || (recorded.turnId !== fallback.turnId && Date.parse(recorded.measuredAt) < performance!.at))
    ? fallback : recorded;
  const finalProvider = !active && measured && latest?.find((sample) =>
    sample.turnId === measured.sample.turnId && sample.source === "provider");
  const useObserved = !!measured && !finalProvider &&
    (active || !primary || Date.parse(measured.sample.measuredAt) >= Date.parse(primary.measuredAt));
  const main = finalProvider || (useObserved ? measured.sample : active ? undefined : primary);
  const reference = active && !main && !pause ? recentSpeedReference(groups, Date.now(), observed?.turnId) : null;
  const alternates = main && latest?.filter((sample) => sample.turnId === main.turnId &&
    (sample.basis !== main.basis || sample.source !== main.source));
  const liveDetails = observed && observed.phase !== "idle" && (active || useObserved) ? observed : null;
  const history = groups.some(([sample]) => sample.turnId !== main?.turnId) ? groups.slice(0, RECENT_TURNS) : [];
  const chartBasis = history[0]?.[0];
  const chartSeries = chartBasis ? history.flat().filter((sample) => sample.basis === chartBasis.basis && sample.source === chartBasis.source) : [];
  const chartMaximum = chartSeries.length > 1 ? Math.max(...chartSeries.map(({ tokensPerSecond }) => tokensPerSecond)) : 0;
  const clockFormat = clock ?? new Intl.DateTimeFormat(locale, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
  const muted: TextStyle = { fontSize: FONT.caption, color: kit(theme).c.muted, fontVariant: ["tabular-nums"] };
  const speedNote = pause ? t(pause) : main?.approximate ? t("estimated") : !main && active ? t("collecting") : undefined;

  const turnDetails = liveDetails && <>
    <SpeedExpander dense={dense} label={t("turnDetails")} expanded={detailsOpen} onChange={setDetailsOpen} theme={theme} testID="usage-session-speed-details" />
    {detailsOpen && <LiveTurnDetails dense={dense} turn={liveDetails} copy={copy} theme={theme} />}
  </>;

  return (
    <View testID="usage-session-speed" style={{ gap: dense ? 6 : 10 }}>
      <PerformancePanel theme={theme} hostId={hostId} currentHost={peerOrigin} agentId={agentId} target={target} active={active} observed={observed} dense={dense} surface={surface}
        saved={main} basic={diagnostics.data} provider={"provider" in target ? target.provider : provider}
        speed={main ? labelRate(main, copy) : undefined} speedNote={speedNote}>
        {dense && <>{usageSummary}{turnDetails}{tokenBreakdown}</>}
        {main && <SpeedNote sample={main} copy={copy} clock={active ? undefined : clockFormat} style={muted} />}
        {!active && alternates?.map(sample => <SpeedRow key={sample.basis + ":" + sample.source} sample={sample} copy={copy} theme={theme} />)}
        {reference ? <Text style={muted}>
          {t("speedReference", { value: `${outputRate(reference.rate, false, copy)} · ${t(basisLabels[reference.basis])}` })}
        </Text> : null}
        {observed?.trend.length ? <OutputTrend points={observed.trend} theme={theme} dense={dense} surface={surface} /> : null}
        {query.isError ? (
          <Notice theme={theme} tone="warning" body={(main || active) ? t(active || useObserved ? "historyError" : "error") : null}
            action={<Button theme={theme} size="sm" variant="ghost" icon="RefreshCw" label={t("retry")} onPress={() => void query.refetch()} />} />
        ) : null}
        {!dense && turnDetails}
        {history.length ? (
          <>
            <SpeedExpander dense={dense} label={t("recentTurns")} expanded={expanded} onChange={setExpanded} theme={theme} testID="usage-session-speed-history" />
            {expanded ? history.map((turn) => (
              <View key={turn[0]!.turnId} style={{ padding: 10, gap: 5, borderRadius: 10,
                backgroundColor: surface === "inset" ? kit(theme).c.inset : kit(theme).c.well,
                borderWidth: surface === "inset" ? 0 : 1, borderColor: surface === "inset" ? "transparent" : kit(theme).c.lineSoft }}>
                <SpeedNote sample={turn[0]!} copy={copy} clock={clockFormat} style={muted} />
                {turn.map((sample) => <SpeedRow key={`${sample.basis}:${sample.source}`} sample={sample} copy={copy} theme={theme}
                  chartMaximum={chartSeries.includes(sample) ? chartMaximum : 0} />)}
              </View>
            )) : null}
          </>
        ) : null}
        {!dense && usageSummary}
        {children}
      </PerformancePanel>
    </View>
  );
}

const OutputTrend = memo(function OutputTrend({ points, theme, dense, surface = "raised" }: {
  dense: boolean;
  points: readonly (number | null)[];
  theme: PluginTheme;
  surface?: "raised" | "inset";
}) {
  const copy = useSpeedMessages();
  const peak = Math.max(...points.map((point) => point ?? 0));
  if (peak <= 0) return null;
  const color = chartColors(theme)[0];
  const k = kit(theme);
  const label = copy.t("trend", { value: String(TREND_SECONDS) });
  const scale = copy.t("trendPeak", { value: outputRate(peak, true, copy) });
  const start = TREND_SECONDS - points.length;
  return <View testID="usage-speed-trend" accessibilityRole="image" accessibilityLabel={`${label}. ${scale}`} style={{ gap: 4 }}>
    <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
      <Text style={[font.micro, { color: k.c.muted }]}>{label}</Text>
      <Text style={[font.caption, tabular, { color: k.c.muted }]}>{scale}</Text>
    </View>
    <View importantForAccessibility="no-hide-descendants" style={{ flexDirection: "row", alignItems: "flex-end", gap: 1, height: dense ? 22 : 34,
      backgroundColor: surface === "inset" ? k.c.inset : k.c.well, borderRadius: 6, overflow: "hidden",
      borderWidth: surface === "inset" ? 0 : 1, borderColor: surface === "inset" ? "transparent" : k.c.lineSoft, paddingHorizontal: 3, paddingTop: 2 }}>
      {Array.from({ length: TREND_SECONDS }, (_, index) => {
        const point = points[index - start];
        return <View key={index} style={{ flex: 1, minWidth: 0, minHeight: point ? 1 : 0,
          height: `${point ? point / peak * 100 : 0}%`, borderTopLeftRadius: 1, borderTopRightRadius: 1, backgroundColor: color,
          opacity: 0.35 + 0.65 * (index / TREND_SECONDS) }} />;
      })}
    </View>
  </View>;
});

function SpeedExpander({ label, expanded, onChange, theme, testID, dense }: {
  dense: boolean;
  label: string;
  expanded: boolean;
  onChange(expanded: boolean): void;
  theme: PluginTheme;
  testID: string;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded }} testID={testID} onPress={() => onChange(!expanded)}
      style={({ hovered, pressed }: PressState) => [{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6,
        minHeight: dense ? 28 : 36, marginHorizontal: -6, paddingHorizontal: 6, borderRadius: 8,
        backgroundColor: pressed ? kit(theme).c.press : hovered ? kit(theme).c.hover : undefined }, motion()]}>
      <Text style={{ flexShrink: 1, color: kit(theme).c.fg, fontSize: FONT.body, fontWeight: "600" }}>{label}</Text>
      <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={14} color={kit(theme).c.faint} />
    </Pressable>
  );
}

function SpeedNote({ sample, copy, clock, style }: {
  sample: SessionSpeedSample;
  copy: Copy;
  clock?: Intl.DateTimeFormat;
  style: TextStyle;
}) {
  const text = [clock && measurementTime(sample, clock), details(sample, copy)].filter(Boolean).join(" · ");
  return text ? <Text style={style}>{text}</Text> : null;
}

function SpeedRow({ sample, copy, theme, chartMaximum = 0 }: {
  sample: SessionSpeedSample;
  copy: Copy;
  theme: PluginTheme;
  chartMaximum?: number;
}) {
  return (
    <View style={{ gap: 3 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: 8 }}>
        <Text style={{ flexGrow: 1, fontSize: FONT.caption, color: kit(theme).c.muted }}>
          {sourceLabel(sample, copy)}
        </Text>
        <Text style={{ fontSize: FONT.body, fontWeight: "600", color: kit(theme).c.fg, fontVariant: ["tabular-nums"] }}>
          {labelRate(sample, copy)}
        </Text>
      </View>
      {chartMaximum > 0 ? (
        <View style={{ height: 4, borderRadius: 2, backgroundColor: kit(theme).c.track, overflow: "hidden" }}>
          <View importantForAccessibility="no" style={{
            height: "100%", minWidth: 1, borderRadius: 2, width: `${sample.tokensPerSecond / chartMaximum * 100}%`, backgroundColor: chartColors(theme)[0],
          }} />
        </View>
      ) : null}
    </View>
  );
}
