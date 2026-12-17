import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useAgent,
  useRpc,
  useTranslation,
  type PluginButtonContentProps,
  type PluginClientContext,
  type PluginComposerPillItemProps,
  type PluginComposerPillPopoverProps,
  type PluginHostProps,
  type PluginTabPlacement,
  type PluginTimelineItemProps,
} from "@getpaseo/plugin/client";
import { ComposerPill, Icon, Markdown } from "@getpaseo/plugin/client/ui";
import { compactTool, tasks, toolCard, toolKind, type Step, type SubagentToolMeta, type ToolCardData } from "../shared/tools";
import type { SubagentStatus, SubagentSummary } from "../shared/subagents";
import { messages } from "./messages";
import {
  formatRpcError,
  notifySubagentsSignal,
  openSubagentInspector,
  shortModelName,
  SubagentInspectorModal,
  subagentsQueryKey,
  subagentTone,
  useManagedAgyAgent,
  useSubagentsList,
} from "./subagents";
import {
  Badge,
  Button,
  Dot,
  EmptyState,
  font,
  kit,
  Meter,
  mono,
  motion,
  Notice,
  PopoverShell,
  radius,
  Skeleton,
  space,
  tabular,
  type PressState,
} from "./ui-kit";
import { routingNote, routingNoteKind } from "../shared/routing";

type Theme = PluginHostProps["theme"];

function StepList({ entries, theme }: { entries: Step[]; theme: Theme }) {
  const k = kit(theme);
  const done = entries.filter((entry) => entry.status === "done").length;
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Meter theme={theme} value={entries.length ? done / entries.length : 0} tone="success" height={4} style={{ flex: 1 }} />
        <Text style={[font.caption, tabular, { color: k.c.muted }]}>{done}/{entries.length}</Text>
      </View>
      {entries.map((entry, index) => {
        const active = entry.status === "in_progress";
        const finished = entry.status === "done" || entry.status === "skipped";
        return (
          <View key={index} style={{ flexDirection: "row", alignItems: "flex-start", gap: 9, paddingVertical: 2 }}>
            <View style={{ paddingTop: 1 }}>
              <Icon
                name={
                  entry.status === "done"
                    ? "CircleCheck"
                    : entry.status === "skipped"
                      ? "CircleMinus"
                      : entry.status === "failed"
                        ? "CircleX"
                        : active
                          ? "CircleDot"
                          : "Circle"
                }
                size={15}
                color={
                  entry.status === "done"
                    ? theme.colors.statusSuccess
                    : entry.status === "failed"
                      ? theme.colors.statusDanger
                      : active
                        ? k.c.accent
                        : k.c.faint
                }
              />
            </View>
            <Text
              style={[
                font.body,
                {
                  flex: 1,
                  color: finished ? k.c.muted : k.c.fg,
                  fontWeight: active ? "600" : "400",
                  textDecorationLine: entry.status === "done" ? "line-through" : "none",
                },
              ]}
            >
              {entry.title}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

function fallbackSubagentStatus(toolStatus: ToolCardData["status"]): SubagentStatus {
  if (toolStatus === "running") return "running";
  if (toolStatus === "failed") return "failed";
  if (toolStatus === "canceled") return "stopped";
  return "running";
}

function statusKey(status: SubagentStatus) {
  if (status === "running") return "subagentStatusRunning" as const;
  if (status === "completed") return "subagentStatusCompleted" as const;
  if (status === "failed") return "subagentStatusFailed" as const;
  return "subagentStatusStopped" as const;
}

function SubagentSpawnCard({
  theme,
  host,
  layout,
  agentId,
  client,
  data,
  meta,
  managed = true,
}: PluginHostProps & {
  agentId: string;
  client: Pick<PluginClientContext, "workspaceLayout">;
  data: ToolCardData;
  meta: SubagentToolMeta;
  managed?: boolean;
}) {
  const { t } = useTranslation(messages);
  const k = kit(theme);
  const [expanded, setExpanded] = useState(false);
  const [localModalChild, setLocalModalChild] = useState<string | null | undefined>(undefined);
  const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);

  const listQuery = useSubagentsList(host.id, agentId, false, managed);
  const allItems = listQuery.data?.items ?? [];
  const byId = new Map<string, SubagentSummary>(allItems.map((entry) => [entry.conversationId, entry]));

  let matched = meta.childConversationIds.flatMap((id) => {
    const item = byId.get(id);
    return item ? [item] : [];
  });
  if (matched.length === 0 && meta.role) {
    const byRole = allItems.filter((entry) => entry.role === meta.role);
    if (byRole.length === 1) matched = byRole;
  }

  const primary = matched[0] ?? null;
  const primaryId = primary?.conversationId ?? meta.childConversationIds[0] ?? null;
  const multi = matched.length > 1;
  const runningCount = matched.filter((entry) => entry.status === "running").length;
  const completedCount = matched.filter((entry) => entry.status === "completed").length;
  const failedCount = matched.filter((entry) => entry.status === "failed").length;

  const effectiveStatus: SubagentStatus = multi
    ? runningCount > 0
      ? "running"
      : failedCount > 0
        ? "failed"
        : completedCount === matched.length
          ? "completed"
          : "stopped"
    : primary?.status ?? (data.status === "completed" && !primaryId ? "completed" : fallbackSubagentStatus(data.status));

  const tone = subagentTone(effectiveStatus);
  const roleTitle = primary && !multi
    ? primary.role
    : meta.role ?? primary?.role ?? meta.typeName ?? t(data.name === "swarm" ? "swarm" : "invoke_subagent");

  const modelLabel = shortModelName(primary?.model ?? meta.model);
  const typeLabel = meta.kind === "swarm" ? "swarm" : (primary?.typeName ?? meta.typeName);
  const metaSubtitle = [modelLabel, typeLabel].filter(Boolean).join(" · ");

  const badgeLabel = multi
    ? runningCount > 0
      ? `${t("subagentStatusRunning")} · ${runningCount}/${matched.length}`
      : `${t(statusKey(effectiveStatus))} · ${matched.length}`
    : primary && primary.stepCount > 0
      ? `${t(statusKey(effectiveStatus))} · ${t("subagentSteps", { count: primary.stepCount })}`
      : t(statusKey(effectiveStatus));

  const canInspect = managed && (!!primaryId || allItems.length > 0);

  function openTrace(targetId: string | null, placement?: PluginTabPlacement) {
    if (!managed) return;
    const opened = openSubagentInspector({
      client,
      agentId,
      workspaceId,
      childConversationId: targetId,
      placement,
    });
    if (!opened) {
      setLocalModalChild(targetId);
    }
  }

  const briefPreview = meta.prompt ?? primary?.promptPreview ?? null;

  return (
    <View style={{ gap: 6, minWidth: 0 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          minHeight: 34,
          minWidth: 0,
          paddingHorizontal: 8,
          paddingVertical: 4,
          borderRadius: radius.md,
          borderWidth: 1,
          borderColor: effectiveStatus === "running" ? k.tone("accent").line : k.c.lineSoft,
          backgroundColor: effectiveStatus === "running" ? k.tone("accent").soft : k.c.raised,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((prev) => !prev)}
          style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 7, minHeight: 26 }}
        >
          <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={13} color={k.c.muted} />
          <Icon
            name={meta.kind === "swarm" ? "Network" : "Bot"}
            size={14}
            color={tone === "neutral" ? k.c.muted : k.tone(tone).fg}
          />
          <Text numberOfLines={1} style={[font.label, { color: k.c.fg, minWidth: 0, flexShrink: 1 }]}>
            {roleTitle}
            {multi ? ` ×${matched.length}` : ""}
          </Text>
          {metaSubtitle ? (
            <Text numberOfLines={1} style={[font.caption, { color: k.c.muted, minWidth: 0, flexShrink: 2 }]}>
              {metaSubtitle}
            </Text>
          ) : null}
          <Badge theme={theme} size="xs" dot tone={tone} label={badgeLabel} />
        </Pressable>

        {canInspect ? (
          <Button
            theme={theme}
            size="sm"
            variant="ghost"
            icon="Columns2"
            label={t("subagentViewTrace")}
            accessibilityLabel={`${t("subagentViewTrace")} · ${t("subagentOpenBeside")}`}
            onPress={() => openTrace(primaryId, { type: "beside" })}
          />
        ) : null}
      </View>

      {expanded ? (
        <View
          style={{
            padding: space.md,
            borderRadius: radius.md,
            borderWidth: 1,
            borderColor: k.c.lineSoft,
            backgroundColor: k.c.raised,
            gap: space.sm,
          }}
        >
          {briefPreview ? (
            <View
              style={{
                padding: space.sm + 2,
                borderRadius: radius.sm,
                backgroundColor: k.c.well,
                borderWidth: 1,
                borderColor: k.c.lineSoft,
                gap: 4,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <Icon name="FileText" size={12} color={k.c.muted} />
                <Text style={[font.caption, { fontWeight: "600", color: k.c.muted }]}>{t("subagentPrompt")}</Text>
              </View>
              <Text selectable numberOfLines={4} style={[font.small, { color: k.c.fg }]}>
                {briefPreview}
              </Text>
            </View>
          ) : null}

          {multi ? (
            <View style={{ gap: 6 }}>
              {matched.map((worker) => {
                const workerTone = subagentTone(worker.status);
                return (
                  <Pressable
                    key={worker.conversationId}
                    accessibilityRole="button"
                    disabled={!managed}
                    onPress={() => openTrace(worker.conversationId, { type: "beside" })}
                    style={({ hovered, pressed }: PressState) => [
                      {
                        paddingHorizontal: 9,
                        paddingVertical: 7,
                        borderRadius: radius.sm,
                        borderWidth: 1,
                        borderColor: k.c.lineSoft,
                        backgroundColor: pressed ? k.c.press : hovered ? k.c.hover : k.c.well,
                        gap: 3,
                      },
                      motion(),
                    ]}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
                      <Dot theme={theme} tone={workerTone} size={6} ring={worker.status === "running"} />
                      <Text numberOfLines={1} style={[font.small, { flex: 1, minWidth: 0, flexShrink: 1, fontWeight: "600", color: k.c.fg }]}>
                        {worker.role}
                      </Text>
                      <Badge
                        theme={theme}
                        size="xs"
                        tone={workerTone}
                        label={`${t(statusKey(worker.status))} · ${t("subagentSteps", { count: worker.stepCount })}`}
                      />
                    </View>
                    {worker.latestActivity ? (
                      <Text numberOfLines={2} style={[font.caption, { color: k.c.muted, flexShrink: 1 }]}>
                        {worker.latestActivity}
                      </Text>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          ) : primary ? (
            primary.status === "completed" && primary.latestActivity ? (
              <View
                style={{
                  padding: space.sm + 2,
                  borderRadius: radius.sm,
                  backgroundColor: k.c.bg,
                  borderWidth: 1,
                  borderColor: k.c.lineSoft,
                  minWidth: 0,
                }}
              >
                <Markdown>{primary.latestActivity}</Markdown>
              </View>
            ) : primary.latestActivity ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
                <Icon name="Activity" size={13} color={k.c.accent} />
                <Text selectable numberOfLines={2} style={[font.small, mono(), { flex: 1, minWidth: 0, flexShrink: 1, color: k.c.muted }]}>
                  {primary.latestActivity}
                </Text>
              </View>
            ) : null
          ) : data.detail ? (
            <Text selectable numberOfLines={6} style={[font.caption, mono(), { color: k.c.muted, flexShrink: 1 }]}>
              {data.detail}
            </Text>
          ) : null}

          {canInspect ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: space.xs }}>
              <Button
                theme={theme}
                size="sm"
                variant="primary"
                icon="Columns2"
                label={t("subagentOpenBeside")}
                onPress={() => openTrace(primaryId, { type: "beside" })}
              />
              <Button
                theme={theme}
                size="sm"
                variant="secondary"
                icon="AppWindow"
                label={t("subagentOpenTab")}
                onPress={() => openTrace(primaryId, { type: "focused" })}
              />
              <Button
                theme={theme}
                size="sm"
                variant="secondary"
                icon="PanelRightOpen"
                label={t("subagentOpenDrawer")}
                onPress={() => openTrace(primaryId, { type: "explorer" })}
              />
            </View>
          ) : null}
        </View>
      ) : null}

      {managed && localModalChild !== undefined ? (
        <SubagentInspectorModal
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setLocalModalChild(undefined);
          }}
          theme={theme}
          host={host}
          layout={layout}
          agentId={agentId}
          workspaceId={workspaceId}
          onOpenPanel={
            workspaceId
              ? (childId) =>
                  openSubagentInspector({
                    client,
                    agentId,
                    workspaceId,
                    childConversationId: childId,
                    placement: { type: "beside" },
                  })
              : undefined
          }
          initialChildId={localModalChild}
        />
      ) : null}
    </View>
  );
}

function SubagentControlCard({
  theme,
  host,
  layout,
  agentId,
  client,
  data,
  meta,
  managed = true,
}: PluginHostProps & {
  agentId: string;
  client: Pick<PluginClientContext, "workspaceLayout">;
  data: ToolCardData;
  meta: SubagentToolMeta;
  managed?: boolean;
}) {
  const { t } = useTranslation(messages);
  const k = kit(theme);
  const [expanded, setExpanded] = useState(false);
  const [localModalChild, setLocalModalChild] = useState<string | null | undefined>(undefined);
  const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);

  const action = meta.action ?? "";
  let title = t(data.name === "swarm" ? "swarm" : "manage_subagents");
  if (data.name === "manage_subagents") {
    if (action === "kill_all") title = t("subagentManageKillAll");
    else if (action === "kill") title = t("subagentManageKill");
    else if (action === "list") title = t("subagentManageList");
  } else if (data.name === "swarm") {
    title = [t("swarm"), action, meta.role].filter(Boolean).join(" · ");
  }

  const targetChildId = meta.childConversationIds[0] ?? null;
  const canInspect = managed && !!targetChildId;

  function openTrace(targetId: string | null, placement?: PluginTabPlacement) {
    if (!managed) return;
    const opened = openSubagentInspector({
      client,
      agentId,
      workspaceId,
      childConversationId: targetId,
      placement,
    });
    if (!opened) {
      setLocalModalChild(targetId);
    }
  }

  return (
    <View style={{ gap: 6, minWidth: 0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 31, minWidth: 0 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((prev) => !prev)}
          style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 7 }}
        >
          <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={13} color={k.c.muted} />
          <Icon name={data.name === "swarm" ? "Network" : "Bot"} size={13} color={k.c.muted} />
          <Text numberOfLines={1} style={[font.small, { color: k.c.muted, minWidth: 0, flexShrink: 1 }]}>
            {title}
          </Text>
          {meta.tasks.length > 0 ? <Badge theme={theme} size="xs" label={String(meta.tasks.length)} /> : null}
        </Pressable>
        {canInspect ? (
          <Button
            theme={theme}
            size="sm"
            variant="ghost"
            icon="Columns2"
            label={t("subagentViewTrace")}
            accessibilityLabel={`${t("subagentViewTrace")} · ${t("subagentOpenBeside")}`}
            onPress={() => openTrace(targetChildId, { type: "beside" })}
          />
        ) : null}
      </View>
      {expanded ? (
        <Text selectable style={[font.caption, mono(), { color: k.c.muted, flexShrink: 1 }]}>
          {data.detail || data.status}
        </Text>
      ) : null}
      {managed && localModalChild !== undefined ? (
        <SubagentInspectorModal
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setLocalModalChild(undefined);
          }}
          theme={theme}
          host={host}
          layout={layout}
          agentId={agentId}
          workspaceId={workspaceId}
          onOpenPanel={
            workspaceId
              ? (childId) =>
                  openSubagentInspector({
                    client,
                    agentId,
                    workspaceId,
                    childConversationId: childId,
                    placement: { type: "beside" },
                  })
              : undefined
          }
          initialChildId={localModalChild}
        />
      ) : null}
    </View>
  );
}

const latestTaskCardTs = new Map<string, number>();

function recordLatestTaskCard(sessionKey: string, ts: number) {
  latestTaskCardTs.delete(sessionKey);
  latestTaskCardTs.set(sessionKey, ts);
  if (latestTaskCardTs.size > 200) {
    const oldest = latestTaskCardTs.keys().next().value;
    if (oldest !== undefined) latestTaskCardTs.delete(oldest);
  }
}

export function tasksQueryKey(hostId: string, agentId: string) {
  return ["kit-agy-tasks", hostId, agentId] as const;
}

export function taskListRefetchInterval({
  agentStatus,
  hasData,
  hasError = false,
}: {
  agentStatus: string | null | undefined;
  hasData: boolean;
  hasError?: boolean;
}): number | false {
  if (agentStatus === "running") {
    return hasError && !hasData ? 15_000 : 4_000;
  }
  if (hasData) return false;
  return hasError ? 15_000 : false;
}

interface TaskSignalState {
  signalGen: number;
  completedGen: number;
  scheduledGen: number;
  optimisticGen: number;
  sawRunning: boolean;
}

const taskSignalStates = new Map<string, TaskSignalState>();

function taskSessionKey(hostId: string, agentId: string): string {
  return `${hostId}:${agentId}`;
}

function getTaskSignalState(sessionKey: string): TaskSignalState {
  let state = taskSignalStates.get(sessionKey);
  if (state) {
    taskSignalStates.delete(sessionKey);
    taskSignalStates.set(sessionKey, state);
    return state;
  }
  state = { signalGen: 0, completedGen: 0, scheduledGen: 0, optimisticGen: 0, sawRunning: false };
  taskSignalStates.set(sessionKey, state);
  if (taskSignalStates.size > 200) {
    const oldest = taskSignalStates.keys().next().value;
    if (oldest !== undefined) taskSignalStates.delete(oldest);
  }
  return state;
}

export function notifyTasksSignal(hostId: string, agentId: string): number {
  const state = getTaskSignalState(taskSessionKey(hostId, agentId));
  state.signalGen += 1;
  return state.signalGen;
}

export function useTasksList(hostId: string, agentId: string, enabled = true) {
  const agentStatus = useAgent(agentId, (agent) => agent.status);
  const read = useRpc(tasks);
  const queryClient = useQueryClient();
  const sessionKey = taskSessionKey(hostId, agentId);
  const queryKey = tasksQueryKey(hostId, agentId);
  const query = useQuery({
    queryKey,
    queryFn: async (context) => {
      const state = getTaskSignalState(sessionKey);
      const startedGen = state.signalGen;
      const startedOptimisticGen = state.optimisticGen;
      if (startedGen > state.scheduledGen) {
        state.scheduledGen = startedGen;
      }
      try {
        const result = await read({ agentId });
        if (!context?.signal?.aborted && state.optimisticGen > startedOptimisticGen) {
          const cached =
            typeof queryClient.getQueryData === "function"
              ? queryClient.getQueryData<{ steps: Step[] }>(queryKey)
              : undefined;
          if (cached !== undefined) {
            return cached;
          }
        }
        return result;
      } finally {
        if (!context?.signal?.aborted && startedGen > state.completedGen) {
          state.completedGen = startedGen;
        }
      }
    },
    enabled,
    staleTime: 1_000,
    refetchInterval: (q) =>
      taskListRefetchInterval({
        agentStatus,
        hasData: q.state.data !== undefined,
        hasError: q.state.status === "error" || !!q.state.error,
      }),
  });

  const prevRef = useRef<{ key: string; status: string | null | undefined }>({
    key: sessionKey,
    status: agentStatus,
  });
  const { refetch, isFetching, dataUpdatedAt, errorUpdatedAt } = query;
  const isFetchingRef = useRef(isFetching);
  isFetchingRef.current = isFetching;

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { key: sessionKey, status: agentStatus };
    if (!enabled) return;
    const state = getTaskSignalState(sessionKey);
    if (agentStatus === "running") {
      state.sawRunning = true;
      return;
    }
    if (
      prev.key === sessionKey &&
      prev.status === "running" &&
      state.sawRunning
    ) {
      state.sawRunning = false;
      const nextGen = notifyTasksSignal(hostId, agentId);
      if (!isFetchingRef.current && typeof refetch === "function" && state.scheduledGen < nextGen) {
        state.scheduledGen = nextGen;
        void refetch({ cancelRefetch: false });
      }
    }
  }, [enabled, hostId, agentId, sessionKey, agentStatus, refetch]);

  useEffect(() => {
    if (!enabled || isFetching || typeof refetch !== "function") return;
    const state = taskSignalStates.get(sessionKey);
    if (!state) return;
    if (state.completedGen < state.signalGen && state.scheduledGen < state.signalGen) {
      state.scheduledGen = state.signalGen;
      void refetch({ cancelRefetch: false });
    }
  }, [enabled, sessionKey, isFetching, dataUpdatedAt, errorUpdatedAt, refetch]);

  return query;
}

function ToolCard({
  theme,
  host,
  layout,
  agentId,
  item,
  timestamp,
  client,
}: PluginTimelineItemProps<ToolCardData> & { client: Pick<PluginClientContext, "workspaceLayout"> }) {
  const { t } = useTranslation(messages);
  const queryClient = useQueryClient();
  const { managed } = useManagedAgyAgent(host.id, agentId);
  const [expanded, setExpanded] = useState(false);
  const { steps, name, detail, subagent } = item.data;

  const isSubagentTool = name === "invoke_subagent" || name === "manage_subagents" || name === "swarm";
  const stepsRef = useRef(steps);
  stepsRef.current = steps;
  const stepsSignature =
    name === "update_steps" && steps
      ? `${item.data.status}\n${steps.map((entry) => `${entry.status}:${entry.title}`).join("\n")}`
      : null;
  const subagentSignature = isSubagentTool
    ? `${name}:${item.data.status}:${subagent?.action ?? ""}:${subagent?.childConversationIds.join(",") ?? ""}:${detail ?? ""}`
    : null;
  const cardTimestampMs =
    timestamp instanceof Date && Number.isFinite(timestamp.getTime())
      ? timestamp.getTime()
      : 0;

  useEffect(() => {
    const currentSteps = stepsRef.current;
    if (!managed || name !== "update_steps" || !currentSteps || stepsSignature === null) return;
    const key = tasksQueryKey(host.id, agentId);
    const sessionKey = `${host.id}:${agentId}`;
    const prevTs = latestTaskCardTs.get(sessionKey);
    if (prevTs !== undefined && cardTimestampMs < prevTs) return;
    recordLatestTaskCard(sessionKey, cardTimestampMs);
    const existing =
      typeof queryClient.getQueryData === "function"
        ? queryClient.getQueryData<{ steps: Step[] }>(key)
        : undefined;
    const sameSteps =
      existing !== undefined &&
      existing.steps.length === currentSteps.length &&
      existing.steps.every((entry, idx) => entry.title === currentSteps[idx]?.title && entry.status === currentSteps[idx]?.status);
    const isFreshOrAdvancing =
      item.data.status === "running" ||
      prevTs !== undefined ||
      !existing ||
      existing.steps.length === 0 ||
      Math.abs(Date.now() - cardTimestampMs) < 60_000;
    if (!sameSteps && isFreshOrAdvancing && typeof queryClient.setQueryData === "function") {
      getTaskSignalState(sessionKey).optimisticGen += 1;
      queryClient.setQueryData(key, { steps: currentSteps });
    }
    if (item.data.status === "completed" && isFreshOrAdvancing) {
      notifyTasksSignal(host.id, agentId);
      if (typeof queryClient.invalidateQueries === "function") {
        void queryClient.invalidateQueries({ queryKey: key });
      }
    }
  }, [managed, name, stepsSignature, item.data.status, host.id, agentId, cardTimestampMs, queryClient]);

  useEffect(() => {
    if (!managed || !isSubagentTool) return;
    notifySubagentsSignal(host.id, agentId);
    if (typeof queryClient.invalidateQueries === "function") {
      void queryClient.invalidateQueries({ queryKey: subagentsQueryKey(host.id, agentId) });
    }
  }, [managed, isSubagentTool, subagentSignature, host.id, agentId, queryClient]);

  if (managed && subagent && (name === "invoke_subagent" || (name === "swarm" && subagent.action === "add"))) {
    return (
      <SubagentSpawnCard
        theme={theme}
        host={host}
        layout={layout}
        agentId={agentId}
        client={client}
        data={item.data}
        meta={subagent}
        managed={managed}
      />
    );
  }

  if (managed && subagent && (name === "manage_subagents" || name === "swarm")) {
    return (
      <SubagentControlCard
        theme={theme}
        host={host}
        layout={layout}
        agentId={agentId}
        client={client}
        data={item.data}
        meta={subagent}
        managed={managed}
      />
    );
  }

  const label = steps
    ? t("taskCount", { done: steps.filter((step) => step.status === "done").length, total: steps.length })
    : t(name === "update_steps" ? "tasks" : name);

  return (
    <View style={{ gap: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((value) => !value)}
        style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 31 }}
      >
        <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={13} color={theme.colors.foregroundMuted} />
        <Text style={{ color: theme.colors.foregroundMuted }}>{label}</Text>
      </Pressable>
      {expanded &&
        (steps ? (
          <StepList entries={steps} theme={theme} />
        ) : (
          <Text selectable style={{ color: theme.colors.foregroundMuted }}>
            {detail || item.data.status}
          </Text>
        ))}
    </View>
  );
}

export function TaskComposerPill({ host, agentId, openPopover }: PluginComposerPillItemProps) {
  const { t } = useTranslation(messages);
  const { managed } = useManagedAgyAgent(host.id, agentId);
  const result = useTasksList(host.id, agentId, managed);
  const steps = result.data?.steps;

  if (!managed || !steps || steps.length === 0) return null;

  const done = steps.filter((entry) => entry.status === "done").length;
  return (
    <ComposerPill
      icon="ListChecks"
      label={t("taskCount", { done, total: steps.length })}
      onPress={() => openPopover(TaskPopover)}
    />
  );
}

export type TaskPopoverProps = (PluginComposerPillPopoverProps | PluginButtonContentProps) & {
  report?: (done: number, total: number) => void;
};

export function TaskPopover(props: TaskPopoverProps) {
  if ("context" in props && props.context !== undefined && props.context !== "agent") return null;
  const agentId = "agentId" in props ? props.agentId : undefined;
  if (!agentId) return null;
  return (
    <TaskSnapshot
      theme={props.theme}
      host={props.host}
      layout={props.layout}
      agentId={agentId}
      report={props.report}
    />
  );
}

function TaskSnapshot({
  theme,
  layout,
  agentId,
  host,
  report,
}: PluginHostProps & { agentId: string; report?: (done: number, total: number) => void }) {
  const { t } = useTranslation(messages);
  const result = useTasksList(host.id, agentId, true);
  const entries = result.data?.steps;
  useEffect(() => {
    if (entries && report) report(entries.filter(({ status }) => status === "done").length, entries.length);
  }, [entries, report]);
  return (
    <PopoverShell theme={theme} compact={layout.compact} width={328} minWidth={280} gap={10}>
      {result.data?.steps.length ? (
        <StepList entries={result.data.steps} theme={theme} />
      ) : result.error ? (
        <Notice theme={theme} tone="danger" body={formatRpcError(result.error)} />
      ) : result.isPending ? (
        <View style={{ gap: 8 }}>
          <Skeleton theme={theme} height={4} round />
          <Skeleton theme={theme} width="80%" />
          <Skeleton theme={theme} width="60%" />
        </View>
      ) : (
        <EmptyState theme={theme} compact icon="ListChecks" title={t("noTasks")} />
      )}
    </PopoverShell>
  );
}

export function contributeTools(client: PluginClientContext) {
  function BoundToolCard(props: PluginTimelineItemProps<ToolCardData>) {
    return <ToolCard {...props} client={client} />;
  }
  const stop = [
    client.addTimelineTransformer({
      id: "kit-agy-tools",
      query: { itemType: "tool_call" },
      transform({ item }) {
        const tool = compactTool(item);
        if (tool) return { items: [{ type: "plugin", kind: toolKind, version: 1, data: tool }] };
      },
    }),
    client.addTimelineRenderer({ kind: toolKind, version: 1, schema: toolCard, Component: BoundToolCard }),
    client.addTimelineRenderer({
      kind: routingNoteKind,
      version: 1,
      schema: routingNote,
      Component: ({ theme, item }) => {
        const { t } = useTranslation(messages);
        const data = item.data;
        const reasons = { quota: "routeQuota", auth: "routeAuth", transient: "routeTransient", "low-quota": "routeLow" } as const;
        return (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 4 }}>
            <Icon name="RefreshCw" size={13} color={theme.colors.accent} />
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, flex: 1 }}>
              {data.action === "retry"
                ? t("retried", { attempt: data.attempt, account: data.from })
                : t("routed", { from: data.from, to: data.to })}{" "}
              · {t(reasons[data.reason])}
            </Text>
          </View>
        );
      },
    }),
  ];
  return () => stop.forEach((off) => off());
}
