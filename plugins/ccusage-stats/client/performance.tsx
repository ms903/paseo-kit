import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { agyPerformanceRpc, diagnosticsRpc, metricIds, rosterRpc,
  type AgentPhase, type Measures, type MetricId, type PerformanceTarget, type Point, type TurnPerformance } from "../shared/performance";
import type { SessionSpeedSample } from "../shared/speed";
import { usePeerRpc, type CurrentHost } from "./fleet-data";
import { agentLabel } from "./format";
import { formatDuration, outputRate, type ObservedTurn } from "./live-speed-display";
import { ProviderGlyph } from "./provider-icon";
import { useSpeedMessages } from "./speed-messages";
import { cardGrid, cardSurface, KpiCard, StatusBadge, Tabs, toneColors } from "./tremor/blocks";
import { EmptyState, font, kit, mono, Notice, Skeleton, tabular } from "./ui-kit";

type Copy = ReturnType<typeof useSpeedMessages>;
type Key = Parameters<Copy["t"]>[0];
const labels: Record<MetricId, Key> = {
  first: "firstLatency", stepFirst: "stepLatency", output: "speed", thinking: "thinkingRate",
  toolTime: "toolTime", success: "toolSuccess", cache: "cacheRate",
};
const phaseTones = { generating: "green", working: "blue", tool: "violet", waiting: "amber", idle: "gray", archived: "gray" } as const satisfies Record<AgentPhase, string>;

function reading(id: MetricId, p: Point, copy: Copy) {
  if (id === "first" || id === "stepFirst" || id === "toolTime") return formatDuration(p.value, copy);
  if (id === "success" || id === "cache") return new Intl.NumberFormat(copy.locale, { style: "percent", maximumFractionDigits: 1 }).format(p.value);
  return outputRate(p.value, p.approximate === true || p.basis === "estimated" || p.basis === "clientEstimate", copy);
}

function Metrics({ values, baseline, theme, copy, requests, dense, surface = "raised" }: {
  values: Measures; baseline: Measures; theme: PluginTheme; copy: Copy; requests: boolean; dense: boolean; surface?: "raised" | "inset";
}) {
  const { t } = copy;
  const format = new Intl.NumberFormat(copy.locale, { maximumFractionDigits: 1 });
  return <View style={cardGrid}>
    {metricIds.filter(id => (id !== "stepFirst" || values.stepFirst) && (!requests || id !== "toolTime" && id !== "success")).map(id => {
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
      const footer = past ? [t("sinceBaseline", { value: reading(id, past, copy) }),
        t("samples", { value: String(past.samples) })].join(" · ") : undefined;
      return <KpiCard key={id} theme={theme} label={t(labels[id])} value={current ? reading(id, current, copy) : "—"}
        badge={badge} footer={footer} dense={dense} surface={surface} />;
    })}
  </View>;
}

function Roster({ hostId, currentHost, agentId, theme, copy, dense, surface = "raised" }: {
  hostId: string; currentHost: CurrentHost; agentId: string; theme: PluginTheme; copy: Copy; dense: boolean; surface?: "raised" | "inset";
}) {
  const read = usePeerRpc(currentHost, hostId, rosterRpc);
  const [scope, setScope] = useState<"session" | "active">("session");
  const { t, locale } = copy;
  const query = useQuery({ queryKey: ["usage-roster", hostId, agentId, scope], queryFn: () => read({ agentId, scope }), refetchInterval: 5000, retry: false });
  const k = kit(theme);
  const muted = { color: k.c.muted, fontSize: 12, lineHeight: 17 };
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
  const childrenByParent = new Map<string, typeof rawMembers>();
  const roots: typeof rawMembers = [];
  for (const m of rawMembers) {
    if (m.parent && byId.has(m.parent) && m.parent !== m.id) {
      const list = childrenByParent.get(m.parent) ?? [];
      list.push(m);
      childrenByParent.set(m.parent, list);
    } else {
      roots.push(m);
    }
  }
  const orderedMembers: typeof rawMembers = [];
  const visited = new Set<string>();
  const walk = (m: (typeof rawMembers)[number]) => {
    if (visited.has(m.id)) return;
    visited.add(m.id);
    orderedMembers.push(m);
    for (const child of childrenByParent.get(m.id) ?? []) walk(child);
  };
  for (const r of roots) walk(r);
  for (const m of rawMembers) walk(m);

  return <View style={{ gap: dense ? 4 : 8 }}>
    <Tabs<"session" | "active"> theme={theme} label={t("roster")} solid dense={dense} selected={scope} onSelect={setScope}
      items={[{ key: "session", text: t("sessionTree") }, { key: "active", text: t("hostActive") }]} />
    {orderedMembers.map(m => {
      const depth = depthOf(m.id);
      const isArchived = m.phase === "archived";
      const providerFamily = m.provider && m.provider !== "unknown" ? m.provider.split("/")[0] : undefined;
      const providerText = providerFamily ? agentLabel(providerFamily, locale) : null;
      const metaText = [
        providerText,
        m.model && m.model !== m.provider ? m.model : (!providerText ? m.model || m.provider : null),
        m.mode,
        m.effort,
        m.thinking && t("thinkingAt", { value: reading("thinking", m.thinking, copy) }),
      ].filter(Boolean).join(" · ");
      return <View key={m.id} style={{ flexDirection: "row", gap: 6, marginLeft: depth * 10 }}>
        {depth > 0 ? <View style={{ width: 8, alignItems: "flex-start" }}>
          <View style={{ width: 1, flex: 1, backgroundColor: k.c.line, marginLeft: 3 }} />
        </View> : null}
        <View style={[surface === "inset" ? { borderRadius: 11, borderWidth: 0 } : cardSurface(theme), {
          flex: 1, minWidth: 0, paddingVertical: dense ? 7 : 12, paddingHorizontal: dense ? 10 : 13, gap: dense ? 2 : 6, overflow: "hidden",
          backgroundColor: surface === "inset" ? (isArchived ? k.c.well : k.c.inset) : (isArchived ? k.c.well : k.c.raised),
          borderLeftWidth: 3, borderLeftColor: isArchived ? k.c.line : toneColors(theme, phaseTones[m.phase])[0],
        }]}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              {providerFamily ? (
                <ProviderGlyph
                  provider={providerFamily}
                  hostId={hostId}
                  size={14}
                  color={isArchived ? k.c.faint : k.c.muted}
                  fallback={<Icon name={m.parent ? "GitBranch" : "Bot"} size={12} color={k.c.muted} />}
                />
              ) : (
                <Icon name={m.parent ? "GitBranch" : "Bot"} size={12} color={k.c.muted} />
              )}
              {providerFamily && m.parent ? <Icon name="GitBranch" size={11} color={k.c.faint} /> : null}
              <Text style={[font.micro, { color: k.c.muted }]}>{t(m.parent ? "subagent" : "agent")}</Text>
            </View>
            <StatusBadge theme={theme} tone={phaseTones[m.phase]} icon={isArchived ? "Archive" : undefined} label={t(m.phase)} dot={!isArchived} />
          </View>
          <Text numberOfLines={1} style={[font.label, { fontSize: dense ? 12.5 : 13, lineHeight: dense ? 16 : 18, color: isArchived ? k.c.muted : k.c.fg }]}>{m.title}</Text>
          {metaText ? <Text numberOfLines={1} style={[muted, { fontSize: dense ? 11 : 12, lineHeight: dense ? 14 : 17 }]}>{metaText}</Text> : null}
          {m.request && <View style={{ borderTopWidth: 1, borderColor: k.c.lineSoft, paddingTop: dense ? 4 : 7 }}>
            <Text style={[muted, tabular, { fontSize: 11 }]}>{[t("lastRequestMeta"), m.request.model, m.request.mode,
              m.request.thinking && t("thinkingAt", { value: reading("thinking", m.request.thinking, copy) })].filter(Boolean).join(" · ")}</Text>
          </View>}
        </View>
      </View>;
    })}
    {query.isPending ? <View style={{ gap: 6 }}><Skeleton theme={theme} height={dense ? 48 : 72} /><Skeleton theme={theme} height={dense ? 48 : 72} /></View>
      : query.isError ? <Notice theme={theme} tone="danger" body={t("rosterError")} />
      : !orderedMembers.length ? <EmptyState theme={theme} compact icon="Bot" title={t("noActive")} /> : null}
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
  const baseline = (requests ? native.data?.baseline : latest?.baseline) ?? {};
  const hasComparison = metricIds.some(id => baseline[id] && baseline[id]?.basis === sample?.values[id]?.basis);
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
    {details && <View style={{ gap: dense ? 8 : 12 }}>
      <Text accessibilityRole="header" style={[font.title, { color: k.c.fg }]}>{t("performance")}</Text>
      {native.data && turn && <Tabs<"turn" | "requests"> theme={theme} label={t("measure")} solid dense={dense} selected={requests ? "requests" : "turn"} onSelect={setSource}
        items={[{ key: "turn", text: t("turnTab") }, { key: "requests", text: t("requestsTab") }]} />}
      {sample && <View style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: 10, borderRadius: 10,
        backgroundColor: surface === "inset" ? k.c.inset : k.c.well,
        borderWidth: surface === "inset" ? 0 : 1, borderColor: surface === "inset" ? "transparent" : k.c.lineSoft }}>
        <Icon name={requests ? "List" : "Activity"} size={15} color={k.c.muted} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text numberOfLines={1} style={[mono(), { color: k.c.fg, fontSize: 12, fontWeight: "600" }]}>{sample.model || t(requests ? "requestsTab" : "turnTab")}</Text>
          <Text style={[muted, tabular, { fontSize: 11 }]}>{[!turn && requests && t("requestsTab"), requests && native.data?.mode, new Date(sample.at).toLocaleString(copy.locale),
            requests && native.data && t("requestCount", { value: String(native.data.requests) })].filter(Boolean).join(" · ")}</Text>
        </View>
      </View>}
      {sample ? <Metrics values={sample.values} baseline={baseline} theme={theme} copy={copy} requests={requests} dense={dense} surface={surface} />
        : q.isPending || native.isFetching ? <View style={{ flexDirection: "row", gap: 8 }}>{[0, 1].map(i => <View key={i} style={{ flex: 1 }}><Skeleton theme={theme} height={dense ? 56 : 92} /></View>)}</View>
        : q.isError ? <Notice theme={theme} tone="danger" body={t("diagnosticsError")} />
        : <EmptyState theme={theme} compact icon="Gauge" title={t("noTurn")} />}
      {sample && !hasComparison && <Notice theme={theme} icon={!requests && q.data?.backfilling ? "Hourglass" : "Info"}
        body={t(!requests && q.data?.backfilling ? "backfilling" : "noComparison")} />}
      {native.isError && <Notice theme={theme} tone="warning" body={t("agyReadError")} />}
    </View>}
  </View>;
}
