import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { agyPerformanceRpc, diagnosticsRpc, rosterRpc,
  type AgentPhase, type Measures, type Member, type MetricId, type PerformanceTarget, type Point, type TurnPerformance } from "../shared/performance";
import type { SessionSpeedSample } from "../shared/speed";
import { usePeerRpc, type CurrentHost } from "./fleet-data";
import { agentLabel } from "./format";
import { formatDuration, outputRate, type ObservedTurn } from "./live-speed-display";
import { ProviderGlyph } from "./provider-icon";
import { useSpeedMessages } from "./speed-messages";
import { cardGrid, cardSurface, KpiCard, StatusBadge, Tabs } from "./tremor/blocks";
import { EmptyState, font, kit, mono, Notice, Skeleton, tabular } from "./ui-kit";

type Copy = ReturnType<typeof useSpeedMessages>;
type Key = Parameters<Copy["t"]>[0];
const DIAGNOSTIC_METRICS: readonly MetricId[] = ["first", "output", "thinking", "toolTime", "success", "cache"];
const labels: Record<MetricId, Key> = {
  first: "firstLatency", stepFirst: "stepLatency", output: "speed", thinking: "thinkingRate",
  toolTime: "toolTime", success: "toolSuccess", cache: "cacheRate",
};
const phaseTones = { generating: "green", working: "blue", tool: "violet", waiting: "amber", idle: "gray", archived: "gray" } as const satisfies Record<AgentPhase, string>;

function reading(id: MetricId, p: Point, copy: Copy) {
  if (id === "first" || id === "stepFirst" || id === "toolTime") {
    const formatted = formatDuration(p.value, copy);
    return id === "toolTime" && p.approximate === true ? `≈${formatted}` : formatted;
  }
  if (id === "success" || id === "cache") return new Intl.NumberFormat(copy.locale, { style: "percent", maximumFractionDigits: 1 }).format(p.value);
  return outputRate(p.value, p.approximate === true || p.basis === "estimated" || p.basis === "clientEstimate", copy);
}

function missingLabel(
  id: MetricId,
  missing: TurnPerformance["missing"] | undefined,
  requests: boolean,
  active: boolean,
  hasSample: boolean,
  { t }: Copy,
): string {
  if (requests && (id === "toolTime" || id === "success")) return t("metricTurnViewOnly");
  const reason = missing?.[id];
  if (reason === "no-tools" || ((id === "toolTime" || id === "success") && (missing?.toolTime === "no-tools" || missing?.success === "no-tools"))) {
    return t("metricNoTools");
  }
  if (reason === "no-thinking") return t("metricNoThinking");
  if (!hasSample) return active ? t("collecting") : t("metricNoSample");
  return t("metricUnreported");
}

function Metrics({ values, missing, baseline, theme, copy, requests, active, hasSample, dense, surface = "raised" }: {
  values: Measures; missing?: TurnPerformance["missing"]; baseline: Measures; theme: PluginTheme; copy: Copy;
  requests: boolean; active: boolean; hasSample: boolean; dense: boolean; surface?: "raised" | "inset";
}) {
  const { t } = copy;
  const format = new Intl.NumberFormat(copy.locale, { maximumFractionDigits: 1 });
  return <View testID="usage-diagnostics-grid" style={[cardGrid, dense ? { gap: 8 } : null]}>
    {DIAGNOSTIC_METRICS.map(id => {
      const current = values[id], past = baseline[id];
      let badge: ReactNode;
      if (current && past && current.basis === past.basis) {
        const diff = current.value - past.value;
        const fraction = id === "success" || id === "cache";
        const delta = fraction ? diff * 100 : past.value > 0 ? 100 * diff / past.value : undefined;
        if (delta !== undefined && Number.isFinite(delta)) {
          const direction = Math.sign(Math.round(delta * 10));
          const improves = (id === "first" || id === "stepFirst" || id === "toolTime") ? direction < 0 : direction > 0;
          const magnitude = (direction > 0 ? "+" : direction < 0 ? "−" : "") + format.format(Math.abs(delta));
          badge = <StatusBadge theme={theme} tone={direction === 0 ? "gray" : improves ? "green" : "red"}
            icon={direction === 0 ? "Minus" : direction > 0 ? "ArrowUpRight" : "ArrowDownRight"}
            label={fraction ? t("percentPoints", { value: magnitude }) : magnitude + "%"} />;
        }
      }
      const note = id === "first" && values.stepFirst
        ? t("stepAvgNote", { value: reading("stepFirst", values.stepFirst, copy) })
        : undefined;
      const footer = past
        ? [t("sinceBaseline", { value: reading(id, past, copy) }), t("samples", { value: String(past.samples) })].join(" · ")
        : t("noBaselineYet");
      return <KpiCard key={id} testID={`usage-metric-${id}`} valueID={`usage-metric-value-${id}`}
        theme={theme} label={t(labels[id])}
        value={current ? reading(id, current, copy) : missingLabel(id, missing, requests, active, hasSample, copy)}
        placeholder={!current} note={note} badge={badge} footer={footer} footerTone={past ? "muted" : "faint"}
        dense={dense} surface={surface} />;
    })}
  </View>;
}

function memberMeta(m: Member, copy: Copy, includeProvider: boolean) {
  const { t, locale } = copy;
  const providerFamily = m.provider && m.provider !== "unknown" ? m.provider.split("/")[0] : undefined;
  const providerText = providerFamily ? agentLabel(providerFamily, locale) : null;
  const effectiveModel = m.model && m.model !== m.provider
    ? m.model
    : (m.request?.model || (!providerText ? m.model || m.provider : null));
  const effectiveMode = m.mode || m.request?.mode || null;
  const effectiveThinking = m.thinking ?? m.request?.thinking ?? null;
  const parts = includeProvider
    ? [providerText, effectiveModel, effectiveMode, m.effort, effectiveThinking && t("thinkingAt", { value: reading("thinking", effectiveThinking, copy) })]
    : [effectiveModel || providerText, effectiveMode, m.effort, effectiveThinking && t("thinkingAt", { value: reading("thinking", effectiveThinking, copy) })];
  return { providerFamily, text: parts.filter(Boolean).join(" · ") };
}

function Roster({ hostId, currentHost, agentId, theme, copy, dense, surface = "raised" }: {
  hostId: string; currentHost: CurrentHost; agentId: string; theme: PluginTheme; copy: Copy; dense: boolean; surface?: "raised" | "inset";
}) {
  const read = usePeerRpc(currentHost, hostId, rosterRpc);
  const { t } = copy;
  const query = useQuery({
    queryKey: ["usage-roster", hostId, agentId, "session"],
    queryFn: () => read({ agentId, scope: "session" }),
    refetchInterval: 5000,
    retry: false,
  });
  const k = kit(theme);
  const rawMembers = query.data?.members ?? [];
  const byId = new Map(rawMembers.map(m => [m.id, m]));
  const depthOf = (id: string) => {
    let d = 0, cur = byId.get(id)?.parent ?? null;
    const seen = new Set([id]);
    while (cur && byId.has(cur) && !seen.has(cur) && d < 4) {
      seen.add(cur);
      d += 1;
      cur = byId.get(cur)?.parent ?? null;
    }
    return d;
  };
  const childrenByParent = new Map<string, Member[]>();
  const roots: Member[] = [];
  for (const m of rawMembers) {
    if (m.parent && byId.has(m.parent) && m.parent !== m.id) {
      const list = childrenByParent.get(m.parent) ?? [];
      list.push(m);
      childrenByParent.set(m.parent, list);
    } else {
      roots.push(m);
    }
  }
  roots.sort((a, b) => Number(b.id === agentId) - Number(a.id === agentId));
  const orderedMembers: Member[] = [];
  const visited = new Set<string>();
  const walk = (m: Member) => {
    if (visited.has(m.id)) return;
    visited.add(m.id);
    orderedMembers.push(m);
    for (const child of childrenByParent.get(m.id) ?? []) walk(child);
  };
  for (const r of roots) walk(r);
  for (const m of rawMembers) walk(m);

  const primaryMember = orderedMembers.find(m => m.id === agentId) ?? orderedMembers[0];
  const childMembers = primaryMember ? orderedMembers.filter(m => m.id !== primaryMember.id) : [];

  const activeChildren = childMembers.filter(m => m.phase !== "idle" && m.phase !== "archived").length;
  const archivedChildren = childMembers.filter(m => m.phase === "archived").length;
  const subagentSummary = [
    activeChildren > 0 ? t("rosterCountActive", { value: String(activeChildren) }) : null,
    t("rosterCountTotal", { value: String(childMembers.length) }),
    archivedChildren > 0 ? t("rosterCountArchived", { value: String(archivedChildren) }) : null,
  ].filter(Boolean).join(" · ");

  const primaryMeta = primaryMember ? memberMeta(primaryMember, copy, true) : null;
  const primaryArchived = primaryMember?.phase === "archived";

  return <View style={{ gap: dense ? 6 : 10 }}>
    {primaryMember && (
      <View
        testID="usage-roster-primary"
        style={[
          surface === "inset"
            ? { borderRadius: 11, borderWidth: 0, backgroundColor: primaryArchived ? k.c.well : k.c.inset }
            : [cardSurface(theme), { backgroundColor: primaryArchived ? k.c.well : k.c.raised }],
          { paddingVertical: dense ? 8 : 11, paddingHorizontal: dense ? 10 : 13, gap: dense ? 3 : 5, overflow: "hidden" },
        ]}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
          {primaryMeta?.providerFamily ? (
            <ProviderGlyph
              provider={primaryMeta.providerFamily}
              hostId={hostId}
              size={dense ? 14 : 15}
              color={primaryArchived ? k.c.faint : k.c.muted}
              fallback={<Icon name="Bot" size={dense ? 13 : 14} color={primaryArchived ? k.c.faint : k.c.muted} />}
            />
          ) : (
            <Icon name="Bot" size={dense ? 13 : 14} color={primaryArchived ? k.c.faint : k.c.muted} />
          )}
          <Text numberOfLines={1} style={[font.label, { flex: 1, minWidth: 0, fontSize: dense ? 12.5 : 13.5, lineHeight: dense ? 17 : 19, color: primaryArchived ? k.c.muted : k.c.fg }]}>
            {primaryMember.title}
          </Text>
          <StatusBadge theme={theme} tone={phaseTones[primaryMember.phase]} icon={primaryArchived ? "Archive" : undefined} label={t(primaryMember.phase)} dot={!primaryArchived} />
        </View>
        {primaryMeta?.text ? (
          <Text numberOfLines={1} style={[font.caption, tabular, { fontSize: dense ? 11 : 12, lineHeight: dense ? 15 : 17, color: primaryArchived ? k.c.faint : k.c.muted }]}>
            {primaryMeta.text}
          </Text>
        ) : null}
      </View>
    )}
    {primaryMember && childMembers.length > 0 && (
      <View style={{ gap: dense ? 4 : 6 }}>
        <View testID="usage-roster-subagents-header" style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 2 }}>
          <Icon name="GitBranch" size={12} color={k.c.muted} />
          <Text numberOfLines={1} style={[font.caption, { fontWeight: "600", color: k.c.muted }]}>{t("subagentsHeading")}</Text>
          <View style={{ flex: 1 }} />
          <Text numberOfLines={1} style={[font.caption, tabular, { color: k.c.faint, flexShrink: 1 }]}>{subagentSummary}</Text>
        </View>
        <View
          testID="usage-roster-subagents-list"
          style={[
            surface === "inset"
              ? { borderRadius: 11, borderWidth: 0, backgroundColor: k.c.inset }
              : cardSurface(theme),
            { overflow: "hidden" },
          ]}
        >
          {childMembers.map((m, index) => {
            const depth = depthOf(m.id);
            const isArchived = m.phase === "archived";
            const meta = memberMeta(m, copy, false);
            return (
              <View
                key={m.id}
                testID={`usage-roster-child-${m.id}`}
                style={{
                  paddingVertical: dense ? 7 : 9,
                  paddingHorizontal: dense ? 10 : 12,
                  gap: dense ? 2 : 3,
                  borderTopWidth: index > 0 ? 1 : 0,
                  borderTopColor: k.c.lineSoft,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  {meta.providerFamily ? (
                    <ProviderGlyph
                      provider={meta.providerFamily}
                      hostId={hostId}
                      size={13}
                      color={isArchived ? k.c.faint : k.c.muted}
                      fallback={<Icon name="GitBranch" size={12} color={isArchived ? k.c.faint : k.c.muted} />}
                    />
                  ) : (
                    <Icon name="GitBranch" size={12} color={isArchived ? k.c.faint : k.c.muted} />
                  )}
                  {depth > 1 ? (
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 0 }}>
                      <Text style={{ fontSize: 11, lineHeight: 14, color: k.c.faint }}>↳</Text>
                      <View style={{ paddingHorizontal: 4, minHeight: 15, borderRadius: 4, backgroundColor: k.c.well, alignItems: "center", justifyContent: "center" }}>
                        <Text style={[tabular, { fontSize: 9.5, lineHeight: 13, fontWeight: "600", color: k.c.muted }]}>{`L${depth}`}</Text>
                      </View>
                    </View>
                  ) : null}
                  <Text numberOfLines={1} style={[font.small, { flex: 1, minWidth: 0, fontWeight: "500", fontSize: dense ? 12 : 12.5, lineHeight: dense ? 16 : 17, color: isArchived ? k.c.muted : k.c.fg }]}>
                    {m.title}
                  </Text>
                  <StatusBadge theme={theme} tone={phaseTones[m.phase]} icon={isArchived ? "Archive" : undefined} label={t(m.phase)} dot={!isArchived} />
                </View>
                {meta.text ? (
                  <Text numberOfLines={1} style={[font.caption, tabular, { fontSize: dense ? 10.5 : 11.5, lineHeight: dense ? 14 : 16, color: isArchived ? k.c.faint : k.c.muted }]}>
                    {meta.text}
                  </Text>
                ) : null}
              </View>
            );
          })}
        </View>
      </View>
    )}
    {primaryMember && childMembers.length === 0 && (
      <View testID="usage-roster-no-subagents" style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 4, paddingVertical: dense ? 2 : 4 }}>
        <Icon name="GitBranch" size={11} color={k.c.faint} />
        <Text style={[font.caption, { color: k.c.faint }]}>{t("noSubagents")}</Text>
      </View>
    )}
    {!primaryMember && (
      query.isPending ? <View style={{ gap: 6 }}><Skeleton theme={theme} height={dense ? 46 : 60} /><Skeleton theme={theme} height={dense ? 46 : 60} /></View>
        : query.isError ? <Notice theme={theme} tone="danger" body={t("rosterError")} />
        : <EmptyState theme={theme} compact icon="Bot" title={t("noSessionAgents")} />
    )}
    {query.data?.partial && <Notice theme={theme} tone="warning" body={t("rosterPartial")} />}
  </View>;
}

type Section = "overview" | "agents" | "diagnostics";
export function PerformancePanel({ theme, hostId, currentHost, agentId, target, active, observed, saved, provider, basic, speed, speedNote, children, dense = false, surface = "raised" }: {
  theme: PluginTheme; hostId: string; currentHost?: CurrentHost; agentId?: string; target: PerformanceTarget; active: boolean; observed?: ObservedTurn | null;
  saved?: SessionSpeedSample; provider?: string | null; speed?: string; speedNote?: string; children?: ReactNode; dense?: boolean;
  surface?: "raised" | "inset";
  basic?: { turn: TurnPerformance | null; baseline: Measures; liveFirst?: { id: string; ms: number } };
}) {
  const copy = useSpeedMessages();
  const { t } = copy;
  const peerOrigin = currentHost ?? { id: hostId, label: hostId };
  const [section, setSection] = useState<Section>("overview");
  const [source, setSource] = useState<"turn" | "requests" | null>(null);
  const details = section === "diagnostics";
  const read = usePeerRpc(peerOrigin, hostId, diagnosticsRpc), readAgy = usePeerRpc(peerOrigin, hostId, agyPerformanceRpc);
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
  const current = observed?.summary.prefillMs, live = basic?.liveFirst;
  const last = latestId && turn?.id === latestId ? turn.values.first : undefined;
  const first = active
    ? current ?? (live && (!observed?.turnId || live.id === observed.turnId) ? live.ms : undefined)
    : last?.value ?? (observed?.turnId === latestId ? current : undefined) ?? (saved?.turnId === latestId ? saved?.ttftMs : undefined);
  const streamFirst = first != null && (active || (last ? last.basis === "observed" || last.basis === "clientStream"
    : (observed?.turnId === latestId && current != null) || (saved?.turnId === latestId && saved?.source === "observed")));
  const waiting = active && observed?.phase === "running" && !observed.summary.partial && observed.state.firstTextAt === null;
  const k = kit(theme);
  const muted = { color: k.c.muted, fontSize: 12, lineHeight: 17 };
  const rosterAgentId = agentId || ("agentId" in target ? target.agentId : undefined);
  const tabs: { key: Section; text: string; id: string }[] = [{ key: "overview", text: t("overviewTab"), id: "usage-overview" }];
  if (rosterAgentId) tabs.push({ key: "agents", text: t("agentsTab"), id: "usage-agent-roster" });
  tabs.push({ key: "diagnostics", text: t("diagnosticsTab"), id: "usage-performance" });
  const requests = !!native.data && (source === "requests" || (!turn && source === null));
  const sample = requests ? native.data : turn;
  const rawBaseline = (requests ? native.data?.baseline : latest?.baseline) ?? {};
  let effectiveValues: Measures = sample?.values ?? {};
  let effectiveMissing: TurnPerformance["missing"] | undefined = !requests ? turn?.missing : undefined;
  let effectiveBaseline: Measures = rawBaseline;
  if (!requests && turn && native.data && (!turn.model || turn.model === native.data.model)) {
    let nextValues: Measures | undefined;
    let nextMissing: TurnPerformance["missing"] | undefined;
    let nextBaseline: Measures | undefined;
    for (const id of ["cache", "thinking"] as const) {
      if (!effectiveValues[id] && native.data.values[id] && turn.missing?.[id] === undefined) {
        nextValues ??= { ...effectiveValues };
        nextValues[id] = native.data.values[id];
        if (effectiveMissing?.[id]) {
          nextMissing ??= { ...effectiveMissing };
          delete nextMissing[id];
        }
      }
      const curVal = (nextValues ?? effectiveValues)[id];
      const curBase = (nextBaseline ?? effectiveBaseline)[id];
      const natBase = native.data.baseline[id];
      if (natBase && (!curBase || (curVal && curBase.basis !== curVal.basis && natBase.basis === curVal.basis))) {
        nextBaseline ??= { ...effectiveBaseline };
        nextBaseline[id] = natBase;
      }
    }
    if (nextValues) effectiveValues = nextValues;
    if (nextMissing) effectiveMissing = nextMissing;
    if (nextBaseline) effectiveBaseline = nextBaseline;
  }
  const hasAnyBaseline = DIAGNOSTIC_METRICS.some(id => Boolean(effectiveBaseline[id]));
  const isBackfilling = !requests && Boolean(q.data?.backfilling);
  return <View style={{ gap: dense ? 7 : 14 }}>
    <Tabs<Section> theme={theme} label={t("sessionUsage")} items={tabs} selected={section} onSelect={setSection} dense={dense} />
    {section === "overview" && <>
      <View style={cardGrid}>
        <KpiCard theme={theme} testID="usage-first-token" icon="Timer" tone="blue" label={t("firstLatency")} dense={dense} surface={surface}
          value={first != null ? formatDuration(first, copy) : waiting ? t("awaitingFirst") : "—"} note={streamFirst ? t("withReasoning") : undefined} />
        <KpiCard theme={theme} valueID="usage-session-speed-rate" icon="Zap" tone="violet" label={t("speed")} dense={dense} surface={surface}
          value={speed || "—"} note={speedNote} />
      </View>
      {children}
    </>}
    {section === "agents" && rosterAgentId && <Roster agentId={rosterAgentId} hostId={hostId} currentHost={peerOrigin} theme={theme} copy={copy} dense={dense} surface={surface} />}
    {details && <View style={{ gap: dense ? 7 : 12 }}>
      <Text accessibilityRole="header" style={[dense ? font.label : font.title, { color: k.c.fg }]}>{t("performance")}</Text>
      {native.data && turn && <Tabs<"turn" | "requests"> theme={theme} label={t("measure")} solid dense={dense} selected={requests ? "requests" : "turn"} onSelect={setSource}
        items={[{ key: "turn", text: t("turnTab") }, { key: "requests", text: t("requestsTab") }]} />}
      {sample && <View style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: dense ? 8 : 10, borderRadius: 10,
        backgroundColor: surface === "inset" ? k.c.inset : k.c.well,
        borderWidth: surface === "inset" ? 0 : 1, borderColor: surface === "inset" ? "transparent" : k.c.lineSoft }}>
        <Icon name={requests ? "List" : "Activity"} size={15} color={k.c.muted} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text numberOfLines={1} style={[mono(), { color: k.c.fg, fontSize: 12, fontWeight: "600" }]}>{sample.model || t(requests ? "requestsTab" : "turnTab")}</Text>
          <Text style={[muted, tabular, { fontSize: 11 }]}>{[!turn && requests && t("requestsTab"), requests && native.data?.mode, new Date(sample.at).toLocaleString(copy.locale),
            requests && native.data && t("requestCount", { value: String(native.data.requests) })].filter(Boolean).join(" · ")}</Text>
        </View>
      </View>}
      {sample ? <Metrics values={effectiveValues} missing={effectiveMissing} baseline={effectiveBaseline} active={active} hasSample
          theme={theme} copy={copy} requests={requests} dense={dense} surface={surface} />
        : q.isPending || native.isFetching ? <View style={{ flexDirection: "row", gap: 8 }}>{[0, 1].map(i => <View key={i} style={{ flex: 1 }}><Skeleton theme={theme} height={dense ? 56 : 92} /></View>)}</View>
        : q.isError ? <Notice theme={theme} tone="danger" body={t("diagnosticsError")} />
        : <>
            <Metrics values={{}} baseline={effectiveBaseline} active={active} hasSample={false}
              theme={theme} copy={copy} requests={false} dense={dense} surface={surface} />
            {!active && <Notice testID="usage-diagnostics-no-turn" theme={theme} icon="Info" body={t("noTurn")} />}
          </>}
      {sample && !hasAnyBaseline && (isBackfilling
        ? <Notice testID="usage-diagnostics-backfilling" theme={theme} icon="Hourglass" body={t("backfilling")} />
        : <Notice testID="usage-diagnostics-no-comparison" theme={theme} icon="Info" body={t("noComparison")} />)}
      {native.isError && <Notice theme={theme} tone="warning" body={t("agyReadError")} />}
    </View>}
  </View>;
}
