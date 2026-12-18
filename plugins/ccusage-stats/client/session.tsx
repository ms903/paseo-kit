import type {
  PluginButtonContentProps,
  PluginButtonRegistration,
  PluginClientContext,
  PluginText,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { PARENT_AGENT_LABEL, sessionUsageRpc, type SessionMatch, type SessionTreeDetail } from "../shared/usage";
import type { ReadAgentComposer } from "./composer-focus";
import { cacheHitRate, useSessionUsage } from "./data";
import { agentLabel, formatPercent, formatTokens, formatUsageCost, shortSessionId } from "./format";
import { usageMessages, type UsageMessageKey } from "./messages";
import { ProviderGlyph } from "./provider-icon";
import { Composition, ModelRows, usageColumns } from "./summary";
import { SessionSpeed, speedQueryKey } from "./speed";
import { useSpeedMessages } from "./speed-messages";
import { UsagePillIcon, type SpeedPillLabel } from "./speed-pill";
import { createTurnSpeedRuntime, type TurnSpeedRuntime } from "./turn-speed";
import { useRequestText } from "./request-messages";
import { alpha, Badge, Button, font, IconButton, IconTile, kit, Meter, motion, Notice, PopoverShell, Segmented, Skeleton, tabular, type PressState } from "./ui-kit";

const PILL_ID = "session-usage";
const PILL_REFRESH_MS = 60_000;
const AFTER_TURN_DELAY_MS = 2_000;
const BATCH_SIZE = 200;

export interface OpenRecordsTarget {
  provider?: string;
  session?: string;
  treeAgentId?: string;
}

function SubagentBreakdown({ theme, hostId, tree, locale, t, dense = false }: {
  theme: PluginButtonContentProps["theme"];
  hostId: string;
  tree: SessionTreeDetail;
  locale: string;
  t: ReturnType<typeof useSpeedMessages>["t"];
  dense?: boolean;
}) {
  const [expanded, setExpanded] = useState(() => tree.children.length <= 5);
  const k = kit(theme);
  const summaryText = tree.activeCount > 0 && tree.archivedCount > 0
    ? t("subagentSummaryMixed", { total: tree.subagentCount, active: tree.activeCount, archived: tree.archivedCount })
    : tree.archivedCount > 0
      ? t("subagentSummaryArchived", { total: tree.subagentCount, archived: tree.archivedCount })
      : t("subagentSummaryActive", { total: tree.subagentCount, active: tree.activeCount });

  return (
    <View
      testID="session-subagent-breakdown"
      style={{
        borderRadius: 10,
        backgroundColor: k.c.inset,
        overflow: "hidden",
      }}
    >
      <Pressable
        testID="session-subagents-toggle"
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(open => !open)}
        style={({ hovered, pressed }: PressState) => [{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 11,
          paddingVertical: dense ? 6 : 8,
          backgroundColor: pressed ? k.c.press : hovered ? k.c.hover : "transparent",
        }, motion()]}
      >
        <Icon name="GitBranch" size={13} color={k.c.muted} />
        <Text numberOfLines={1} style={{ fontSize: 12, fontWeight: "600", color: k.c.fg }}>{t("subagentBreakdown")}</Text>
        <Text numberOfLines={1} style={[font.caption, tabular, { color: k.c.muted, flex: 1, minWidth: 0 }]}>{summaryText}</Text>
        <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={14} color={k.c.faint} />
      </Pressable>
      {expanded && (
        <View style={{ borderTopWidth: 1, borderTopColor: alpha(k.c.lineSoft, 0.7) }}>
          {tree.children.map((child, index) => {
            const indent = Math.min(Math.max(child.depth - 1, 0), 4);
            const title = child.title?.trim() || shortSessionId(child.sessionId ?? child.agentId);
            const providerFamily = child.provider?.split("/")[0];
            const providerText = providerFamily ? agentLabel(providerFamily, locale) : null;
            const subtitle = [providerText, child.model].filter(Boolean).join(" · ") || shortSessionId(child.sessionId ?? child.agentId);
            const hasUsage = Boolean(child.usage && child.usage.totalTokens > 0);
            return (
              <View
                key={child.agentId}
                testID={`session-subagent-row-${child.agentId}`}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: dense ? 6 : 8,
                  paddingVertical: dense ? 5 : 7,
                  paddingRight: 11,
                  paddingLeft: 11 + indent * 12,
                  borderTopWidth: index > 0 ? 1 : 0,
                  borderTopColor: alpha(k.c.lineSoft, 0.65),
                }}
              >
                {indent > 0 ? (
                  <View style={{
                    width: 7,
                    height: 10,
                    marginRight: -2,
                    alignSelf: "flex-start",
                    marginTop: 2,
                    borderLeftWidth: 1.5,
                    borderBottomWidth: 1.5,
                    borderBottomLeftRadius: 3,
                    borderColor: k.c.line,
                  }} />
                ) : null}
                <View style={{ flex: 1, minWidth: 0, gap: dense ? 0 : 2 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
                    {providerFamily ? <ProviderGlyph provider={providerFamily} hostId={hostId} size={13} color={k.c.muted} fallback={null} /> : null}
                    <Text numberOfLines={1} style={{ fontSize: dense ? 11.5 : 12, lineHeight: dense ? 15 : 16, fontWeight: "500", color: k.c.fg, flexShrink: 1 }}>
                      {title}
                    </Text>
                    {child.archived ? (
                      <Badge theme={theme} size="xs" tone="neutral" label={t("archived")} />
                    ) : child.status === "running" ? (
                      <Badge theme={theme} size="xs" tone="accent" dot label={t("running")} />
                    ) : (
                      <Badge theme={theme} size="xs" tone="neutral" variant="outline" label={t("idle")} />
                    )}
                  </View>
                  <Text numberOfLines={1} style={[font.caption, { fontSize: dense ? 10.5 : 11, lineHeight: 13, color: k.c.muted }]}>{subtitle}</Text>
                </View>
                {hasUsage && child.usage ? (
                  <View style={{ alignItems: "flex-end", flexShrink: 0, gap: 0 }}>
                    <Text numberOfLines={1} style={[tabular, { fontSize: 12, lineHeight: 15, fontWeight: "600", color: k.c.fg }]}>
                      {formatTokens(child.usage.totalTokens)}
                    </Text>
                    <Text numberOfLines={1} style={[tabular, { fontSize: 11, lineHeight: 14, color: k.c.muted }]}>
                      {formatUsageCost(child.usage)}
                    </Text>
                  </View>
                ) : (
                  <Text style={[tabular, { fontSize: 12, color: k.c.faint, flexShrink: 0 }]}>—</Text>
                )}
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

export function SessionUsageContent({ theme, host, layout, onUpdate, readAgentComposer, turnSpeed, onOpenRecords, requestProvider, ...target }: PluginButtonContentProps & {
  onUpdate(match: SessionMatch): void;
  readAgentComposer?: ReadAgentComposer;
  turnSpeed?: TurnSpeedRuntime;
  onOpenRecords?(target: OpenRecordsTarget): void;
  requestProvider?: string;
}) {
  const agentId = target.context === "agent" ? target.agentId : "";
  const { t, locale } = useSpeedMessages();
  const requestText = useRequestText();
  const queryClient = useQueryClient();
  const { query, refresh } = useSessionUsage(host.id, agentId);
  const [scope, setScope] = useState<"tree" | "self">("tree");
  const { data } = query;
  const match = data?.match;
  const tree = data?.tree && data.tree.subagentCount > 0 ? data.tree : undefined;
  const showTree = Boolean(tree && scope === "tree");
  const session = match?.status === "matched" ? match.session : undefined;
  const recordProvider = session?.agent?.split("/")[0] ?? requestProvider?.split("/")[0];
  const recordSession = match && match.status !== "unknown" ? match.providerSessionId : undefined;
  const selfUsage = session?.usage ?? data?.latestRequest;
  const usage = showTree ? tree!.usage : selfUsage;
  const models = showTree ? tree!.models : (session?.models ?? []);
  const modelCols = models.length ? usageColumns(models.map(m => m.usage), { tokens: 56, cost: 66 }) : undefined;
  const cacheHit = usage ? cacheHitRate(usage) : null;
  const { used, limit } = data?.context ?? {};
  const occupied = used !== undefined && limit !== undefined && limit > 0 ? used / limit : undefined;
  const context = used !== undefined
    ? (limit === undefined ? t("contextUsed", { value: formatTokens(used) }) : formatTokens(used) + " / " + formatTokens(limit))
    : (limit === undefined ? "—" : t("contextLimit", { value: formatTokens(limit) }));
  const checkedAt = data?.usageCheckedAt ?? (data?.context ? data.checkedAt : undefined);
  const lastActivity = Date.parse(session?.lastActivity ?? "");
  const k = kit(theme);
  const muted = { fontSize: 12, color: k.c.muted };
  const eyebrow = [font.micro, { color: k.c.muted }];
  const targetLabel = session ? agentLabel(session.agent, locale) + " · " + shortSessionId(session.id) : undefined;
  const busy = refresh.isPending;
  const dense = layout.platform === "web" && !layout.compact;
  const inlineMetric: ViewStyle | undefined = dense
    ? { flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: 5, rowGap: 0 }
    : undefined;

  useEffect(() => {
    if (!match) return;
    if (match.status !== "unknown" && tree && (match.status === "matched" || tree.usage.totalTokens > 0)) {
      onUpdate({ ...match, treeUsage: tree.usage, subagentCount: tree.subagentCount });
      return;
    }
    onUpdate(match);
  }, [match, tree, onUpdate]);

  const stamp = (at: number) => new Date(at).toLocaleString(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const scopeSwitcher = tree ? (
    <Segmented<"tree" | "self">
      theme={theme}
      size="sm"
      stretch={dense || layout.compact}
      accessibilityLabel={t("sessionScopeLabel")}
      value={scope}
      onChange={setScope}
      options={[
        { value: "tree", icon: "GitBranch", label: t("wholeTreeScope"), count: tree.subagentCount },
        { value: "self", icon: "MessageSquare", label: t("selfSessionScope") },
      ]}
    />
  ) : null;
  const breakdown = usage && <Composition theme={theme} usage={usage} dense={dense} legend={[t("inputLabel"), t("outputLabel"), t("cacheWriteLabel"), t("cacheReadLabel")]} />;
  const hasContext = used !== undefined || limit !== undefined;
  const summary = <>
    {scopeSwitcher}
    {usage && <View style={dense ? { paddingHorizontal: 2 } : { borderRadius: 12, backgroundColor: k.c.inset, padding: 14, gap: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
        <View style={[{ gap: 4 }, inlineMetric]}>
          <Text style={eyebrow}>{t(!showTree && session?.recorded ? "recorded" : "totalUsage")}</Text>
          <Text testID="session-usage-total-tokens" style={[tabular, { color: k.c.fg, fontSize: dense ? 17 : 26, lineHeight: dense ? 21 : 31, letterSpacing: -0.6, fontWeight: "600" }]}>{formatTokens(usage.totalTokens)}</Text>
        </View>
        {dense && !hasContext && cacheHit !== null && (
          <View style={inlineMetric}>
            <Text style={eyebrow}>{t("cacheLabel")}</Text>
            <Text style={[tabular, { color: k.c.fg, fontSize: 13, fontWeight: "600" }]}>{formatPercent(cacheHit)}</Text>
          </View>
        )}
        {usage.cost !== null && <View style={[{ gap: 4, alignItems: "flex-end" }, inlineMetric]}>
          <Text style={eyebrow}>{t("costLabel")}</Text>
          <Text testID="session-usage-total-cost" style={[tabular, { color: k.c.fg, fontSize: dense ? 16 : 20, lineHeight: dense ? 20 : 25, fontWeight: "600" }]}>{formatUsageCost(usage)}</Text>
        </View>}
      </View>
      {!dense && breakdown}
    </View>}
    {((cacheHit !== null && (!dense || hasContext)) || hasContext) && <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 12, rowGap: dense ? 2 : 12, paddingHorizontal: 3 }}>
      {cacheHit !== null && <View style={[{ flexGrow: 1, flexBasis: dense ? undefined : 140, gap: 4 }, inlineMetric]}>
        <Text style={eyebrow}>{t("cacheLabel")}</Text>
        <Text style={[tabular, { color: k.c.fg, fontSize: dense ? 13 : 14, fontWeight: "600" }]}>{formatPercent(cacheHit)}</Text>
        {!dense ? <Meter theme={theme} value={cacheHit} tone={cacheHit < 0.5 ? "warning" : "success"} height={3} /> : null}
      </View>}
      {hasContext && <View style={[{ flexGrow: 1, flexBasis: dense ? undefined : 140, gap: 4 }, inlineMetric]}>
        <Text style={eyebrow}>{t("context")}</Text>
        <Text style={[tabular, { color: k.c.fg, fontSize: dense ? 13 : 14, fontWeight: "600" }]}>{context}{occupied === undefined ? "" : " · " + formatPercent(occupied)}</Text>
        {!dense && occupied !== undefined ? <Meter theme={theme} value={occupied} tone={occupied > 0.9 ? "danger" : occupied > 0.7 ? "warning" : "accent"} height={3} /> : null}
      </View>}
    </View>}
  </>;
  const additional = <>
    {models.length ? (
      dense && showTree ? (
        <View style={{ paddingHorizontal: 3, gap: 1 }}>
          {models.map((item) => (
            <View key={item.model} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 11.5, lineHeight: 15, color: k.c.muted }}>
                {item.model}
              </Text>
              <Text style={[tabular, { width: modelCols?.tokens, textAlign: "right", fontSize: 11.5, lineHeight: 15, fontWeight: "500", color: k.c.fg }]}>
                {formatTokens(item.usage.totalTokens)}
              </Text>
              <Text style={[tabular, { width: modelCols?.cost, textAlign: "right", fontSize: 11.5, lineHeight: 15, color: k.c.muted }]}>
                {formatUsageCost(item.usage)}
              </Text>
            </View>
          ))}
        </View>
      ) : (
        <ModelRows theme={theme} models={models} columns={modelCols} style={{ paddingHorizontal: 3 }} />
      )
    ) : null}
    {showTree && tree ? <SubagentBreakdown key={agentId + ":" + String(tree.children.length <= 5)} theme={theme} hostId={host.id} tree={tree} locale={locale} t={t} dense={dense} /> : null}
    {!usage && !refresh.isError && !query.isError && (query.isPending
      ? <View accessibilityLabel={t("loadingUsage")} style={{ gap: 6 }}><Skeleton theme={theme} width="40%" height={10} /><Skeleton theme={theme} height={26} /></View>
      : <Notice theme={theme} icon="Inbox" body={t(match?.status === "unknown" ? "noSession" : "emptyUsage")} />)}
    {(refresh.isError || (query.isError && !data)) && <Notice theme={theme} tone="warning" body={t("refreshFailed")} />}
    {!showTree && (targetLabel || checkedAt !== undefined) && <View style={{ gap: 3 }}>
      {targetLabel && <Text style={[muted, tabular, { fontSize: 11 }]}>{targetLabel}{Number.isFinite(lastActivity) ? " · " + t("activeAgo", { value: stamp(lastActivity) }) : ""}</Text>}
      {checkedAt !== undefined && <Text style={[muted, tabular, { fontSize: 11, color: k.c.faint }]}>{t("checked", { value: stamp(checkedAt) })}</Text>}
    </View>}
  </>;
  const canOpenTreeRecords = Boolean(showTree && agentId);
  const canOpenSelfRecords = Boolean(recordProvider && recordSession && ["antigravity", "codex", "grok"].includes(recordProvider));
  const popoverHeader = (
    <View testID="session-usage-header" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
      {!dense ? <IconTile theme={theme} icon="Gauge" tone="accent" size={30} /> : null}
      <Text accessibilityRole="header" style={[font.title, { flex: 1, flexShrink: 1, fontSize: dense ? 15 : 17, color: k.c.fg }]}>
        {t(!showTree && !session && usage ? "latestRequest" : "sessionUsage")}
      </Text>
      <IconButton theme={theme} icon="RefreshCw" label={t("sessionRefresh")} busy={busy} disabled={!agentId} size={dense ? 28 : 36}
        onPress={() => {
          void queryClient.invalidateQueries({ queryKey: speedQueryKey(host.id, { agentId }) });
          void queryClient.invalidateQueries({ queryKey: ["usage-diagnostics", host.id, "agent", agentId] });
          void queryClient.invalidateQueries({ queryKey: ["usage-agy-request-metrics", host.id, "agent", agentId] });
          void queryClient.invalidateQueries({ queryKey: ["usage-roster", host.id, agentId] });
          refresh.mutate();
        }} />
    </View>
  );
  const popoverFooter = onOpenRecords && (canOpenTreeRecords || canOpenSelfRecords) ? (
    <View style={{ alignSelf: "flex-start" }}>
      {dense ? (
        <Pressable
          testID="session-open-records"
          accessibilityRole="button"
          accessibilityLabel={canOpenTreeRecords ? t("treeRequests") : requestText.t("requests")}
          onPress={() => onOpenRecords(canOpenTreeRecords ? { treeAgentId: agentId } : { provider: recordProvider, session: recordSession })}
          style={({ hovered, pressed }: PressState) => [{
            minHeight: 24,
            paddingHorizontal: 6,
            marginLeft: -4,
            borderRadius: 6,
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            backgroundColor: pressed ? k.c.press : hovered ? k.c.hover : "transparent",
          }, motion()]}
        >
          <Icon name={canOpenTreeRecords ? "GitBranch" : "List"} size={12} color={k.c.accent} />
          <Text numberOfLines={1} style={{ fontSize: 11.5, lineHeight: 15, fontWeight: "600", color: k.c.accent }}>
            {canOpenTreeRecords ? t("treeRequests") : requestText.t("requests")}
          </Text>
          <Icon name="ArrowUpRight" size={12} color={k.c.accent} />
        </Pressable>
      ) : (
        <Button
          theme={theme}
          testID="session-open-records"
          size="sm"
          variant="ghost"
          icon={canOpenTreeRecords ? "GitBranch" : "List"}
          trailingIcon="ArrowUpRight"
          label={canOpenTreeRecords ? t("treeRequests") : requestText.t("requests")}
          onPress={() => onOpenRecords(canOpenTreeRecords ? { treeAgentId: agentId } : { provider: recordProvider, session: recordSession })}
        />
      )}
    </View>
  ) : undefined;
  return (
    <PopoverShell
      testID="session-usage-popover"
      theme={theme}
      compact={layout.compact}
      width={392}
      minWidth={288}
      maxWidth={412}
      padding={dense ? 14 : 16}
      gap={dense ? 8 : 12}
      header={popoverHeader}
      footer={popoverFooter}
    >
      {agentId ? <SessionSpeed key={host.id + ":" + agentId} theme={theme} hostId={host.id} currentHost={host} surface="inset"
        target={{ agentId }} readAgentComposer={readAgentComposer} runtime={turnSpeed} dense={dense} usageSummary={summary} tokenBreakdown={dense ? breakdown : undefined}>
        {additional}
      </SessionSpeed> : <>{summary}{dense && breakdown}{additional}</>}
    </PopoverShell>
  );
}

const fallbackPillText: Record<string, string> = {
  usagePill: "Usage",
  sessionTokenUsage: "Session token usage",
  sessionPillTokens: "Session usage · {{tokens}} tokens",
  sessionPillRecorded: "Session usage · {{tokens}} recorded tokens",
  sessionPillTokensCost: "Session usage · {{tokens}} tokens · {{cost}}",
  sessionPillRecordedCost: "Session usage · {{tokens}} recorded tokens · {{cost}}",
  sessionTreePillTokensOne: "Session tree · {{tokens}} tokens · +1 subagent",
  sessionTreePillTokensMany: "Session tree · {{tokens}} tokens · +{{count}} subagents",
  sessionTreePillTokensCostOne: "Session tree · {{tokens}} tokens · {{cost}} · +1 subagent",
  sessionTreePillTokensCostMany: "Session tree · {{tokens}} tokens · {{cost}} · +{{count}} subagents",
};

function resolvePillString(
  i18n: PluginClientContext["i18n"] | undefined,
  key: UsageMessageKey,
  options?: Record<string, string>,
): string {
  if (usageMessages && i18n?.t) {
    return (i18n.t as (m: typeof usageMessages, k: UsageMessageKey, o?: Record<string, string>) => string)(
      usageMessages,
      key,
      options,
    );
  }
  const template = fallbackPillText[key] ?? key;
  return options ? template.replace(/\{\{(\w+)\}\}/g, (_, k: string) => options[k] ?? "") : template;
}

export function pillLabel(match: SessionMatch | undefined, i18n?: PluginClientContext["i18n"]) {
  if ((match?.status === "matched" || match?.status === "pending") && (match.subagentCount ?? 0) > 0 && (match.treeUsage?.totalTokens ?? 0) > 0) {
    const treeUsage = match.treeUsage!;
    const subagentCount = match.subagentCount!;
    const tokens = formatTokens(treeUsage.totalTokens);
    const cost = treeUsage.cost === null ? null : formatUsageCost(treeUsage);
    const count = String(subagentCount);
    const title = cost
      ? resolvePillString(i18n, subagentCount === 1 ? "sessionTreePillTokensCostOne" : "sessionTreePillTokensCostMany", { tokens, cost, count })
      : resolvePillString(i18n, subagentCount === 1 ? "sessionTreePillTokensOne" : "sessionTreePillTokensMany", { tokens, count });
    return {
      visible: true,
      label: tokens,
      title,
    };
  }
  if (match?.status !== "matched" || match.session.usage.totalTokens <= 0) {
    // Turn timing may be available before a provider records its first usage or price.
    return {
      visible: true,
      label: resolvePillString(i18n, "usagePill"),
      title: resolvePillString(i18n, "sessionTokenUsage"),
    };
  }
  const { usage, recorded } = match.session;
  const tokens = formatTokens(usage.totalTokens);
  const cost = usage.cost === null ? null : formatUsageCost(usage);
  const title = recorded
    ? (cost ? resolvePillString(i18n, "sessionPillRecordedCost", { tokens, cost }) : resolvePillString(i18n, "sessionPillRecorded", { tokens }))
    : (cost ? resolvePillString(i18n, "sessionPillTokensCost", { tokens, cost }) : resolvePillString(i18n, "sessionPillTokens", { tokens }));
  return {
    visible: true,
    label: tokens,
    title,
  };
}

interface AgentLike {
  id: string;
  workspaceId?: string | null;
  provider?: string;
  status?: string;
  archivedAt?: string | null;
  labels?: Readonly<Record<string, string>>;
}

interface SessionPill {
  registration: PluginButtonRegistration<PluginText>;
  match?: SessionMatch;
  speed: Map<object, SpeedPillLabel>;
  shown: ReturnType<typeof pillLabel>;
}

export function contributeSessionPills(client: PluginClientContext): () => void {
  const turnSpeed = createTurnSpeedRuntime(client);
  const readAgentComposer: ReadAgentComposer = (agentId) => client.composers?.({ agentId })[0];
  const pills = new Map<string, SessionPill>();
  const agents = new Map<string, AgentLike>();
  const lifetime = new AbortController();
  let generation = 0;
  let running = false;
  let queued = false;
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;

  const paintPill = (pill: SessionPill) => {
    const base = pillLabel(pill.match, client.i18n);
    const live = pill.speed.values().next().value;
    const next = live ? { ...base, label: live.label, title: `${base.title} · ${live.detail}` } : base;
    if (next.label === pill.shown.label && next.title === pill.shown.title) return;
    pill.shown = next;
    pill.registration.update(next);
  };

  const unsubscribeLocale = (client.i18n as { subscribe?: (listener: () => void) => () => void } | undefined)?.subscribe?.(() => {
    for (const pill of pills.values()) paintPill(pill);
  });

  const updatePill = (match: SessionMatch) => {
    const pill = pills.get(match.agentId);
    if (pill) { pill.match = match; paintPill(pill); }
  };

  const refresh = async () => {
    const agentIds = [...pills.keys()];
    if (agentIds.length === 0 || lifetime.signal.aborted) return;
    if (running) { queued = true; return; }
    running = true;
    const epoch = generation;
    try {
      for (let start = 0; start < agentIds.length; start += BATCH_SIZE) {
        const { sessions } = await client.rpc(sessionUsageRpc, { agentIds: agentIds.slice(start, start + BATCH_SIZE) });
        if (lifetime.signal.aborted || epoch !== generation) return;
        for (const match of sessions) updatePill(match);
      }
    } catch (error) {
      if (!lifetime.signal.aborted)
        console.warn("[ccusage-stats] Session usage refresh failed", error);
    } finally {
      running = false;
      if (queued) { queued = false; void refresh(); }
    }
  };

  const scheduleRefresh = (delay: number) => {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      void refresh();
    }, delay);
  };

  const register = (agent: AgentLike) => {
    if (lifetime.signal.aborted) return false;
    if (agent.archivedAt) {
      unregister(agent.id);
      return false;
    }
    turnSpeed.upsert(agent);
    const previous = agents.get(agent.id);
    if (previous?.workspaceId !== agent.workspaceId) {
      pills.get(agent.id)?.registration.remove();
      pills.delete(agent.id);
    }
    agents.set(agent.id, agent);
    if (!agent.workspaceId) return false;
    const child = !!agent.labels?.[PARENT_AGENT_LABEL];
    if (pills.has(agent.id)) {
      // The provider may have established the session ID during the turn.
      if (child !== !!previous?.labels?.[PARENT_AGENT_LABEL]) {
        scheduleRefresh(1_000);
      } else if (previous?.status === "running" && agent.status !== "running") {
        scheduleRefresh(AFTER_TURN_DELAY_MS);
      }
      return false;
    }
    const shown = pillLabel(undefined, client.i18n);
    const pill: SessionPill = {
      shown,
      speed: new Map(),
      registration: client.addComposerPill({
        id: PILL_ID,
        workspaceId: agent.workspaceId,
        agentId: agent.id,
        button: {
          icon: ({ size, color }) => <UsagePillIcon size={size} color={color} agentId={agent.id}
            readAgentComposer={readAgentComposer} turnSpeed={turnSpeed} publish={publish} />,
          ...shown,
          behavior: { kind: "popover", Content: (props) => <SessionUsageContent {...props} onUpdate={updatePill}
            readAgentComposer={readAgentComposer} turnSpeed={turnSpeed} requestProvider={agent.provider} onOpenRecords={(target) => {
              props.close();
              client.openScreen({
                screenId: "usage",
                params: {
                  view: "requests",
                  host: props.host.id,
                  ...(target.treeAgentId ? { treeAgentId: target.treeAgentId } : {}),
                  ...(target.provider ? { provider: target.provider } : {}),
                  ...(target.session ? { session: target.session } : {}),
                },
              });
            }} /> },
        },
      }),
    };
    function publish(mount: object, value?: SpeedPillLabel) {
      if (pills.get(agent.id) !== pill) return;
      if (value) pill.speed.set(mount, value);
      else pill.speed.delete(mount);
      paintPill(pill);
    }
    pills.set(agent.id, pill);
    return true;
  };

  const unregister = (agentId: string) => {
    turnSpeed.remove(agentId);
    pills.get(agentId)?.registration.remove();
    pills.delete(agentId);
    agents.delete(agentId);
  };

  const removeAll = () => {
    turnSpeed.clearAgents();
    for (const pill of pills.values()) pill.registration.remove();
    pills.clear();
    agents.clear();
  };

  let unsubscribeAgents: (() => void) | undefined;
  let agentSubscription: { release?: () => Promise<unknown> | void } | undefined;

  async function observeAgents() {
    const sort = [{ key: "created_at" as const, direction: "desc" as const }];
    let options = { includeBackground: true, signal: lifetime.signal, sort };
    const { subscription } = await client.paseo.agents.list({ ...options, subscribe: {} }).catch((error) => {
      if (lifetime.signal.aborted) throw error;
      // The inclusive selector was introduced after the plugin's minimum Paseo version.
      options = { ...options, includeBackground: false };
      return client.paseo.agents.list({ subscribe: {}, signal: options.signal, sort });
    });
    if (lifetime.signal.aborted) {
      void Promise.resolve(subscription.release?.()).catch(() => {});
      return;
    }
    agentSubscription = subscription;
    let paging: Set<string> | undefined;
    unsubscribeAgents = subscription.subscribe({
      snapshot: ({ entries, pageInfo }) => {
        const epoch = ++generation;
        removeAll();
        for (const { agent } of entries) register(agent);
        const cursor = pageInfo?.nextCursor;
        paging = cursor ? new Set() : undefined;
        if (cursor && paging) void loadMore(cursor, epoch, paging);
        else void refresh();
      },
      update: (message) => {
        if (message.type !== "agent_update") return;
        const update = message.payload;
        paging?.add(update.kind === "upsert" ? update.agent.id : update.agentId);
        if (update.kind === "upsert") {
          const previous = agents.get(update.agent.id);
          const isSubagent = Boolean(update.agent.labels?.[PARENT_AGENT_LABEL] || previous?.labels?.[PARENT_AGENT_LABEL]);
          if (update.agent.archivedAt) {
            unregister(update.agent.id);
            if (isSubagent) scheduleRefresh(AFTER_TURN_DELAY_MS);
          } else {
            const turnFinished = previous?.status === "running" && update.agent.status !== "running";
            if (register(update.agent)) scheduleRefresh(1_000);
            else if (isSubagent && (turnFinished || !previous)) scheduleRefresh(AFTER_TURN_DELAY_MS);
          }
          return;
        }
        const removed = agents.get(update.agentId);
        unregister(update.agentId);
        if (removed?.labels?.[PARENT_AGENT_LABEL]) scheduleRefresh(AFTER_TURN_DELAY_MS);
      },
    });

    async function loadMore(cursor: string | null | undefined, epoch: number, changes: Set<string>) {
      const visited = new Set<string>();
      try {
        while (cursor && !visited.has(cursor) && !lifetime.signal.aborted && epoch === generation) {
          visited.add(cursor);
          const page = await client.paseo.agents.list({ ...options, page: { cursor, limit: BATCH_SIZE } });
          if (lifetime.signal.aborted || epoch !== generation) return;
          for (const { agent } of page.entries) if (!changes.has(agent.id)) register(agent);
          cursor = page.pageInfo.nextCursor;
        }
      } catch (error) {
        if (!lifetime.signal.aborted) console.warn("[ccusage-stats] Additional agent page failed", error);
      } finally {
        if (epoch === generation) {
          paging = undefined;
          void refresh();
        }
      }
    }
  }

  void observeAgents().catch((error) => {
    if (!lifetime.signal.aborted) console.error("[ccusage-stats] Agent observation failed", error);
  });

  const interval = setInterval(() => void refresh(), PILL_REFRESH_MS);

  return () => {
    lifetime.abort();
    if (typeof unsubscribeLocale === "function") unsubscribeLocale();
    if (typeof unsubscribeAgents === "function") unsubscribeAgents();
    unsubscribeAgents = undefined;
    void Promise.resolve(agentSubscription?.release?.()).catch(() => {});
    agentSubscription = undefined;
    clearInterval(interval);
    if (refreshTimer) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
    removeAll();
    turnSpeed.dispose();
  };
}
