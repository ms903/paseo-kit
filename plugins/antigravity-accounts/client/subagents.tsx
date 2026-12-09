import type { PluginTheme } from "@getpaseo/plugin";
import {
  useAgent,
  useRpc,
  useTranslation,
  type PluginButtonContentProps,
  type PluginButtonIconProps,
  type PluginHostProps,
} from "@getpaseo/plugin/client";
import { copyText, Icon, Markdown, Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import {
  listSubagents,
  readSubagent,
  type SubagentEntry,
  type SubagentStatus,
  type SubagentSummary,
} from "../shared/subagents";
import { messages } from "./messages";
import {
  Badge,
  Button,
  Card,
  Divider,
  Dot,
  EmptyState,
  font,
  IconButton,
  kit,
  mono,
  motion,
  Notice,
  PanelHeader,
  radius,
  SectionTitle,
  Skeleton,
  space,
  tabular,
  type PressState,
  type Tone,
} from "./ui-kit";

/* ─────────────── Shared modal bus (Popover & Timeline -> Modal) ─────────────── */

interface ModalTargetState {
  open: boolean;
  childId: string | null;
}

const modalStates = new Map<string, ModalTargetState>();
const modalListeners = new Map<string, Set<() => void>>();
const modalHostCounts = new Map<string, number>();

function scopeKey(hostId: string, agentId: string): string {
  return `${hostId}:${agentId}`;
}

function notifyModal(key: string) {
  modalListeners.get(key)?.forEach((listener) => listener());
}

export function hasSubagentModalHost(hostId: string, agentId: string): boolean {
  return (modalHostCounts.get(scopeKey(hostId, agentId)) ?? 0) > 0;
}

export function openSubagentModal(hostId: string, agentId: string, childConversationId: string | null = null) {
  const key = scopeKey(hostId, agentId);
  modalStates.set(key, { open: true, childId: childConversationId });
  notifyModal(key);
}

function closeSubagentModal(hostId: string, agentId: string) {
  const key = scopeKey(hostId, agentId);
  const current = modalStates.get(key);
  if (!current?.open) return;
  modalStates.set(key, { open: false, childId: current.childId });
  notifyModal(key);
}

function useHostedModalState(hostId: string, agentId: string): ModalTargetState {
  const key = scopeKey(hostId, agentId);
  const [, bump] = useState(0);
  useEffect(() => {
    modalHostCounts.set(key, (modalHostCounts.get(key) ?? 0) + 1);
    let set = modalListeners.get(key);
    if (!set) {
      set = new Set();
      modalListeners.set(key, set);
    }
    const listener = () => bump((n) => n + 1);
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set?.size === 0) modalListeners.delete(key);
      const nextCount = (modalHostCounts.get(key) ?? 1) - 1;
      if (nextCount <= 0) {
        modalHostCounts.delete(key);
        modalStates.delete(key);
      } else {
        modalHostCounts.set(key, nextCount);
      }
    };
  }, [key]);
  return modalStates.get(key) ?? { open: false, childId: null };
}

/* ─────────────────────────── Shared query & formatting ─────────────────────────── */

export function subagentsQueryKey(hostId: string, agentId: string) {
  return ["kit-agy-subagents", hostId, agentId] as const;
}

export function useSubagentsList(hostId: string, agentId: string, interactive = false) {
  const agentStatus = useAgent(agentId, (agent) => agent.status);
  const fetchList = useRpc(listSubagents);
  return useQuery({
    queryKey: subagentsQueryKey(hostId, agentId),
    queryFn: () => fetchList({ agentId }),
    staleTime: 1_500,
    refetchInterval: (query) => {
      const items = query.state.data?.items;
      const anyRunning = items?.some((entry) => entry.status === "running") ?? false;
      if (interactive || agentStatus === "running" || anyRunning) return 3_000;
      if (agentStatus === "closed" && query.state.data) return false;
      return 15_000;
    },
  });
}

export function subagentTone(status: SubagentStatus): Tone {
  if (status === "running") return "accent";
  if (status === "completed") return "success";
  if (status === "failed") return "danger";
  return "neutral";
}

export function shortModelName(model: string | null | undefined): string | null {
  if (!model) return null;
  const trimmed = model.trim();
  if (!trimmed) return null;
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

function statusMessageKey(status: SubagentStatus) {
  if (status === "running") return "subagentStatusRunning" as const;
  if (status === "completed") return "subagentStatusCompleted" as const;
  if (status === "failed") return "subagentStatusFailed" as const;
  return "subagentStatusStopped" as const;
}

function formatTokenCount(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}

/* ─────────────────────────── Composer Pill Icon & Host ─────────────────────────── */

export function SubagentPillIcon(
  props: PluginButtonIconProps & { report(running: number, total: number): void },
) {
  if (props.context !== "agent") {
    return <Icon name="GitFork" size={props.size} color={props.color} />;
  }
  return <AgentSubagentPillWatcher {...props} agentId={props.agentId} />;
}

function AgentSubagentPillWatcher({
  host,
  theme,
  layout,
  agentId,
  size,
  color,
  report,
}: PluginHostProps & {
  agentId: string;
  size: number;
  color: string;
  report(running: number, total: number): void;
}) {
  const modal = useHostedModalState(host.id, agentId);
  const query = useSubagentsList(host.id, agentId, modal.open);
  const items = query.data?.items;
  const running = items?.filter((item) => item.status === "running").length ?? 0;
  const total = items?.length ?? 0;

  useEffect(() => {
    if (items) report(running, total);
  }, [items, running, total, report]);

  return (
    <>
      <Icon name="GitFork" size={size} color={running > 0 ? theme.colors.accent : color} />
      {modal.open ? (
        <SubagentInspectorModal
          open={modal.open}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) closeSubagentModal(host.id, agentId);
          }}
          theme={theme}
          host={host}
          layout={layout}
          agentId={agentId}
          initialChildId={modal.childId}
        />
      ) : null}
    </>
  );
}

/* ─────────────────────────── Composer Pill Popover ─────────────────────────── */

export function SubagentPopover(
  props: PluginButtonContentProps & { report(running: number, total: number): void },
) {
  if (props.context !== "agent") return null;
  return <SubagentPopoverBody {...props} agentId={props.agentId} />;
}

function SubagentPopoverBody({
  theme,
  host,
  layout,
  agentId,
  close,
  report,
}: PluginHostProps & {
  agentId: string;
  close(): void;
  report(running: number, total: number): void;
}) {
  const { t } = useTranslation(messages);
  const k = kit(theme);
  const [localModalChild, setLocalModalChild] = useState<string | null | undefined>(undefined);
  const query = useSubagentsList(host.id, agentId, true);
  const data = query.data;
  const items = data?.items ?? [];
  const running = items.filter((item) => item.status === "running").length;
  const completed = items.filter((item) => item.status === "completed").length;

  useEffect(() => {
    if (data?.items) report(running, data.items.length);
  }, [data?.items, running, report]);

  function inspect(childId: string | null) {
    if (hasSubagentModalHost(host.id, agentId)) {
      openSubagentModal(host.id, agentId, childId);
      close();
    } else {
      setLocalModalChild(childId);
    }
  }

  return (
    <View style={{ padding: space.lg, gap: space.md, minWidth: layout.compact ? 280 : 368, maxWidth: layout.compact ? undefined : 440 }}>
      <PanelHeader
        theme={theme}
        icon="GitFork"
        tone={running > 0 ? "accent" : "neutral"}
        title={t("subagents")}
        subtitle={items.length > 0 ? t("subagentSummaryLine", { total: items.length, running, completed }) : null}
        trailing={
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.xs }}>
            {items.length > 0 ? (
              <Button
                theme={theme}
                size="sm"
                variant="ghost"
                icon="Maximize2"
                label={t("subagentOpenAll")}
                onPress={() => inspect(items[0]?.conversationId ?? null)}
              />
            ) : null}
            <IconButton
              theme={theme}
              icon="RefreshCw"
              label={t("refresh")}
              busy={query.isFetching}
              onPress={() => void query.refetch()}
              size={28}
            />
          </View>
        }
      />

      {query.error ? <Notice theme={theme} tone="danger" body={query.error.message} /> : null}

      {query.isPending ? (
        <View style={{ gap: space.sm, paddingVertical: space.xs }}>
          <Skeleton theme={theme} height={48} />
          <Skeleton theme={theme} height={48} />
        </View>
      ) : data?.status === "unsupported" ? (
        <EmptyState theme={theme} compact icon="ServerOff" title={t("subagentUnsupported")} />
      ) : data?.status === "waiting" ? (
        <EmptyState theme={theme} compact icon="Clock" title={t("subagentWaiting")} />
      ) : items.length === 0 ? (
        <EmptyState theme={theme} compact icon="GitFork" title={t("subagentNoItems")} />
      ) : (
        <ScrollView style={{ maxHeight: 360 }} contentContainerStyle={{ gap: 6 }}>
          {items.map((item) => {
            const tone = subagentTone(item.status);
            const metaParts = [
              shortModelName(item.model),
              item.kind === "swarm" ? "swarm" : item.typeName,
              t("subagentSteps", { count: item.stepCount }),
              item.toolCallCount > 0 ? t("subagentTools", { count: item.toolCallCount }) : null,
            ].filter(Boolean);
            const preview = item.latestActivity ?? item.promptPreview;
            return (
              <Pressable
                key={item.conversationId}
                accessibilityRole="button"
                accessibilityLabel={`${item.role}, ${t(statusMessageKey(item.status))}`}
                onPress={() => inspect(item.conversationId)}
                style={({ hovered, pressed }: PressState) => [
                  {
                    marginLeft: Math.min(24, (item.depth - 1) * 10),
                    paddingHorizontal: 10,
                    paddingVertical: 9,
                    borderRadius: radius.md,
                    borderWidth: 1,
                    borderColor: item.status === "running" ? k.tone("accent").line : k.c.lineSoft,
                    backgroundColor: pressed
                      ? k.c.press
                      : hovered
                        ? k.c.hover
                        : item.status === "running"
                          ? k.tone("accent").soft
                          : k.c.raised,
                    gap: 4,
                  },
                  motion(),
                ]}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                  <Dot theme={theme} tone={tone} size={7} ring={item.status === "running"} />
                  <Text numberOfLines={1} style={[font.label, { flex: 1, color: k.c.fg }]}>
                    {item.role}
                  </Text>
                  {item.depth > 1 ? <Badge theme={theme} size="xs" variant="outline" label={`L${item.depth}`} /> : null}
                  <Badge theme={theme} size="xs" tone={tone} label={t(statusMessageKey(item.status))} />
                </View>
                <Text numberOfLines={1} style={[font.caption, tabular, { color: k.c.muted }]}>
                  {metaParts.join(" · ")}
                </Text>
                {preview ? (
                  <Text numberOfLines={1} style={[font.small, { color: k.c.muted }]}>
                    {preview}
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </ScrollView>
      )}

      {localModalChild !== undefined ? (
        <SubagentInspectorModal
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setLocalModalChild(undefined);
          }}
          theme={theme}
          host={host}
          layout={layout}
          agentId={agentId}
          initialChildId={localModalChild}
        />
      ) : null}
    </View>
  );
}

/* ─────────────────────────── Full Inspector Modal ─────────────────────────── */

export function SubagentInspectorModal({
  open,
  onOpenChange,
  theme,
  host,
  layout,
  agentId,
  initialChildId,
}: PluginHostProps & {
  open: boolean;
  onOpenChange(open: boolean): void;
  agentId: string;
  initialChildId: string | null;
}) {
  const { t } = useTranslation(messages);
  const k = kit(theme);
  const { width: winWidth, height: winHeight } = useWindowDimensions();
  const [containerWidth, setContainerWidth] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(initialChildId);

  useEffect(() => {
    if (initialChildId) setSelectedId(initialChildId);
  }, [initialChildId]);

  const listQuery = useSubagentsList(host.id, agentId, open);
  const items = listQuery.data?.items ?? [];
  const running = items.filter((item) => item.status === "running").length;
  const completed = items.filter((item) => item.status === "completed").length;

  const split = !layout.compact && (containerWidth >= 680 || (containerWidth === 0 && winWidth >= 820));

  useEffect(() => {
    if (split && !selectedId && items.length > 0) {
      setSelectedId(items[0].conversationId);
    }
  }, [split, selectedId, items]);

  const activeItem = items.find((item) => item.conversationId === selectedId) ?? (split ? items[0] ?? null : null);
  const bodyMinHeight = layout.compact ? 420 : Math.min(620, Math.max(440, Math.round(winHeight * 0.72)));
  const bodyMaxHeight = layout.compact ? undefined : Math.max(460, Math.round(winHeight * 0.82));
  const desktopMinWidth = !layout.compact && winWidth >= 860 ? Math.min(880, winWidth - 64) : undefined;

  return (
    <Modal title={t("subagents")} open={open} onOpenChange={onOpenChange}>
      <Modal.Content scrollable={false} style={{ padding: 0, flex: 1, backgroundColor: theme.colors.surface0 }}>
        <View
          onLayout={(event) => setContainerWidth(event.nativeEvent.layout.width)}
          style={{
            flex: 1,
            width: "100%",
            minWidth: desktopMinWidth,
            maxWidth: "100%",
            minHeight: bodyMinHeight,
            maxHeight: bodyMaxHeight,
            flexDirection: split ? "row" : "column",
            backgroundColor: theme.colors.surface0,
          }}
        >
          {split || !activeItem ? (
            <View
              style={{
                width: split ? 256 : "100%",
                flex: split ? undefined : 1,
                minHeight: 0,
                borderRightWidth: split ? 1 : 0,
                borderColor: k.c.lineSoft,
                backgroundColor: split ? k.c.well : theme.colors.surface0,
              }}
            >
              <View style={{ paddingHorizontal: 12, paddingVertical: 10, flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text numberOfLines={1} style={[font.caption, tabular, { flex: 1, color: k.c.muted }]}>
                  {items.length > 0
                    ? t("subagentSummaryLine", { total: items.length, running, completed })
                    : t("subagents")}
                </Text>
                <IconButton
                  theme={theme}
                  icon="RefreshCw"
                  label={t("refresh")}
                  busy={listQuery.isFetching}
                  onPress={() => void listQuery.refetch()}
                  size={28}
                />
              </View>
              <Divider theme={theme} />

              {listQuery.isPending ? (
                <View style={{ padding: 12, gap: 8 }}>
                  <Skeleton theme={theme} height={46} />
                  <Skeleton theme={theme} height={46} />
                  <Skeleton theme={theme} height={46} />
                </View>
              ) : items.length === 0 ? (
                <EmptyState
                  theme={theme}
                  compact
                  icon="GitFork"
                  title={
                    listQuery.data?.status === "unsupported"
                      ? t("subagentUnsupported")
                      : listQuery.data?.status === "waiting"
                        ? t("subagentWaiting")
                        : t("subagentNoItems")
                  }
                />
              ) : (
                <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 8, gap: 4 }}>
                  {items.map((entry) => {
                    const selected = activeItem?.conversationId === entry.conversationId;
                    const tone = subagentTone(entry.status);
                    return (
                      <Pressable
                        key={entry.conversationId}
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                        accessibilityLabel={`${entry.role}, ${t(statusMessageKey(entry.status))}`}
                        onPress={() => setSelectedId(entry.conversationId)}
                        style={({ hovered, pressed }: PressState) => [
                          {
                            marginLeft: Math.min(18, (entry.depth - 1) * 8),
                            paddingHorizontal: 10,
                            paddingVertical: 9,
                            borderRadius: radius.md,
                            borderWidth: 1,
                            borderColor: selected ? k.tone("accent").line : "transparent",
                            backgroundColor: selected
                              ? k.c.raised
                              : pressed
                                ? k.c.press
                                : hovered
                                  ? k.c.hover
                                  : "transparent",
                            gap: 4,
                          },
                          motion(),
                        ]}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                          <Dot theme={theme} tone={tone} size={7} ring={entry.status === "running"} />
                          <Text
                            numberOfLines={1}
                            style={[font.small, { flex: 1, fontWeight: selected ? "600" : "500", color: k.c.fg }]}
                          >
                            {entry.role}
                          </Text>
                          <Badge theme={theme} size="xs" tone={tone} label={t(statusMessageKey(entry.status))} />
                        </View>
                        <Text numberOfLines={1} style={[font.caption, tabular, { color: k.c.muted }]}>
                          {[
                            shortModelName(entry.model),
                            entry.kind === "swarm" ? "swarm" : entry.typeName,
                            t("subagentSteps", { count: entry.stepCount }),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              )}
            </View>
          ) : null}

          {activeItem ? (
            <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
              {!split ? (
                <>
                  <View style={{ paddingHorizontal: 12, paddingVertical: 8, flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Button
                      theme={theme}
                      size="sm"
                      icon="ChevronLeft"
                      label={t("subagentBackToList")}
                      onPress={() => setSelectedId(null)}
                    />
                    <View style={{ flex: 1 }} />
                    {items.length > 1 ? (
                      <Badge
                        theme={theme}
                        size="xs"
                        label={`${items.findIndex((i) => i.conversationId === activeItem.conversationId) + 1} / ${items.length}`}
                      />
                    ) : null}
                  </View>
                  <Divider theme={theme} />
                </>
              ) : null}
              <SubagentDetailPane
                key={activeItem.conversationId}
                theme={theme}
                hostId={host.id}
                agentId={agentId}
                summary={activeItem}
              />
            </View>
          ) : split ? (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
              <EmptyState theme={theme} icon="MousePointerClick" title={t("subagentSelectHint")} />
            </View>
          ) : null}
        </View>
      </Modal.Content>
    </Modal>
  );
}

/* ─────────────────────────── Detail Timeline Pane ─────────────────────────── */

function SubagentDetailPane({
  theme,
  hostId,
  agentId,
  summary,
}: {
  theme: PluginTheme;
  hostId: string;
  agentId: string;
  summary: SubagentSummary;
}) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const k = kit(theme);
  const fetchDetail = useRpc(readSubagent);
  const [promptExpanded, setPromptExpanded] = useState(false);

  const detailQuery = useQuery({
    queryKey: [
      "kit-agy-subagent-detail",
      hostId,
      agentId,
      summary.conversationId,
      summary.status,
      summary.stepCount,
      summary.toolCallCount,
    ],
    queryFn: () => fetchDetail({ agentId, childConversationId: summary.conversationId }),
    placeholderData: (previous) => previous,
    staleTime: 1_000,
    refetchInterval: (query) => {
      const currentStatus = query.state.data?.summary.status ?? summary.status;
      return currentStatus === "running" ? 3_000 : false;
    },
  });

  const detail = detailQuery.data;
  const liveSummary = detail?.summary ?? summary;
  const tone = subagentTone(liveSummary.status);
  const promptText = detail?.prompt ?? liveSummary.promptPreview;
  const longPrompt = (promptText?.length ?? 0) > 360;

  const latestStreamReply =
    detail?.finalReply ??
    [...(detail?.entries ?? [])]
      .reverse()
      .find((entry): entry is Extract<SubagentEntry, { kind: "reply" }> => entry.kind === "reply")?.text ??
    null;

  async function handleCopy(value: string) {
    try {
      await copyText(value);
      toast.show(t("subagentCopiedReply"), { variant: "success" });
    } catch {
      toast.show(t("subagentCopyFailed"), { variant: "error" });
    }
  }

  // Avoid repeating the initial prompt or the final closing reply twice when rendering entries
  const traceEntries = (detail?.entries ?? []).filter((entry, index, arr) => {
    if (index === 0 && entry.kind === "message" && detail?.prompt && entry.text.trim() === detail.prompt.trim()) {
      return false;
    }
    if (
      index === arr.length - 1 &&
      entry.kind === "reply" &&
      detail?.finalReply &&
      entry.text.trim() === detail.finalReply.trim()
    ) {
      return false;
    }
    return true;
  });

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: space.xl, gap: space.lg }}>
      {/* Header Metadata */}
      <View style={{ gap: space.sm }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space.sm }}>
          <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
            <Text accessibilityRole="header" selectable style={[font.heading, { color: k.c.fg }]}>
              {liveSummary.role}
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
              <Badge theme={theme} size="sm" dot tone={tone} label={t(statusMessageKey(liveSummary.status))} />
              {liveSummary.kind === "swarm" ? <Badge theme={theme} size="xs" variant="outline" icon="Network" label="swarm" /> : null}
              {liveSummary.typeName && liveSummary.typeName !== "swarm" ? (
                <Badge theme={theme} size="xs" variant="outline" icon="Bot" label={liveSummary.typeName} />
              ) : null}
              {shortModelName(liveSummary.model) ? (
                <Badge theme={theme} size="xs" variant="soft" label={shortModelName(liveSummary.model)!} />
              ) : null}
              {liveSummary.depth > 1 ? (
                <Badge theme={theme} size="xs" variant="outline" label={`L${liveSummary.depth}`} />
              ) : null}
              <Badge theme={theme} size="xs" variant="soft" label={t("subagentSteps", { count: liveSummary.stepCount })} />
              {liveSummary.toolCallCount > 0 ? (
                <Badge theme={theme} size="xs" variant="soft" label={t("subagentTools", { count: liveSummary.toolCallCount })} />
              ) : null}
              {liveSummary.outputTokens > 0 ? (
                <Badge
                  theme={theme}
                  size="xs"
                  variant="soft"
                  label={t("subagentTokens", { amount: formatTokenCount(liveSummary.outputTokens) })}
                />
              ) : null}
            </View>
          </View>
          <IconButton
            theme={theme}
            icon="RefreshCw"
            label={t("refresh")}
            busy={detailQuery.isFetching}
            onPress={() => void detailQuery.refetch()}
          />
        </View>
      </View>

      {detailQuery.error ? <Notice theme={theme} tone="danger" body={detailQuery.error.message} /> : null}

      {/* Section 1: Task Brief (Prompt) */}
      {promptText ? (
        <Card theme={theme} variant="well" padding={space.lg}>
          <SectionTitle
            theme={theme}
            icon="FileText"
            title={t("subagentPrompt")}
            trailing={
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                {longPrompt ? (
                  <Button
                    theme={theme}
                    size="sm"
                    variant="ghost"
                    label={promptExpanded ? t("subagentCollapse") : t("subagentExpand")}
                    onPress={() => setPromptExpanded((prev) => !prev)}
                  />
                ) : null}
                <IconButton
                  theme={theme}
                  icon="Copy"
                  label={t("subagentCopyReply")}
                  size={26}
                  onPress={() => void handleCopy(promptText)}
                />
              </View>
            }
          />
          <Text
            selectable
            numberOfLines={longPrompt && !promptExpanded ? 6 : undefined}
            style={[font.body, { color: k.c.fg }]}
          >
            {promptText}
          </Text>
        </Card>
      ) : null}

      {/* Section 2: Final Report / Latest Output */}
      {latestStreamReply ? (
        <Card
          theme={theme}
          variant="raised"
          tone={liveSummary.status === "completed" ? "success" : undefined}
          padding={space.lg}
        >
          <SectionTitle
            theme={theme}
            icon={liveSummary.status === "completed" ? "CircleCheck" : "MessageSquareText"}
            title={detail?.finalReply ? t("subagentFinalReply") : t("subagentLatestReply")}
            trailing={
              <Button
                theme={theme}
                size="sm"
                icon="Copy"
                label={t("subagentCopyReply")}
                onPress={() => void handleCopy(latestStreamReply)}
              />
            }
          />
          <View style={{ padding: space.md, borderRadius: radius.md, backgroundColor: k.c.bg, borderWidth: 1, borderColor: k.c.lineSoft }}>
            <Markdown>{latestStreamReply}</Markdown>
          </View>
        </Card>
      ) : null}

      {/* Section 3: Full Execution Trace */}
      <View style={{ gap: space.md }}>
        <SectionTitle
          theme={theme}
          icon="Activity"
          title={t("subagentTrace")}
          meta={detail ? String(traceEntries.length) : null}
        />

        {detail?.truncated ? <Notice theme={theme} tone="warning" body={t("subagentTruncated")} /> : null}

        {detailQuery.isPending && !detail ? (
          <View style={{ gap: space.sm }}>
            <Skeleton theme={theme} height={38} />
            <Skeleton theme={theme} height={54} />
            <Skeleton theme={theme} height={38} />
          </View>
        ) : traceEntries.length === 0 ? (
          detail?.finalReply ? null : (
            <EmptyState theme={theme} compact icon="Loader" title={t("subagentNoTrace")} />
          )
        ) : (
          <View style={{ gap: space.sm }}>
            {traceEntries.map((entry, idx) => (
              <TraceEntryRow
                key={`${entry.kind}-${entry.stepIndex ?? idx}-${idx}`}
                theme={theme}
                entry={entry}
                isLatest={idx >= traceEntries.length - 2 && liveSummary.status === "running"}
              />
            ))}
          </View>
        )}
      </View>
    </ScrollView>
  );
}

function TraceEntryRow({
  theme,
  entry,
  isLatest,
}: {
  theme: PluginTheme;
  entry: SubagentEntry;
  isLatest: boolean;
}) {
  const { t } = useTranslation(messages);
  const k = kit(theme);
  const [expanded, setExpanded] = useState(isLatest);

  if (entry.kind === "message") {
    return (
      <Card theme={theme} variant="outline" padding={space.md}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="Send" size={13} color={k.c.accent} />
          <Text style={[font.small, { fontWeight: "600", color: k.c.fg, flex: 1 }]}>{t("subagentMessage")}</Text>
          {entry.stepIndex !== null ? (
            <Text style={[font.caption, tabular, { color: k.c.faint }]}>#{entry.stepIndex}</Text>
          ) : null}
        </View>
        <Text selectable style={[font.small, { color: k.c.fg }]}>
          {entry.text}
        </Text>
      </Card>
    );
  }

  if (entry.kind === "thinking") {
    return (
      <View
        style={{
          borderRadius: radius.md,
          borderWidth: 1,
          borderColor: k.c.lineSoft,
          backgroundColor: k.c.well,
          paddingHorizontal: 10,
          paddingVertical: 8,
          gap: 6,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((prev) => !prev)}
          style={{ flexDirection: "row", alignItems: "center", gap: 7 }}
        >
          <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={13} color={k.c.muted} />
          <Icon name="Sparkles" size={13} color={k.c.muted} />
          <Text style={[font.small, { fontWeight: "600", color: k.c.muted }]}>{t("subagentThinking")}</Text>
          {!expanded ? (
            <Text numberOfLines={1} style={[font.caption, { flex: 1, color: k.c.faint }]}>
              {entry.text.replace(/\s+/g, " ")}
            </Text>
          ) : (
            <View style={{ flex: 1 }} />
          )}
          {entry.stepIndex !== null ? (
            <Text style={[font.caption, tabular, { color: k.c.faint }]}>#{entry.stepIndex}</Text>
          ) : null}
        </Pressable>
        {expanded ? (
          <Text selectable style={[font.small, { color: k.c.muted }]}>
            {entry.text}
          </Text>
        ) : null}
      </View>
    );
  }

  if (entry.kind === "reply") {
    return (
      <Card theme={theme} variant="raised" padding={space.md}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="MessageSquare" size={13} color={k.c.accent} />
          <Text style={[font.small, { fontWeight: "600", color: k.c.fg, flex: 1 }]}>{t("subagentReplyEntry")}</Text>
          {entry.stepIndex !== null ? (
            <Text style={[font.caption, tabular, { color: k.c.faint }]}>#{entry.stepIndex}</Text>
          ) : null}
        </View>
        <Markdown>{entry.text}</Markdown>
      </Card>
    );
  }

  // tool_call
  const hasOutput = !!entry.output;
  const statusIcon =
    entry.status === "completed"
      ? "CircleCheck"
      : entry.status === "failed"
        ? "CircleX"
        : entry.status === "stopped"
          ? "CircleMinus"
          : "CircleDot";
  const statusColor =
    entry.status === "completed"
      ? theme.colors.statusSuccess
      : entry.status === "failed"
        ? theme.colors.statusDanger
        : entry.status === "stopped"
          ? k.c.muted
          : k.c.accent;

  return (
    <View
      style={{
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: entry.status === "failed" ? k.tone("danger").line : k.c.lineSoft,
        backgroundColor: k.c.raised,
        paddingHorizontal: 10,
        paddingVertical: 8,
        gap: 6,
      }}
    >
      <Pressable
        accessibilityRole="button"
        disabled={!hasOutput}
        accessibilityState={{ expanded: hasOutput ? expanded : false }}
        onPress={() => {
          if (hasOutput) setExpanded((prev) => !prev);
        }}
        style={{ flexDirection: "row", alignItems: "center", gap: 7 }}
      >
        {hasOutput ? (
          <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={13} color={k.c.muted} />
        ) : (
          <View style={{ width: 13 }} />
        )}
        <Icon name={statusIcon} size={14} color={statusColor} />
        <View
          style={{
            paddingHorizontal: 6,
            paddingVertical: 2,
            borderRadius: radius.xs,
            backgroundColor: k.c.well,
            borderWidth: 1,
            borderColor: k.c.lineSoft,
          }}
        >
          <Text numberOfLines={1} style={[font.caption, mono(), { color: k.c.fg, fontWeight: "600" }]}>
            {entry.name}
          </Text>
        </View>
        <Text numberOfLines={1} style={[font.small, { flex: 1, color: k.c.muted }]}>
          {entry.summary ?? ""}
        </Text>
        {entry.stepIndex !== null ? (
          <Text style={[font.caption, tabular, { color: k.c.faint }]}>#{entry.stepIndex}</Text>
        ) : null}
      </Pressable>
      {hasOutput && expanded ? (
        <View
          style={{
            padding: 10,
            borderRadius: radius.sm,
            backgroundColor: k.c.well,
            borderWidth: 1,
            borderColor: k.c.lineSoft,
          }}
        >
          <Text selectable style={[font.caption, mono(), { color: k.c.fg, lineHeight: 17 }]}>
            {entry.output}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
