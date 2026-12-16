import type { PluginRpcContract } from "@getpaseo/plugin";
import * as sdk from "@getpaseo/plugin/client";
import { useMutation, useQueries, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import * as React from "react";
import { useCallback, useSyncExternalStore } from "react";
import type { ZodType } from "zod";
import { requestsRpc, type RequestFilters } from "../shared/requests";
import { sessionListRpc, updatePricesRpc, usageReportRpc } from "../shared/usage";
import { invalidateUsagePricingQueries, readUsage, reportRefreshInterval, USAGE_REPORT_KEY } from "./data";
import { extractFleetError, fleetHostErrors } from "./fleet-error";
import { mergeRequestPages, mergeSessionLists, mergeUsageReports, type FleetPeriod, type SessionListInput } from "./fleet-merge";
import { readRequestWindow, readSessionWindow } from "./fleet-pages";
import {
  createSidebarScopeStore,
  fleetCoverage,
  fleetTargets,
  peerStore,
  resolveFleetScope,
  sidebarScopeStore,
  type CurrentHost,
  type FleetHost,
  type FleetScope,
} from "./host-peers";

export { createSidebarScopeStore, resolveFleetScope, sidebarScopeStore };
export type { FleetHost, FleetScope, CurrentHost } from "./host-peers";
export type { FleetSessionUsage, FleetRequestRow, FleetUsageReport, FleetSessionList, FleetRequestPage } from "./fleet-merge";

const useConfiguredHosts = typeof sdk.useHosts === "function" ? sdk.useHosts : () => undefined;

export function useFleetHosts(currentHost: CurrentHost) {
  const configured = useConfiguredHosts();
  const peers = useSyncExternalStore(peerStore.subscribe, peerStore.getSnapshot, peerStore.getSnapshot);
  return fleetCoverage(currentHost, configured, peers);
}

export function useSidebarFleetScope(currentHost: CurrentHost) {
  const fleet = useFleetHosts(currentHost);
  const raw = useSyncExternalStore(
    sidebarScopeStore.subscribe,
    sidebarScopeStore.getSnapshot,
    sidebarScopeStore.getSnapshot,
  );
  const syncedEpoch = useSyncExternalStore(
    sidebarScopeStore.subscribe,
    sidebarScopeStore.getEpoch,
    sidebarScopeStore.getEpoch,
  );
  const resolved = resolveFleetScope(raw, fleet.hosts);
  if (typeof React.useEffect === "function") {
    React.useEffect(() => {
      if (resolved !== raw) sidebarScopeStore.setScope(resolved);
    }, [raw, resolved]);
  }
  const scopeEpoch = resolved !== raw ? sidebarScopeStore.getEpoch() : syncedEpoch;
  return [resolved, sidebarScopeStore.setScope, scopeEpoch] as const;
}

function bindRpc<I extends ZodType, O extends ZodType>(host: FleetHost | undefined, contract: PluginRpcContract<I, O>,
  local: ReturnType<typeof sdk.useRpc<I, O>>): typeof local {
  return async input => {
    if (host?.status !== "ready") throw new Error("Host unavailable");
    if (!host.peer) return local(input); // Only the mounted host can be ready before discovery.
    if (peerStore.getSnapshot().get(host.serverId) !== host.peer) throw new Error("Host reconnected");
    return host.peer.rpc(contract, input);
  };
}

/** Pass the surface's host separately so disconnected remote IDs never route to the local RPC. */
export function usePeerRpc<I extends ZodType, O extends ZodType>(
  currentHost: CurrentHost, hostId: string, contract: PluginRpcContract<I, O>) {
  const host = useFleetHosts(currentHost).ready.find(h => h.serverId === hostId);
  const local = sdk.useRpc(contract);
  return useCallback(bindRpc(host, contract, local), [host?.serverId, host?.peer, contract, local]);
}

function source(host: FleetHost) {
  return { hostId: host.serverId, hostLabel: host.label };
}
function fleetKey(key: string, host: FleetHost) {
  return [key, host.serverId, "fleet", host.peer?.owner ?? 0] as const;
}

function shouldAttributeHosts(fleet: { totalCount: number }, scope: FleetScope) {
  return scope === "all" && fleet.totalCount > 1;
}

function queryStatus<T>(queries: UseQueryResult<T>[], mergedError: string | null, attributeHosts: boolean) {
  const allFailed = queries.length > 0 && queries.every(q => q.isError);
  return {
    isPending: queries.some(q => q.isPending),
    isFetching: queries.some(q => q.isFetching),
    error: allFailed ? (attributeHosts && mergedError ? mergedError : queries[0].error) : null,
    refetch: () => Promise.all(queries.map(q => q.refetch())),
  };
}

export function useFleetUsageReport(currentHost: CurrentHost, scope: FleetScope = "all",
  selection?: FleetPeriod, enabled = true) {
  const fleet = useFleetHosts(currentHost);
  const targets = fleetTargets(fleet, scope);
  const local = sdk.useRpc(usageReportRpc);
  const client = useQueryClient();
  const queries = useQueries({ queries: targets.map(host => {
    const queryKey = fleetKey(USAGE_REPORT_KEY[0], host);
    return {
      queryKey, enabled, retry: false, gcTime: 0, staleTime: 60_000, refetchInterval: reportRefreshInterval,
      queryFn: () => readUsage(client, host.serverId, queryKey, bindRpc(host, usageReportRpc, local)),
    };
  }) });
  const attributeHosts = shouldAttributeHosts(fleet, scope);
  const merged = mergeUsageReports(targets.map((host, i) => ({
    ...source(host), report: queries[i].data, error: queries[i].error,
  })), selection, { attributeHosts });
  const failedHostIds = targets
    .filter((_, i) =>
      merged.byHost[i]?.status === "error" ||
      (!queries[i]?.data && (queries[i]?.errorUpdateCount ?? 0) > 0),
    )
    .map(host => host.serverId);
  const healthyReadyCount = Math.max(0, fleet.readyCount - failedHostIds.length);
  const status = queryStatus(queries, merged.refreshError, attributeHosts);
  return {
    ...status,
    ...merged,
    fleet,
    failedHostIds,
    healthyReadyCount,
    data: merged.report,
    isPending: !merged.report && !!targets.length && !status.error && merged.byHost.some(h => h.refreshing),
  };
}

export function useFleetSessionList(currentHost: CurrentHost, scope: FleetScope, input: SessionListInput, enabled = true) {
  const fleet = useFleetHosts(currentHost);
  const targets = fleetTargets(fleet, scope);
  const multi = targets.length > 1;
  const local = sdk.useRpc(sessionListRpc);
  const queries = useQueries({ queries: targets.map(host => ({
    queryKey: [...fleetKey("usage-session-list", host), multi, input],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      readSessionWindow(bindRpc(host, sessionListRpc, local), input, multi, signal),
    enabled, retry: false, gcTime: 0, staleTime: 20_000,
    refetchInterval: ({ state }: { state: { data?: { complete: boolean } } }) => state.data?.complete === false ? 10_000 : 60_000,
  })) });
  const attributeHosts = shouldAttributeHosts(fleet, scope);
  const data = mergeSessionLists(targets.map((host, i) => ({
    ...source(host), page: queries[i].data, error: queries[i].error,
  })), input, { attributeHosts });
  const failedHostIds = targets
    .filter((_, i) => !queries[i]?.data && (queries[i]?.isError || Boolean(queries[i]?.error) || (queries[i]?.errorUpdateCount ?? 0) > 0))
    .map(host => host.serverId);
  const healthyReadyCount = Math.max(0, fleet.readyCount - failedHostIds.length);
  return {
    ...queryStatus(queries, data.partialError, attributeHosts),
    fleet,
    failedHostIds,
    healthyReadyCount,
    partialError: data.partialError,
    data: queries.some(q => q.data) ? data : undefined,
  };
}

/** The host scope is independent of filters.scope (main / subagent). */
export function useFleetRequests(currentHost: CurrentHost, scope: FleetScope, filters: RequestFilters, enabled = true) {
  const fleet = useFleetHosts(currentHost);
  const targets = fleetTargets(fleet, scope);
  const multi = targets.length > 1;
  const local = sdk.useRpc(requestsRpc);
  const forceRef = typeof React.useRef === "function"
    ? React.useRef<Set<string> | null>(null)
    : { current: null as Set<string> | null };
  forceRef.current ??= new Set();
  const queries = useQueries({ queries: targets.map(host => ({
    queryKey: [...fleetKey("usage-requests", host), multi, filters],
    queryFn: ({ signal }: { signal: AbortSignal }) => {
      const force = forceRef.current?.delete(host.serverId) ?? false;
      return readRequestWindow(bindRpc(host, requestsRpc, local), force ? { ...filters, refresh: true } : filters, multi, signal);
    },
    enabled, retry: false, gcTime: 0, staleTime: 20_000,
    refetchInterval: ({ state }: { state: { data?: { indexing: boolean } } }) => state.data?.indexing ? 2_000 : 30_000,
  })) });
  const attributeHosts = shouldAttributeHosts(fleet, scope);
  const data = mergeRequestPages(targets.map((host, i) => ({
    ...source(host), page: queries[i].data, error: queries[i].error,
  })), filters, { attributeHosts });
  const failedHostIds = targets
    .filter((_, i) => !queries[i]?.data && (queries[i]?.isError || Boolean(queries[i]?.error) || (queries[i]?.errorUpdateCount ?? 0) > 0))
    .map(host => host.serverId);
  const healthyReadyCount = Math.max(0, fleet.readyCount - failedHostIds.length);
  const status = queryStatus(queries, data.partialError, attributeHosts);
  return {
    ...status,
    fleet,
    failedHostIds,
    healthyReadyCount,
    partialError: data.partialError,
    data: queries.some(q => q.data) ? data : undefined,
    refresh: () => {
      for (const host of targets) forceRef.current?.add(host.serverId);
      return status.refetch();
    },
  };
}

export function useFleetActions(currentHost: CurrentHost, scope: FleetScope = "all") {
  const fleet = useFleetHosts(currentHost);
  const read = sdk.useRpc(usageReportRpc);
  const prices = sdk.useRpc(updatePricesRpc);
  const client = useQueryClient();
  const action = useMutation({
    retry: false,
    mutationFn: async ({ hosts, update, attributeHosts }: { hosts: FleetHost[]; update: boolean; attributeHosts: boolean }) => {
      if (!hosts.length) throw new Error("No ready hosts");
      const results = await Promise.all(hosts.map(async host => {
        try {
          const response = update ? await bindRpc(host, updatePricesRpc, prices)({}) :
            await bindRpc(host, usageReportRpc, read)({ refresh: true });
          invalidateUsagePricingQueries(client, host.serverId);
          return { ...source(host), error: "refreshError" in response ? response.refreshError : null };
        } catch (error) {
          return { ...source(host), error: extractFleetError(error) };
        }
      }));
      return { results, errors: fleetHostErrors(results, attributeHosts) };
    },
  });
  return {
    ...action,
    refreshFleetUsage: (target = scope) => action.mutateAsync({
      hosts: fleetTargets(fleet, target),
      update: false,
      attributeHosts: shouldAttributeHosts(fleet, target),
    }),
    updateFleetPrices: (target = scope) => action.mutateAsync({
      hosts: fleetTargets(fleet, target),
      update: true,
      attributeHosts: shouldAttributeHosts(fleet, target),
    }),
  };
}
