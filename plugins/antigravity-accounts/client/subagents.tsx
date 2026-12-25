import type { PluginTheme } from "@getpaseo/plugin";
import {
  useAgent,
  useRpc,
  useTabState,
  useTranslation,
  type PluginAgentPanelProps,
  type PluginButtonContentProps,
  type PluginClientContext,
  type PluginComposerPillItemProps,
  type PluginComposerPillPopoverProps,
  type PluginHostProps,
  type PluginIconProps,
  type PluginTabPlacement,
} from "@getpaseo/plugin/client";
import { ComposerPill, copyText, Icon, Markdown, Modal, Select, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { z } from "zod";
import { isAgy } from "../shared/accounts";
import {
  DEFAULT_SUBAGENT_TAIL_BYTES,
  listSubagents,
  MAX_SUBAGENT_ENTRIES,
  MAX_SUBAGENT_FULL_ENTRIES,
  MAX_SUBAGENT_READ_BYTES,
  readSubagent,
  type SubagentEntry,
  type SubagentListStatus,
  type SubagentStatus,
  type SubagentSummary,
} from "../shared/subagents";
import { messages } from "./messages";
import { useAccounts } from "./quotas";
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
  PopoverShell,
  radius,
  SectionTitle,
  Skeleton,
  space,
  tabular,
  type PressState,
  type Tone,
} from "./ui-kit";

/* ─────────────── Panel params & workspaceLayout launcher ─────────────── */

export const subagentPanelParams = z.object({
  childId: z.string().optional(),
});

export type SubagentPanelParams = z.infer<typeof subagentPanelParams>;

export interface OpenSubagentInspectorOptions {
  client?: Pick<PluginClientContext, "workspaceLayout"> | null;
  agentId: string;
  workspaceId?: string | null;
  childConversationId?: string | null;
  placement?: PluginTabPlacement;
}

export function openSubagentInspector(options: OpenSubagentInspectorOptions): boolean {
  if (!options.client || !options.workspaceId) return false;
  try {
    const params: { agentId: string; childId?: string } = { agentId: options.agentId };
    if (options.childConversationId) {
      params.childId = options.childConversationId;
    }
    const placement: PluginTabPlacement = options.placement ?? { type: "beside" };
    options.client.workspaceLayout(options.workspaceId).open(
      { panelId: "subagents", params },
      { placement },
    );
    return true;
  } catch {
    return false;
  }
}

/* ─────────────────────────── AGY session gating ─────────────────────────── */

export const KNOWN_NON_AGY_PROVIDERS = new Set([
  "claude",
  "codex",
  "copilot",
  "cursor",
  "gemini",
  "grok",
  "kimi",
  "kiro",
  "minimax",
  "omp",
  "opencode",
  "pi",
  "zai",
]);

export function isKnownNonAgyProvider(provider: string | null | undefined): boolean {
  if (!provider) return false;
  const base = provider.split("/")[0]?.trim().toLowerCase() ?? "";
  return KNOWN_NON_AGY_PROVIDERS.has(base);
}

export interface ManagedAgyAgentInput {
  provider: string | null | undefined;
  archivedAt?: string | null;
  metadata?: Readonly<Record<string, unknown>> | null;
}

export function isManagedAgyAgent(
  agent: ManagedAgyAgentInput | null | undefined,
  options: { aliases?: readonly string[]; aliasesLoaded?: boolean } = {},
): boolean {
  if (!agent || agent.archivedAt) return false;
  const aliases = options.aliasesLoaded === false ? [] : (options.aliases ?? []);
  return isAgy(agent.provider, aliases);
}

let accountsAliasRecoveryGen = 0;
const accountsAliasRecoveryListeners = new Set<(gen: number) => void>();

export function notifyAccountsAliasesRecovered(): number {
  accountsAliasRecoveryGen += 1;
  const gen = accountsAliasRecoveryGen;
  for (const listener of [...accountsAliasRecoveryListeners]) {
    try {
      listener(gen);
    } catch {
      // Ignore individual listener failures so remaining observers still receive the recovery pulse.
    }
  }
  return gen;
}

export function subscribeAccountsAliasesRecovered(listener: (gen: number) => void): () => void {
  accountsAliasRecoveryListeners.add(listener);
  return () => {
    accountsAliasRecoveryListeners.delete(listener);
  };
}

export function useManagedAgyAgent(hostId: string, agentId: string): {
  managed: boolean;
  status: string | null | undefined;
} {
  const agent = useAgent(agentId, (entry) => ({
    provider: entry.provider,
    status: entry.status,
    archivedAt: (entry as { archivedAt?: string | null }).archivedAt ?? null,
  }));

  const directAgy = Boolean(agent && !agent.archivedAt && isAgy(agent.provider));
  const knownNonAgy = Boolean(agent && isKnownNonAgyProvider(agent.provider));
  const needAliases = Boolean(agent && !agent.archivedAt && !directAgy && !knownNonAgy);
  const accountsQuery = useAccounts(hostId, needAliases);
  const aliases = accountsQuery.data?.providers ?? [];
  const aliasesLoaded = accountsQuery.data !== undefined;
  const waitingForAliases = needAliases && !aliasesLoaded;
  const accountsFetching = Boolean(accountsQuery.isFetching);
  const accountsError = Boolean(accountsQuery.isError || accountsQuery.error);
  const accountsDataUpdatedAt = accountsQuery.dataUpdatedAt ?? 0;
  const accountsErrorUpdatedAt = accountsQuery.errorUpdatedAt ?? 0;
  const refetchAccounts = accountsQuery.refetch;

  const wasWaitingRef = useRef(waitingForAliases);
  const pendingRecoveryGenRef = useRef(accountsAliasRecoveryGen);
  const consumedRecoveryGenRef = useRef(accountsAliasRecoveryGen);
  if (!waitingForAliases || !wasWaitingRef.current) {
    pendingRecoveryGenRef.current = accountsAliasRecoveryGen;
    consumedRecoveryGenRef.current = accountsAliasRecoveryGen;
  }
  wasWaitingRef.current = waitingForAliases;

  const isFetchingRef = useRef(accountsFetching);
  isFetchingRef.current = accountsFetching;
  const refetchRef = useRef(refetchAccounts);
  refetchRef.current = refetchAccounts;

  useEffect(() => {
    if (!waitingForAliases) return;
    const handleRecovered = (gen: number) => {
      if (gen > pendingRecoveryGenRef.current) {
        pendingRecoveryGenRef.current = gen;
      }
      if (!isFetchingRef.current && consumedRecoveryGenRef.current < pendingRecoveryGenRef.current) {
        consumedRecoveryGenRef.current = pendingRecoveryGenRef.current;
        if (typeof refetchRef.current === "function") {
          void refetchRef.current({ cancelRefetch: false });
        }
      }
    };
    const unsubscribe = subscribeAccountsAliasesRecovered(handleRecovered);
    if (accountsAliasRecoveryGen > pendingRecoveryGenRef.current) {
      handleRecovered(accountsAliasRecoveryGen);
    }
    return unsubscribe;
  }, [waitingForAliases]);

  useEffect(() => {
    if (!waitingForAliases || accountsFetching) return;
    if (consumedRecoveryGenRef.current >= pendingRecoveryGenRef.current) return;
    consumedRecoveryGenRef.current = pendingRecoveryGenRef.current;
    if (typeof refetchRef.current === "function") {
      void refetchRef.current({ cancelRefetch: false });
    }
  }, [waitingForAliases, accountsFetching, accountsDataUpdatedAt, accountsErrorUpdatedAt, refetchAccounts]);

  useEffect(() => {
    if (!waitingForAliases || !accountsError || accountsFetching) return;
    if (typeof setTimeout !== "function") return;
    const timer = setTimeout(() => {
      if (typeof refetchRef.current === "function") {
        void refetchRef.current({ cancelRefetch: false });
      }
    }, 10_000);
    return () => {
      if (typeof clearTimeout === "function") clearTimeout(timer);
    };
  }, [hostId, waitingForAliases, accountsError, accountsFetching, accountsErrorUpdatedAt]);

  const managed = isManagedAgyAgent(agent, { aliases, aliasesLoaded });

  return { managed, status: agent?.status };
}

/* ─────────────────────────── Shared query & formatting ─────────────────────────── */

export function subagentsQueryKey(hostId: string, agentId: string) {
  return ["kit-agy-subagents", hostId, agentId] as const;
}

/**
 * Strips leading RPC transport wrapper prefixes (`Request failed: `) and trailing protocol
 * diagnostics (`requestType=... code=...`) from error values before showing them in UI notices.
 */
export function formatRpcError(error: unknown, fallback = ""): string {
  const raw =
    typeof error === "string"
      ? error
      : error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string"
        ? (error as { message: string }).message
        : error != null
          ? String(error)
          : "";
  const cleaned = raw
    .replace(/^\s*Request failed:\s*/i, "")
    .replace(/(?:^|\s+)(?:requestType=[\w.-]+(?:\s+code=[\w.-]+)?|code=[\w.-]+)\s*$/i, "")
    .trim();
  return cleaned || fallback || raw.trim();
}

export function subagentListRefetchInterval({
  agentStatus,
  interactive,
  hasData,
  anyRunning,
  dataStatus,
  hasError = false,
}: {
  agentStatus: string | null | undefined;
  interactive: boolean;
  hasData: boolean;
  anyRunning: boolean;
  dataStatus?: SubagentListStatus | null;
  hasError?: boolean;
  itemCount?: number | null;
}): number | false {
  if (dataStatus === "unavailable" || dataStatus === "unsupported") return false;
  if (hasError && !hasData) return interactive ? 15_000 : 30_000;
  if (!anyRunning && agentStatus === "closed" && hasData) return false;
  if (!interactive && !anyRunning && agentStatus !== "running") return false;
  if (interactive || agentStatus === "running" || anyRunning) return 3_000;
  return false;
}

export interface TraceReadWindow {
  maxEntries: number;
  maxBytes: number;
  fullToolOutput: boolean;
}

const BASE_MAX_ENTRIES = MAX_SUBAGENT_ENTRIES ?? 120;
const FULL_MAX_ENTRIES = MAX_SUBAGENT_FULL_ENTRIES ?? 2_000;
const BASE_MAX_BYTES = DEFAULT_SUBAGENT_TAIL_BYTES ?? 512 * 1024;
const FULL_MAX_BYTES = MAX_SUBAGENT_READ_BYTES ?? 16 * 1024 * 1024;
const EARLIER_ENTRY_STEPS = [BASE_MAX_ENTRIES, 360, 840, FULL_MAX_ENTRIES] as const;
const EARLIER_BYTE_STEPS = [BASE_MAX_BYTES, 4 * 1024 * 1024, FULL_MAX_BYTES] as const;

export const DEFAULT_TRACE_WINDOW: TraceReadWindow = {
  maxEntries: BASE_MAX_ENTRIES,
  maxBytes: BASE_MAX_BYTES,
  fullToolOutput: false,
};

export const FULL_TRACE_WINDOW: TraceReadWindow = {
  maxEntries: FULL_MAX_ENTRIES,
  maxBytes: FULL_MAX_BYTES,
  fullToolOutput: true,
};

export function isDefaultTraceWindow(traceWindow: TraceReadWindow): boolean {
  return (
    traceWindow.maxEntries === BASE_MAX_ENTRIES &&
    traceWindow.maxBytes === BASE_MAX_BYTES &&
    !traceWindow.fullToolOutput
  );
}

function isMaxTraceWindow(traceWindow: TraceReadWindow): boolean {
  return traceWindow.maxEntries >= FULL_MAX_ENTRIES && traceWindow.maxBytes >= FULL_MAX_BYTES;
}

export function nextEarlierTraceWindow(current: TraceReadWindow): TraceReadWindow {
  const nextEntries = EARLIER_ENTRY_STEPS.find((step) => step > current.maxEntries) ?? FULL_MAX_ENTRIES;
  const nextBytes = EARLIER_BYTE_STEPS.find((step) => step > current.maxBytes) ?? FULL_MAX_BYTES;
  return {
    maxEntries: nextEntries,
    maxBytes: nextBytes,
    fullToolOutput: current.fullToolOutput,
  };
}

export function buildReadSubagentInput(
  agentId: string,
  childConversationId: string,
  traceWindow: TraceReadWindow,
): {
  agentId: string;
  childConversationId: string;
  maxEntries?: number;
  maxBytes?: number;
  fullToolOutput?: boolean;
} {
  if (isDefaultTraceWindow(traceWindow)) {
    return { agentId, childConversationId };
  }
  const input: {
    agentId: string;
    childConversationId: string;
    maxEntries?: number;
    maxBytes?: number;
    fullToolOutput?: boolean;
  } = { agentId, childConversationId };
  if (traceWindow.maxEntries > BASE_MAX_ENTRIES) input.maxEntries = traceWindow.maxEntries;
  if (traceWindow.maxBytes > BASE_MAX_BYTES) input.maxBytes = traceWindow.maxBytes;
  if (traceWindow.fullToolOutput) input.fullToolOutput = true;
  return input;
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024) {
    const mib = bytes / (1024 * 1024);
    return `${mib.toFixed(1).replace(/\.0$/, "")} MiB`;
  }
  if (bytes >= 1024) {
    const kib = bytes / 1024;
    return `${kib >= 100 ? Math.round(kib) : kib.toFixed(1).replace(/\.0$/, "")} KiB`;
  }
  return `${Math.round(bytes)} B`;
}

export function subagentDetailRefetchInterval({
  agentStatus,
  subagentStatus,
  hasData,
  expandedWindow = false,
}: {
  agentStatus: string | null | undefined;
  subagentStatus: SubagentStatus;
  hasData: boolean;
  expandedWindow?: boolean;
}): number | false {
  if (subagentStatus !== "running") return false;
  if (agentStatus === "closed" && hasData) return false;
  return expandedWindow ? 5_000 : 3_000;
}

interface SubagentsSignalState {
  signalGen: number;
  completedGen: number;
  scheduledGen: number;
  sawRunning: boolean;
}

const subagentsSignalStates = new Map<string, SubagentsSignalState>();

function subagentsSessionKey(hostId: string, agentId: string): string {
  return `${hostId}:${agentId}`;
}

function getSubagentsSignalState(sessionKey: string): SubagentsSignalState {
  let state = subagentsSignalStates.get(sessionKey);
  if (state) {
    subagentsSignalStates.delete(sessionKey);
    subagentsSignalStates.set(sessionKey, state);
    return state;
  }
  state = { signalGen: 0, completedGen: 0, scheduledGen: 0, sawRunning: false };
  subagentsSignalStates.set(sessionKey, state);
  if (subagentsSignalStates.size > 200) {
    const oldest = subagentsSignalStates.keys().next().value;
    if (oldest !== undefined) subagentsSignalStates.delete(oldest);
  }
  return state;
}

export function notifySubagentsSignal(hostId: string, agentId: string): number {
  const state = getSubagentsSignalState(subagentsSessionKey(hostId, agentId));
  state.signalGen += 1;
  return state.signalGen;
}

export function useSubagentsList(
  hostId: string,
  agentId: string,
  interactive = false,
  enabled = true,
) {
  const agentStatus = useAgent(agentId, (agent) => agent.status);
  const fetchList = useRpc(listSubagents);
  const sessionKey = subagentsSessionKey(hostId, agentId);
  const query = useQuery({
    queryKey: subagentsQueryKey(hostId, agentId),
    queryFn: async (context) => {
      const state = getSubagentsSignalState(sessionKey);
      const startedGen = state.signalGen;
      if (startedGen > state.scheduledGen) {
        state.scheduledGen = startedGen;
      }
      try {
        return await fetchList({ agentId });
      } finally {
        if (!context?.signal?.aborted && startedGen > state.completedGen) {
          state.completedGen = startedGen;
        }
      }
    },
    enabled,
    staleTime: 1_500,
    refetchInterval: (q) => {
      const data = q.state.data;
      const items = data?.items;
      const anyRunning = items?.some((entry) => entry.status === "running") ?? false;
      return subagentListRefetchInterval({
        agentStatus,
        interactive,
        hasData: !!data,
        anyRunning,
        dataStatus: data?.status,
        hasError: q.state.status === "error" || !!q.state.error,
        itemCount: items?.length,
      });
    },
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
    const state = getSubagentsSignalState(sessionKey);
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
      const nextGen = notifySubagentsSignal(hostId, agentId);
      if (!isFetchingRef.current && typeof refetch === "function" && state.scheduledGen < nextGen) {
        state.scheduledGen = nextGen;
        void refetch({ cancelRefetch: false });
      }
    }
  }, [enabled, hostId, agentId, sessionKey, agentStatus, refetch]);

  useEffect(() => {
    if (!enabled || isFetching || typeof refetch !== "function") return;
    const state = subagentsSignalStates.get(sessionKey);
    if (!state) return;
    if (state.completedGen < state.signalGen && state.scheduledGen < state.signalGen) {
      state.scheduledGen = state.signalGen;
      void refetch({ cancelRefetch: false });
    }
  }, [enabled, sessionKey, isFetching, dataUpdatedAt, errorUpdatedAt, refetch]);

  return query;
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

function shortenPathToken(rawPath: string, maxPathChars: number): string {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length <= maxPathChars) return trimmed;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed;
  const sep = trimmed.includes("\\") && !trimmed.includes("/") ? "\\" : "/";
  const segments = trimmed.split(/[/\\]+/).filter(Boolean);
  if (segments.length <= 2) return trimmed;

  const maxKeep = Math.min(3, segments.length - 1);
  if (maxKeep >= 3) {
    const three = `…${sep}${segments.slice(-3).join(sep)}`;
    if (three.length <= maxPathChars) return three;
  }
  return `…${sep}${segments.slice(-2).join(sep)}`;
}

/**
 * Formats tool call summaries for collapsed single-line display by shortening deep file paths
 * while preserving trailing parent directory, filename, and line-range suffix.
 */
export function compactToolSummary(summary: string | null | undefined, maxPathChars = 44): string {
  if (!summary) return "";
  const trimmed = summary.trim();
  if (!trimmed) return "";

  const standalone = /^(.*?)(\s+\(L\d+(?:-\d+)?\))?$/.exec(trimmed);
  const candidate = standalone?.[1]?.trim() ?? "";
  const lineSuffix = standalone?.[2] ?? "";
  const looksLikeStandalonePath =
    candidate.length > 0 &&
    !/\s/.test(candidate) &&
    !/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate) &&
    (/^[/~]/.test(candidate) || /^[A-Za-z]:[\\/]/.test(candidate) || (candidate.match(/[/\\]/g)?.length ?? 0) >= 2);

  if (looksLikeStandalonePath) {
    return `${shortenPathToken(candidate, maxPathChars)}${lineSuffix}`;
  }

  return trimmed.replace(/(^|[\s"'`(=])(\/(?:[^\s"'`()[\]]+\/){2,}[^\s"'`()[\]]+)/g, (full, prefix: string, pathToken: string) => {
    if (prefix === "" && /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return full;
    return `${prefix}${shortenPathToken(pathToken, maxPathChars)}`;
  });
}

/* ─────────────────────────── Declarative On-Demand Composer Pill ─────────────────────────── */

export function SubagentComposerPill({
  theme,
  host,
  agentId,
  openPopover,
  client,
}: PluginComposerPillItemProps & {
  client?: Pick<PluginClientContext, "workspaceLayout">;
}) {
  const { t } = useTranslation(messages);
  const { managed } = useManagedAgyAgent(host.id, agentId);
  const query = useSubagentsList(host.id, agentId, false, managed);
  const data = query.data;
  const items = data?.items;
  const accentColor = theme.colors.accent;

  const renderRunningIcon = useCallback(
    ({ size }: PluginIconProps) => <Icon name="GitFork" size={size} color={accentColor} />,
    [accentColor],
  );

  const renderPopover = useCallback(
    (popoverProps: PluginComposerPillPopoverProps) => <SubagentPopover {...popoverProps} client={client} />,
    [client],
  );

  if (
    !managed ||
    !data ||
    data.status === "unavailable" ||
    data.status === "unsupported" ||
    !items ||
    items.length === 0
  ) {
    return null;
  }

  const total = items.length;
  const running = items.filter((item) => item.status === "running").length;
  const label =
    running > 0
      ? t("subagentsRunning", { running, total })
      : t("subagentsTotal", { total });

  return (
    <ComposerPill
      icon={running > 0 ? renderRunningIcon : "GitFork"}
      label={label}
      onPress={() => openPopover(client ? renderPopover : SubagentPopover)}
    />
  );
}

/* ─────────────────────────── Composer Pill Popover ─────────────────────────── */

export type SubagentPopoverProps = (PluginComposerPillPopoverProps | PluginButtonContentProps) & {
  client?: Pick<PluginClientContext, "workspaceLayout">;
  report?: (running: number, total: number) => void;
};

export function SubagentPopover(props: SubagentPopoverProps) {
  if ("context" in props && props.context !== undefined && props.context !== "agent") {
    return null;
  }
  const agentId = "agentId" in props ? props.agentId : undefined;
  if (!agentId) return null;
  return (
    <SubagentPopoverBody
      theme={props.theme}
      host={props.host}
      layout={props.layout}
      close={props.close}
      agentId={agentId}
      workspaceId={props.workspaceId}
      client={props.client}
      report={props.report}
    />
  );
}

function SubagentPopoverBody({
  theme,
  host,
  layout,
  agentId,
  workspaceId,
  client,
  close,
  report,
}: PluginHostProps & {
  agentId: string;
  workspaceId: string;
  client?: Pick<PluginClientContext, "workspaceLayout">;
  close(): void;
  report?: (running: number, total: number) => void;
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
    if (data?.items && report) report(running, data.items.length);
  }, [data?.items, running, report]);

  function inspect(childId: string | null, placement?: PluginTabPlacement) {
    const opened = openSubagentInspector({
      client,
      agentId,
      workspaceId,
      childConversationId: childId,
      placement,
    });
    if (opened) {
      close();
    } else {
      setLocalModalChild(childId);
    }
  }

  const canOpenPanel = !!(client && workspaceId);
  const hasError = !!query.error;
  const errorMessage = query.error ? formatRpcError(query.error, t("subagentLoadError")) : null;
  const showOpenActions = !hasError && data?.status !== "unsupported" && data?.status !== "unavailable";
  const errorNotice = errorMessage ? (
    <Notice
      theme={theme}
      tone="danger"
      body={errorMessage}
      action={
        <Button
          theme={theme}
          size="sm"
          variant="secondary"
          icon="RefreshCw"
          label={t("subagentRetry")}
          busy={query.isFetching}
          onPress={() => void query.refetch()}
        />
      }
    />
  ) : null;

  return (
    <PopoverShell
      theme={theme}
      compact={layout.compact}
      width={392}
      minWidth={320}
      maxWidth={412}
      gap={space.md}
    >
      <View style={{ gap: space.sm, minWidth: 0, flexShrink: 0 }}>
        <PanelHeader
          theme={theme}
          icon="GitFork"
          tone={running > 0 ? "accent" : "neutral"}
          title={t("subagents")}
          subtitle={items.length > 0 ? t("subagentSummaryLine", { total: items.length, running, completed }) : null}
          trailing={
            <IconButton
              theme={theme}
              icon="RefreshCw"
              label={t("refresh")}
              busy={query.isFetching}
              onPress={() => void query.refetch()}
              size={30}
            />
          }
        />

        {showOpenActions ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.xs + 2, minWidth: 0 }}>
            {canOpenPanel ? (
              <>
                <Button
                  theme={theme}
                  size="sm"
                  variant="primary"
                  icon="Columns2"
                  label={t("subagentOpenBeside")}
                  onPress={() => inspect(null, { type: "beside" })}
                />
                <Button
                  theme={theme}
                  size="sm"
                  variant="secondary"
                  icon="AppWindow"
                  label={t("subagentOpenTab")}
                  onPress={() => inspect(null, { type: "focused" })}
                />
                <Button
                  theme={theme}
                  size="sm"
                  variant="secondary"
                  icon="PanelRightOpen"
                  label={t("subagentOpenDrawer")}
                  onPress={() => inspect(null, { type: "explorer" })}
                />
              </>
            ) : (
              <Button
                theme={theme}
                size="sm"
                variant="secondary"
                icon="Maximize2"
                label={t("subagentOpenPanel")}
                onPress={() => inspect(null)}
              />
            )}
          </View>
        ) : null}
      </View>

      {query.isPending ? (
        <View style={{ gap: space.sm, paddingVertical: space.xs, flexShrink: 0 }}>
          <Skeleton theme={theme} height={48} />
          <Skeleton theme={theme} height={48} />
        </View>
      ) : hasError && items.length === 0 ? (
        <View style={{ paddingTop: space.xs, paddingBottom: space.xs, flexShrink: 0 }}>
          {errorNotice}
        </View>
      ) : (
        <>
          {errorNotice ? <View style={{ flexShrink: 0 }}>{errorNotice}</View> : null}
          {data?.status === "unsupported" ? (
            <View style={{ paddingTop: space.xs, paddingBottom: space.xs, flexShrink: 0 }}>
              <EmptyState theme={theme} compact icon="ServerOff" title={t("subagentUnsupported")} />
            </View>
          ) : data?.status === "unavailable" ? (
            <View style={{ paddingTop: space.xs, paddingBottom: space.xs, flexShrink: 0 }}>
              <EmptyState theme={theme} compact icon="Info" title={t("subagentUnavailable")} />
            </View>
          ) : data?.status === "waiting" ? (
            <View style={{ paddingTop: space.xs, paddingBottom: space.xs, flexShrink: 0 }}>
              <EmptyState theme={theme} compact icon="Clock" title={t("subagentWaiting")} />
            </View>
          ) : items.length === 0 ? (
            <View style={{ paddingTop: space.xs, paddingBottom: space.xs, flexShrink: 0 }}>
              <EmptyState theme={theme} compact icon="GitFork" title={t("subagentNoItems")} />
            </View>
          ) : (
            <View style={{ gap: 7 }}>
              {items.map((item) => {
                const tone = subagentTone(item.status);
                const isRunning = item.status === "running";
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
                    onPress={() => inspect(item.conversationId, { type: "beside" })}
                    style={({ hovered, pressed }: PressState) => [
                      {
                        marginLeft: Math.min(20, (item.depth - 1) * 10),
                        paddingHorizontal: 12,
                        paddingVertical: 10,
                        borderRadius: radius.md,
                        borderWidth: isRunning ? 1 : 0,
                        borderColor: isRunning ? k.tone("accent").line : "transparent",
                        backgroundColor: pressed
                          ? k.c.press
                          : hovered
                            ? k.c.hover
                            : isRunning
                              ? k.tone("accent").soft
                              : k.c.inset,
                        gap: 4,
                        minWidth: 0,
                      },
                      motion(),
                    ]}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 7, minWidth: 0 }}>
                      <Dot theme={theme} tone={tone} size={7} ring={isRunning} />
                      <Text numberOfLines={1} style={[font.label, { flex: 1, minWidth: 0, flexShrink: 1, color: k.c.fg }]}>
                        {item.role}
                      </Text>
                      {item.depth > 1 ? <Badge theme={theme} size="xs" variant="outline" label={`L${item.depth}`} /> : null}
                      <Badge theme={theme} size="xs" tone={tone} label={t(statusMessageKey(item.status))} />
                    </View>
                    <Text numberOfLines={1} style={[font.caption, tabular, { minWidth: 0, flexShrink: 1, color: k.c.muted }]}>
                      {metaParts.join(" · ")}
                    </Text>
                    {preview ? (
                      <Text numberOfLines={1} style={[font.small, { minWidth: 0, flexShrink: 1, color: k.c.muted }]}>
                        {preview}
                      </Text>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          )}
        </>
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
          workspaceId={workspaceId}
          onOpenPanel={
            canOpenPanel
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
    </PopoverShell>
  );
}

/* ─────────────────────────── Shared Subagent List & Switcher ─────────────────────────── */

function SubagentListView({
  theme,
  items,
  selectedId,
  isPending,
  status,
  error,
  onRetry,
  onSelect,
}: {
  theme: PluginTheme;
  items: readonly SubagentSummary[];
  selectedId: string | null;
  isPending: boolean;
  status: SubagentListStatus | undefined;
  error: Error | null;
  onRetry?: () => void;
  onSelect(conversationId: string): void;
}) {
  const { t } = useTranslation(messages);
  const k = kit(theme);

  if (error) {
    return (
      <View style={{ padding: 12 }}>
        <Notice
          theme={theme}
          tone="danger"
          body={formatRpcError(error, t("subagentLoadError"))}
          action={
            onRetry ? (
              <Button theme={theme} size="sm" variant="secondary" icon="RefreshCw" label={t("subagentRetry")} onPress={onRetry} />
            ) : undefined
          }
        />
      </View>
    );
  }

  if (isPending) {
    return (
      <View style={{ padding: 12, gap: 8 }}>
        <Skeleton theme={theme} height={46} />
        <Skeleton theme={theme} height={46} />
        <Skeleton theme={theme} height={46} />
      </View>
    );
  }

  if (items.length === 0) {
    return (
      <View style={{ paddingTop: space.xs, paddingBottom: space.md, flexShrink: 0 }}>
        <EmptyState
          theme={theme}
          compact
          icon={
            status === "unsupported"
              ? "ServerOff"
              : status === "unavailable"
                ? "Info"
                : status === "waiting"
                  ? "Clock"
                  : "GitFork"
          }
          title={
            status === "unsupported"
              ? t("subagentUnsupported")
              : status === "unavailable"
                ? t("subagentUnavailable")
                : status === "waiting"
                  ? t("subagentWaiting")
                  : t("subagentNoItems")
          }
        />
      </View>
    );
  }

  return (
    <ScrollView style={{ flex: 1, minWidth: 0 }} contentContainerStyle={{ padding: 8, gap: 4 }}>
      {items.map((entry) => {
        const selected = selectedId === entry.conversationId;
        const tone = subagentTone(entry.status);
        return (
          <Pressable
            key={entry.conversationId}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            accessibilityLabel={`${entry.role}, ${t(statusMessageKey(entry.status))}`}
            onPress={() => onSelect(entry.conversationId)}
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
                minWidth: 0,
              },
              motion(),
            ]}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
              <Dot theme={theme} tone={tone} size={7} ring={entry.status === "running"} />
              <Text
                numberOfLines={1}
                style={[font.small, { flex: 1, minWidth: 0, flexShrink: 1, fontWeight: selected ? "600" : "500", color: k.c.fg }]}
              >
                {entry.role}
              </Text>
              {entry.depth > 1 ? <Badge theme={theme} size="xs" variant="outline" label={`L${entry.depth}`} /> : null}
              <Badge theme={theme} size="xs" tone={tone} label={t(statusMessageKey(entry.status))} />
            </View>
            <Text numberOfLines={1} style={[font.caption, tabular, { minWidth: 0, flexShrink: 1, color: k.c.muted }]}>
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
  );
}

function buildSelectOptions(
  items: readonly SubagentSummary[],
  formatStatus: (status: SubagentStatus) => string,
  formatSteps: (count: number) => string,
) {
  return items.map((entry) => ({
    value: entry.conversationId,
    label: entry.depth > 1 ? `${"↳ ".repeat(Math.min(3, entry.depth - 1))}${entry.role}` : entry.role,
    description: [
      formatStatus(entry.status),
      shortModelName(entry.model),
      formatSteps(entry.stepCount),
    ]
      .filter(Boolean)
      .join(" · "),
  }));
}

/* ─────────────────────────── Native AgentPanel (Wide & Narrow) ─────────────────────────── */

const subagentTabStateSchema = z.object({
  selectedId: z.string().nullable(),
});
const DEFAULT_TAB_STATE = { selectedId: null };

export function SubagentsPanel(props: PluginAgentPanelProps<SubagentPanelParams>) {
  return (
    <SubagentsPanelInner
      key={JSON.stringify([props.host.id, props.workspaceId, props.params.agentId])}
      {...props}
    />
  );
}

function SubagentsPanelInner({ theme, host, params, revision, tab }: PluginAgentPanelProps<SubagentPanelParams>) {
  const agentId = params.agentId;
  const paramChildId = params.childId ?? null;
  const { setTitle } = tab;
  const { t } = useTranslation(messages);
  const k = kit(theme);
  const [panelWidth, setPanelWidth] = useState(0);
  const [tabState, setTabState] = useTabState(tab, subagentTabStateSchema, DEFAULT_TAB_STATE);
  const [selectedId, setSelectedId] = useState<string | null>(() => paramChildId ?? tabState.selectedId);
  const [showList, setShowList] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const lastAppliedRef = useRef<{ revision: number; childId: string | null }>({
    revision,
    childId: paramChildId,
  });

  useEffect(() => {
    if (paramChildId && paramChildId !== tabState.selectedId) {
      setTabState({ selectedId: paramChildId });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const prev = lastAppliedRef.current;
    if (revision === prev.revision && paramChildId === prev.childId) return;
    lastAppliedRef.current = { revision, childId: paramChildId };
    if (paramChildId) {
      setSelectedId(paramChildId);
      setTabState({ selectedId: paramChildId });
      setShowList(false);
    }
  }, [paramChildId, revision, setTabState]);

  useEffect(() => {
    if (tabState.selectedId && !selectedId) {
      setSelectedId(tabState.selectedId);
    }
  }, [tabState.selectedId, selectedId]);

  const listQuery = useSubagentsList(host.id, agentId, true);
  const items = listQuery.data?.items ?? [];
  const running = items.filter((item) => item.status === "running").length;
  const completed = items.filter((item) => item.status === "completed").length;

  const split = panelWidth >= 680;
  const activeItem = items.find((item) => item.conversationId === selectedId) ?? items[0] ?? null;
  const nextTabTitle = activeItem ? `${t("subagents")} · ${activeItem.role}` : null;

  useEffect(() => {
    setTitle(nextTabTitle);
  }, [setTitle, nextTabTitle]);

  function selectChild(nextId: string) {
    setSelectedId(nextId);
    setTabState({ selectedId: nextId });
    setShowList(false);
  }

  function handleRefreshAll() {
    void listQuery.refetch();
    setRefreshNonce((n) => n + 1);
  }

  return (
    <View
      onLayout={(event) => {
        const nextWidth = Math.round(event.nativeEvent.layout.width);
        if (nextWidth > 0 && nextWidth !== panelWidth) {
          setPanelWidth(nextWidth);
        }
      }}
      style={{
        flex: 1,
        width: "100%",
        minWidth: 0,
        minHeight: 0,
        flexDirection: split ? "row" : "column",
        backgroundColor: theme.colors.surface0,
      }}
    >
      {split ? (
        <>
          <View
            style={{
              width: 268,
              minHeight: 0,
              borderRightWidth: 1,
              borderColor: k.c.lineSoft,
              backgroundColor: k.c.well,
            }}
          >
            <View
              style={{
                paddingHorizontal: 12,
                paddingVertical: 10,
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                minWidth: 0,
              }}
            >
              <Text numberOfLines={1} style={[font.caption, tabular, { flex: 1, minWidth: 0, flexShrink: 1, color: k.c.muted }]}>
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
            <SubagentListView
              theme={theme}
              items={items}
              selectedId={activeItem?.conversationId ?? null}
              isPending={listQuery.isPending}
              status={listQuery.data?.status}
              error={listQuery.error}
              onRetry={() => void listQuery.refetch()}
              onSelect={selectChild}
            />
          </View>

          <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
            {activeItem ? (
              <SubagentDetailPane
                key={activeItem.conversationId}
                theme={theme}
                hostId={host.id}
                agentId={agentId}
                summary={activeItem}
              />
            ) : (
              <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
                <EmptyState theme={theme} icon="MousePointerClick" title={t("subagentSelectHint")} />
              </View>
            )}
          </View>
        </>
      ) : activeItem && !showList ? (
        <View style={{ flex: 1, width: "100%", minWidth: 0, minHeight: 0 }}>
          <View
            style={{
              paddingHorizontal: 12,
              paddingVertical: 8,
              flexDirection: "row",
              flexWrap: "wrap",
              alignItems: "center",
              gap: 6,
              minWidth: 0,
              backgroundColor: k.c.well,
            }}
          >
            {items.length > 1 ? (
              <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 140, minWidth: 0, maxWidth: "100%" }}>
                <Select
                  title={t("subagents")}
                  icon="GitFork"
                  value={activeItem.conversationId}
                  options={buildSelectOptions(
                    items,
                    (status) => t(statusMessageKey(status)),
                    (count) => t("subagentSteps", { count }),
                  )}
                  onValueChange={({ value }) => selectChild(value)}
                />
              </View>
            ) : (
              <Text numberOfLines={1} style={[font.caption, tabular, { flex: 1, minWidth: 0, flexShrink: 1, color: k.c.muted }]}>
                {t("subagentSummaryLine", { total: items.length, running, completed })}
              </Text>
            )}
            <Button
              theme={theme}
              size="sm"
              variant="ghost"
              icon="List"
              label={t("subagentAllList")}
              onPress={() => setShowList(true)}
            />
            <IconButton
              theme={theme}
              icon="RefreshCw"
              label={t("refresh")}
              busy={listQuery.isFetching}
              onPress={handleRefreshAll}
              size={28}
            />
          </View>
          <Divider theme={theme} />
          <SubagentDetailPane
            key={activeItem.conversationId}
            theme={theme}
            hostId={host.id}
            agentId={agentId}
            summary={activeItem}
            compact
            hideRefresh
            refreshNonce={refreshNonce}
          />
        </View>
      ) : (
        <View style={{ flex: 1, width: "100%", minWidth: 0, minHeight: 0 }}>
          <View
            style={{
              paddingHorizontal: 12,
              paddingVertical: 10,
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              minWidth: 0,
              backgroundColor: k.c.well,
            }}
          >
            <Text numberOfLines={1} style={[font.caption, tabular, { flex: 1, minWidth: 0, flexShrink: 1, color: k.c.muted }]}>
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
          <SubagentListView
            theme={theme}
            items={items}
            selectedId={activeItem?.conversationId ?? null}
            isPending={listQuery.isPending}
            status={listQuery.data?.status}
            error={listQuery.error}
            onRetry={() => void listQuery.refetch()}
            onSelect={selectChild}
          />
        </View>
      )}
    </View>
  );
}

/* ─────────────────────────── Fallback Single-Column Inspector Modal ─────────────────────────── */

export function SubagentInspectorModal({
  open,
  onOpenChange,
  theme,
  host,
  layout,
  agentId,
  workspaceId,
  onOpenPanel,
  initialChildId,
}: PluginHostProps & {
  open: boolean;
  onOpenChange(open: boolean): void;
  agentId: string;
  workspaceId?: string | null;
  onOpenPanel?: (childId: string | null) => boolean | void;
  initialChildId: string | null;
}) {
  const { t } = useTranslation(messages);
  const k = kit(theme);
  const { height: winHeight } = useWindowDimensions();
  const [selectedId, setSelectedId] = useState<string | null>(initialChildId);
  const [showList, setShowList] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);

  useEffect(() => {
    if (initialChildId) {
      setSelectedId(initialChildId);
      setShowList(false);
    }
  }, [initialChildId]);

  const listQuery = useSubagentsList(host.id, agentId, open);
  const items = listQuery.data?.items ?? [];
  const running = items.filter((item) => item.status === "running").length;
  const completed = items.filter((item) => item.status === "completed").length;

  const activeItem = items.find((item) => item.conversationId === selectedId) ?? items[0] ?? null;
  const bodyMinHeight = layout.compact ? 400 : Math.min(580, Math.max(400, Math.round(winHeight * 0.68)));
  const bodyMaxHeight = layout.compact ? undefined : Math.max(440, Math.round(winHeight * 0.78));

  function handleSelect(nextId: string) {
    setSelectedId(nextId);
    setShowList(false);
  }

  function handleRefreshAll() {
    void listQuery.refetch();
    setRefreshNonce((n) => n + 1);
  }

  function handleOpenInPanel() {
    if (!onOpenPanel) return;
    const opened = onOpenPanel(activeItem?.conversationId ?? null);
    if (opened !== false) onOpenChange(false);
  }

  return (
    <Modal title={t("subagents")} open={open} onOpenChange={onOpenChange}>
      <Modal.Content scrollable={false} style={{ padding: 0, flex: 1, width: "100%", minWidth: 0, backgroundColor: theme.colors.surface0 }}>
        <View
          style={{
            flex: 1,
            width: "100%",
            maxWidth: "100%",
            minWidth: 0,
            minHeight: bodyMinHeight,
            maxHeight: bodyMaxHeight,
            flexDirection: "column",
            backgroundColor: theme.colors.surface0,
          }}
        >
          {activeItem && !showList ? (
            <View style={{ flex: 1, width: "100%", minWidth: 0, minHeight: 0 }}>
              <View
                style={{
                  paddingHorizontal: 12,
                  paddingVertical: 8,
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: 6,
                  minWidth: 0,
                  backgroundColor: k.c.well,
                }}
              >
                {items.length > 1 ? (
                  <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 140, minWidth: 0, maxWidth: "100%" }}>
                    <Select
                      title={t("subagents")}
                      icon="GitFork"
                      value={activeItem.conversationId}
                      options={buildSelectOptions(
                    items,
                    (status) => t(statusMessageKey(status)),
                    (count) => t("subagentSteps", { count }),
                  )}
                      onValueChange={({ value }) => handleSelect(value)}
                    />
                  </View>
                ) : (
                  <View style={{ flex: 1, minWidth: 0 }} />
                )}
                <Button
                  theme={theme}
                  size="sm"
                  variant="ghost"
                  icon="ChevronLeft"
                  label={t("subagentBackToList")}
                  onPress={() => setShowList(true)}
                />
                {workspaceId && onOpenPanel ? (
                  <Button
                    theme={theme}
                    size="sm"
                    variant="secondary"
                    icon="Maximize2"
                    label={t("subagentOpenInPanel")}
                    onPress={handleOpenInPanel}
                  />
                ) : null}
                <IconButton
                  theme={theme}
                  icon="RefreshCw"
                  label={t("refresh")}
                  busy={listQuery.isFetching}
                  onPress={handleRefreshAll}
                  size={28}
                />
              </View>
              <Divider theme={theme} />
              <SubagentDetailPane
                key={activeItem.conversationId}
                theme={theme}
                hostId={host.id}
                agentId={agentId}
                summary={activeItem}
                compact
                hideRefresh
                refreshNonce={refreshNonce}
              />
            </View>
          ) : (
            <View style={{ flex: 1, width: "100%", minWidth: 0, minHeight: 0 }}>
              <View
                style={{
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: 6,
                  minWidth: 0,
                  backgroundColor: k.c.well,
                }}
              >
                <Text numberOfLines={1} style={[font.caption, tabular, { flex: 1, minWidth: 0, flexShrink: 1, color: k.c.muted }]}>
                  {items.length > 0
                    ? t("subagentSummaryLine", { total: items.length, running, completed })
                    : t("subagents")}
                </Text>
                {workspaceId && onOpenPanel ? (
                  <Button
                    theme={theme}
                    size="sm"
                    variant="secondary"
                    icon="Maximize2"
                    label={t("subagentOpenInPanel")}
                    onPress={handleOpenInPanel}
                  />
                ) : null}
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
              <SubagentListView
                theme={theme}
                items={items}
                selectedId={activeItem?.conversationId ?? null}
                isPending={listQuery.isPending}
                status={listQuery.data?.status}
                error={listQuery.error}
                onRetry={() => void listQuery.refetch()}
                onSelect={handleSelect}
              />
            </View>
          )}
        </View>
      </Modal.Content>
    </Modal>
  );
}

/* ─────────────────────────── Detail Timeline Pane ─────────────────────────── */

type WindowAction = "earlier" | "all" | "fullOutput" | "reset";

interface ScopedDetailUiState {
  conversationId: string;
  promptExpanded: boolean;
  traceWindow: TraceReadWindow;
  pendingWindowAction: WindowAction | null;
}

function defaultDetailUiState(conversationId: string): ScopedDetailUiState {
  return {
    conversationId,
    promptExpanded: false,
    traceWindow: DEFAULT_TRACE_WINDOW,
    pendingWindowAction: null,
  };
}

export function SubagentDetailPane({
  theme,
  hostId,
  agentId,
  summary,
  compact = false,
  hideRefresh = false,
  refreshNonce = 0,
}: {
  theme: PluginTheme;
  hostId: string;
  agentId: string;
  summary: SubagentSummary;
  compact?: boolean;
  hideRefresh?: boolean;
  refreshNonce?: number;
}) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const k = kit(theme);
  const agentStatus = useAgent(agentId, (agent) => agent.status);
  const fetchDetail = useRpc(readSubagent);
  const conversationId = summary.conversationId;
  const [uiState, setUiState] = useState<ScopedDetailUiState>(() => defaultDetailUiState(conversationId));

  // Synchronously derive per-conversation state on the very first render so changing
  // `summary.conversationId` without remounting never fires an expanded RPC for the new child.
  const activeUi = uiState.conversationId === conversationId ? uiState : defaultDetailUiState(conversationId);
  const { promptExpanded, traceWindow, pendingWindowAction } = activeUi;

  useEffect(() => {
    setUiState((prev) => (prev.conversationId === conversationId ? prev : defaultDetailUiState(conversationId)));
  }, [conversationId]);

  const expandedWindow = !isDefaultTraceWindow(traceWindow);
  const detailQuery = useQuery({
    queryKey: [
      "kit-agy-subagent-detail",
      hostId,
      agentId,
      conversationId,
      summary.status,
      summary.stepCount,
      summary.toolCallCount,
      traceWindow.maxEntries,
      traceWindow.maxBytes,
      traceWindow.fullToolOutput,
    ],
    queryFn: () => fetchDetail(buildReadSubagentInput(agentId, conversationId, traceWindow)),
    placeholderData: (previous) =>
      previous?.summary.conversationId === conversationId ? previous : undefined,
    staleTime: 1_000,
    refetchInterval: (query) => {
      const currentStatus = query.state.data?.summary.status ?? summary.status;
      return subagentDetailRefetchInterval({
        agentStatus,
        subagentStatus: currentStatus,
        hasData: !!query.state.data,
        expandedWindow,
      });
    },
  });

  useEffect(() => {
    if (!detailQuery.isFetching) {
      setUiState((prev) => {
        if (prev.conversationId !== conversationId) return defaultDetailUiState(conversationId);
        if (prev.pendingWindowAction === null) return prev;
        return { ...prev, pendingWindowAction: null };
      });
    }
  }, [conversationId, detailQuery.isFetching]);

  const windowBusy = pendingWindowAction !== null && detailQuery.isFetching;
  const fullToolOutputActive =
    traceWindow.fullToolOutput &&
    !detailQuery.isPlaceholderData &&
    !(windowBusy && (pendingWindowAction === "fullOutput" || pendingWindowAction === "all"));

  const { refetch: refetchDetail } = detailQuery;
  const lastRefreshNonceRef = useRef(refreshNonce);
  useEffect(() => {
    if (refreshNonce !== lastRefreshNonceRef.current) {
      lastRefreshNonceRef.current = refreshNonce;
      void refetchDetail();
    }
  }, [refreshNonce, refetchDetail]);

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

  function updateScopedUi(updater: (current: ScopedDetailUiState) => ScopedDetailUiState) {
    setUiState((prev) => {
      const current = prev.conversationId === conversationId ? prev : defaultDetailUiState(conversationId);
      return updater(current);
    });
  }

  function handleTogglePrompt() {
    updateScopedUi((current) => ({ ...current, promptExpanded: !current.promptExpanded }));
  }

  function handleLoadEarlier() {
    if (windowBusy) return;
    updateScopedUi((current) => ({
      ...current,
      pendingWindowAction: "earlier",
      traceWindow: nextEarlierTraceWindow(current.traceWindow),
    }));
  }

  function handleLoadAll() {
    if (windowBusy) return;
    updateScopedUi((current) => ({
      ...current,
      pendingWindowAction: "all",
      traceWindow: FULL_TRACE_WINDOW,
    }));
  }

  function handleLoadFullOutput() {
    if (windowBusy) return;
    updateScopedUi((current) => ({
      ...current,
      pendingWindowAction: "fullOutput",
      traceWindow: current.traceWindow.fullToolOutput ? current.traceWindow : { ...current.traceWindow, fullToolOutput: true },
    }));
  }

  function handleResetWindow() {
    if (windowBusy) return;
    updateScopedUi((current) => ({
      ...current,
      pendingWindowAction: "reset",
      traceWindow: DEFAULT_TRACE_WINDOW,
    }));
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

  const groupCounts = new Map<string, number>();
  const traceEntryKeys = traceEntries.map((entry, idx) => {
    if (entry.stepIndex !== null) {
      const base = `${conversationId}-${entry.kind}-${entry.stepIndex}`;
      const seq = groupCounts.get(base) ?? 0;
      groupCounts.set(base, seq + 1);
      return `${base}-${seq}`;
    }
    return `${conversationId}-${entry.kind}-tail-${traceEntries.length - 1 - idx}`;
  });

  const dedupedCount = Math.max(0, (detail?.entries.length ?? 0) - traceEntries.length);
  const shownCount = traceEntries.length;
  const totalVisibleEntries =
    typeof detail?.totalEntries === "number"
      ? Math.max(shownCount, detail.totalEntries - dedupedCount)
      : undefined;

  const canLoadMore = Boolean(
    detail?.truncated &&
    (detail.canLoadMore === true || (detail.canLoadMore === undefined && !isMaxTraceWindow(traceWindow))),
  );
  const showTruncatedBanner = Boolean(detail?.truncated);
  const showResetWindow = Boolean(detail && (expandedWindow || (detail.truncated && !canLoadMore)));

  const hasByteInfo =
    detail?.byteTruncated === true &&
    typeof detail.loadedBytes === "number" &&
    typeof detail.transcriptBytes === "number" &&
    detail.transcriptBytes > 0;
  const hasEntryInfo =
    detail?.byteTruncated === false &&
    typeof totalVisibleEntries === "number" &&
    totalVisibleEntries > 0;

  let truncatedBannerBody = "";
  if (detail?.truncated) {
    if (canLoadMore) {
      if (hasByteInfo) {
        truncatedBannerBody = t("subagentTruncatedBytes", {
          shown: shownCount,
          loaded: formatByteSize(detail.loadedBytes!),
          totalSize: formatByteSize(detail.transcriptBytes!),
        });
      } else if (hasEntryInfo) {
        truncatedBannerBody = t("subagentTruncatedEntries", {
          shown: shownCount,
          total: totalVisibleEntries!,
        });
      } else {
        truncatedBannerBody = t("subagentTruncated");
      }
    } else if (hasByteInfo) {
      truncatedBannerBody = t("subagentTruncatedCapBytes", {
        shown: shownCount,
        loaded: formatByteSize(detail.loadedBytes!),
        totalSize: formatByteSize(detail.transcriptBytes!),
      });
    } else if (hasEntryInfo) {
      truncatedBannerBody = t("subagentTruncatedCapEntries", {
        shown: shownCount,
        total: totalVisibleEntries!,
      });
    } else {
      truncatedBannerBody = t("subagentTruncatedCapFallback");
    }
  }

  return (
    <ScrollView
      style={{ flex: 1, width: "100%", minWidth: 0 }}
      contentContainerStyle={{ padding: compact ? space.lg : space.xl, gap: space.lg, minWidth: 0 }}
    >
      {/* Header Metadata */}
      <View style={{ gap: space.sm, minWidth: 0 }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space.sm, minWidth: 0 }}>
          <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
            <Text accessibilityRole="header" selectable style={[font.heading, { color: k.c.fg, flexShrink: 1 }]}>
              {liveSummary.role}
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, minWidth: 0 }}>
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
          {!hideRefresh ? (
            <IconButton
              theme={theme}
              icon="RefreshCw"
              label={t("refresh")}
              busy={detailQuery.isFetching}
              onPress={() => void detailQuery.refetch()}
            />
          ) : null}
        </View>
      </View>

      {detailQuery.error ? (
        <Notice theme={theme} tone="danger" body={formatRpcError(detailQuery.error, t("subagentLoadError"))} />
      ) : null}

      {/* Section 1: Task Brief (Prompt) */}
      {promptText ? (
        <Card theme={theme} variant="well" padding={space.lg} style={{ minWidth: 0 }}>
          <SectionTitle
            theme={theme}
            icon="FileText"
            title={t("subagentPrompt")}
            trailing={
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                {longPrompt ? (
                  <Button
                    theme={theme}
                    size="sm"
                    variant="ghost"
                    label={promptExpanded ? t("subagentCollapse") : t("subagentExpand")}
                    onPress={handleTogglePrompt}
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
            style={[font.body, { color: k.c.fg, flexShrink: 1 }]}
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
          style={{ minWidth: 0 }}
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
          <View
            style={{
              padding: space.md,
              borderRadius: radius.md,
              backgroundColor: k.c.bg,
              borderWidth: 1,
              borderColor: k.c.lineSoft,
              minWidth: 0,
            }}
          >
            <Markdown>{latestStreamReply}</Markdown>
          </View>
        </Card>
      ) : null}

      {/* Section 3: Full Execution Trace */}
      <View style={{ gap: space.md, minWidth: 0 }}>
        <SectionTitle
          theme={theme}
          icon="Activity"
          title={t("subagentTrace")}
          meta={detail ? String(traceEntries.length) : null}
          trailing={
            showResetWindow ? (
              <Button
                theme={theme}
                testID="subagent-reset-window"
                size="sm"
                variant="ghost"
                label={t("subagentResetWindow")}
                busy={windowBusy && pendingWindowAction === "reset"}
                disabled={windowBusy}
                onPress={handleResetWindow}
              />
            ) : undefined
          }
        />

        {showTruncatedBanner ? (
          <View
            testID="subagent-trace-truncated-banner"
            accessibilityLiveRegion="polite"
            style={{
              padding: space.md + 2,
              borderRadius: radius.md,
              backgroundColor: k.tone("warning").soft,
              borderWidth: 1,
              borderColor: k.tone("warning").line,
              gap: space.sm + 2,
              minWidth: 0,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space.md, minWidth: 0 }}>
              <View style={{ paddingTop: 2 }}>
                <Icon name="TriangleAlert" size={14} color={k.tone("warning").fg} />
              </View>
              <Text style={[font.small, { flex: 1, minWidth: 0, flexShrink: 1, color: k.c.fg }]}>
                {truncatedBannerBody}
              </Text>
            </View>
            {canLoadMore ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.sm, minWidth: 0 }}>
                <Button
                  theme={theme}
                  testID="subagent-load-earlier"
                  size="sm"
                  variant="secondary"
                  icon="ChevronUp"
                  label={t("subagentLoadEarlier")}
                  busy={windowBusy && pendingWindowAction === "earlier"}
                  disabled={windowBusy}
                  onPress={handleLoadEarlier}
                />
                <Button
                  theme={theme}
                  testID="subagent-load-all"
                  size="sm"
                  variant="primary"
                  icon="List"
                  label={t("subagentLoadAll")}
                  busy={windowBusy && pendingWindowAction === "all"}
                  disabled={windowBusy}
                  onPress={handleLoadAll}
                />
              </View>
            ) : null}
          </View>
        ) : null}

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
          <View style={{ gap: space.sm, minWidth: 0 }}>
            {traceEntries.map((entry, idx) => (
              <TraceEntryRow
                key={traceEntryKeys[idx]}
                theme={theme}
                entry={entry}
                isLatest={idx >= traceEntries.length - 2 && liveSummary.status === "running"}
                fullToolOutput={fullToolOutputActive}
                loadingFullOutput={windowBusy && pendingWindowAction === "fullOutput"}
                windowBusy={windowBusy}
                onLoadFullOutput={handleLoadFullOutput}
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
  fullToolOutput = false,
  loadingFullOutput = false,
  windowBusy = false,
  onLoadFullOutput,
}: {
  theme: PluginTheme;
  entry: SubagentEntry;
  isLatest: boolean;
  fullToolOutput?: boolean;
  loadingFullOutput?: boolean;
  windowBusy?: boolean;
  onLoadFullOutput?: () => void;
}) {
  const { t } = useTranslation(messages);
  const k = kit(theme);
  const [expanded, setExpanded] = useState(isLatest);

  if (entry.kind === "message") {
    return (
      <Card theme={theme} variant="outline" padding={space.md} style={{ minWidth: 0 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
          <Icon name="Send" size={13} color={k.c.accent} />
          <Text numberOfLines={1} style={[font.small, { fontWeight: "600", color: k.c.fg, flex: 1, minWidth: 0, flexShrink: 1 }]}>
            {t("subagentMessage")}
          </Text>
          {entry.stepIndex !== null ? (
            <Text style={[font.caption, tabular, { color: k.c.faint, flexShrink: 0 }]}>#{entry.stepIndex}</Text>
          ) : null}
        </View>
        <Text selectable style={[font.small, { color: k.c.fg, flexShrink: 1 }]}>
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
          minWidth: 0,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((prev) => !prev)}
          style={{ flexDirection: "row", alignItems: "center", gap: 7, minWidth: 0 }}
        >
          <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={13} color={k.c.muted} />
          <Icon name="Sparkles" size={13} color={k.c.muted} />
          <Text style={[font.small, { fontWeight: "600", color: k.c.muted, flexShrink: 0 }]}>{t("subagentThinking")}</Text>
          {!expanded ? (
            <Text numberOfLines={1} style={[font.caption, { flex: 1, minWidth: 0, flexShrink: 1, color: k.c.faint }]}>
              {entry.text.replace(/\s+/g, " ")}
            </Text>
          ) : (
            <View style={{ flex: 1, minWidth: 0 }} />
          )}
          {entry.stepIndex !== null ? (
            <Text style={[font.caption, tabular, { color: k.c.faint, flexShrink: 0 }]}>#{entry.stepIndex}</Text>
          ) : null}
        </Pressable>
        {expanded ? (
          <Text selectable style={[font.small, { color: k.c.muted, flexShrink: 1 }]}>
            {entry.text}
          </Text>
        ) : null}
      </View>
    );
  }

  if (entry.kind === "reply") {
    return (
      <Card theme={theme} variant="raised" padding={space.md} style={{ minWidth: 0 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
          <Icon name="MessageSquare" size={13} color={k.c.accent} />
          <Text numberOfLines={1} style={[font.small, { fontWeight: "600", color: k.c.fg, flex: 1, minWidth: 0, flexShrink: 1 }]}>
            {t("subagentReplyEntry")}
          </Text>
          {entry.stepIndex !== null ? (
            <Text style={[font.caption, tabular, { color: k.c.faint, flexShrink: 0 }]}>#{entry.stepIndex}</Text>
          ) : null}
        </View>
        <View style={{ minWidth: 0 }}>
          <Markdown>{entry.text}</Markdown>
        </View>
      </Card>
    );
  }

  // tool_call
  const fullSummary = entry.summary?.trim() || null;
  const compactSummary = fullSummary ? compactToolSummary(fullSummary) : "";
  const hasOutput = !!entry.output;
  const canExpand = hasOutput || !!fullSummary;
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
        minWidth: 0,
      }}
    >
      <Pressable
        accessibilityRole="button"
        disabled={!canExpand}
        accessibilityState={{ expanded: canExpand ? expanded : false }}
        onPress={() => {
          if (canExpand) setExpanded((prev) => !prev);
        }}
        style={{ flexDirection: "row", alignItems: "center", gap: 7, minWidth: 0 }}
      >
        {canExpand ? (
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
            maxWidth: "45%",
            minWidth: 0,
            flexShrink: 1,
          }}
        >
          <Text numberOfLines={1} style={[font.caption, mono(), { color: k.c.fg, fontWeight: "600", flexShrink: 1 }]}>
            {entry.name}
          </Text>
        </View>
        <Text numberOfLines={1} style={[font.small, { flex: 1, minWidth: 0, flexShrink: 1, color: k.c.muted }]}>
          {compactSummary}
        </Text>
        {entry.stepIndex !== null ? (
          <Text style={[font.caption, tabular, { color: k.c.faint, flexShrink: 0 }]}>#{entry.stepIndex}</Text>
        ) : null}
      </Pressable>
      {canExpand && expanded ? (
        <View style={{ gap: 6, minWidth: 0 }}>
          {fullSummary ? (
            <View
              style={{
                paddingHorizontal: 10,
                paddingVertical: 7,
                borderRadius: radius.sm,
                backgroundColor: k.c.bg,
                borderWidth: 1,
                borderColor: k.c.lineSoft,
                minWidth: 0,
              }}
            >
              <Text selectable style={[font.caption, mono(), { color: k.c.fg, lineHeight: 17, flexShrink: 1 }]}>
                {fullSummary}
              </Text>
            </View>
          ) : null}
          {hasOutput ? (
            <View style={{ gap: space.xs + 2, minWidth: 0 }}>
              <View
                style={{
                  padding: 10,
                  borderRadius: radius.sm,
                  backgroundColor: k.c.well,
                  borderWidth: 1,
                  borderColor: k.c.lineSoft,
                  minWidth: 0,
                }}
              >
                <Text selectable style={[font.caption, mono(), { color: k.c.fg, lineHeight: 17, flexShrink: 1 }]}>
                  {entry.output}
                </Text>
              </View>
              {entry.outputTruncated ? (
                fullToolOutput ? (
                  <Text
                    testID="subagent-tool-output-capped"
                    style={[font.caption, { color: k.c.muted, flexShrink: 1 }]}
                  >
                    {t("subagentToolOutputCapped")}
                  </Text>
                ) : onLoadFullOutput ? (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.sm, minWidth: 0 }}>
                    <Button
                      theme={theme}
                      testID="subagent-load-full-output"
                      size="sm"
                      variant="secondary"
                      icon="Maximize2"
                      label={t("subagentLoadFullOutput")}
                      busy={loadingFullOutput}
                      disabled={windowBusy}
                      onPress={onLoadFullOutput}
                    />
                  </View>
                ) : null
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
