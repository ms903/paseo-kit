import type { PluginClientContext, PluginHostProps, PluginHostSummary } from "@getpaseo/plugin/client";

export type FleetScope = "all" | string;
export type CurrentHost = PluginHostProps["host"];
type Client = Pick<PluginClientContext, "rpc" | "paseo">;
export type HostPeer = Client & { serverId: string; label: string; owner: number };
export type FleetHost = {
  serverId: string;
  label: string;
  status: "ready" | "offline" | "unready";
  peer?: HostPeer;
};

export function createPeerStore() {
  let generation = 0;
  let peers: ReadonlyMap<string, HostPeer> = new Map();
  // Keep the high water mark even after cleanup. An older hosts.list() may still be in flight.
  const latest = new Map<string, number>();
  const listeners = new Set<() => void>();
  function publish(next: Map<string, HostPeer>) {
    peers = next;
    listeners.forEach(listener => listener());
  }

  function register(client: Client) {
    const owner = ++generation;
    let closed = false;
    let id: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function discover() {
      if (!client.paseo?.hosts?.list) return;
      let self;
      try {
        ({ self } = await client.paseo.hosts.list());
      } catch {
        if (!closed) timer = setTimeout(discover, 10_000);
        return;
      }
      if (closed || !self?.serverId || (latest.get(self.serverId) ?? 0) >= owner) return;
      id = self.serverId;
      latest.set(id, owner);
      publish(new Map(peers).set(id, {
        serverId: id, label: self.label, owner, rpc: client.rpc.bind(client), paseo: client.paseo,
      }));
    }
    void discover();
    return () => {
      closed = true;
      if (timer !== undefined) clearTimeout(timer);
      if (!id || peers.get(id)?.owner !== owner) return;
      const next = new Map(peers);
      next.delete(id);
      publish(next);
    };
  }

  return {
    register,
    getSnapshot: () => peers,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

const key = Symbol.for("ms903.ccusage-stats.host-peers.v1");
const runtime = globalThis as typeof globalThis & { [key]?: ReturnType<typeof createPeerStore> };
export const peerStore = Object.prototype.hasOwnProperty.call(runtime, key) && runtime[key]
  ? runtime[key]!
  : (runtime[key] = createPeerStore());
export const registerHostPeer = peerStore.register;
export const getPeerRpc = (hostId: string) => peerStore.getSnapshot().get(hostId)?.rpc;

export function createSidebarScopeStore(initial: FleetScope = "all") {
  let current: FleetScope = initial;
  let epoch = 0;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => current,
    getEpoch: () => epoch,
    setScope(next: FleetScope) {
      if (current === next) return;
      epoch += 1;
      current = next;
      listeners.forEach(listener => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export type SidebarScopeStore = ReturnType<typeof createSidebarScopeStore>;

type LegacySidebarScopeStore = {
  getSnapshot: () => FleetScope;
  setScope: (next: FleetScope) => void;
  subscribe: (listener: () => void) => () => void;
  getEpoch?: () => number;
};

function ensureSidebarScopeStore(existing: LegacySidebarScopeStore): SidebarScopeStore {
  if (typeof existing.getEpoch === "function") return existing as SidebarScopeStore;
  let epoch = 0;
  let last = existing.getSnapshot();
  existing.subscribe(() => {
    const next = existing.getSnapshot();
    if (next !== last) {
      last = next;
      epoch += 1;
    }
  });
  const getEpoch = () => epoch;
  try {
    Object.defineProperty(existing, "getEpoch", { value: getEpoch, configurable: true });
    return existing as SidebarScopeStore;
  } catch {
    return {
      getSnapshot: existing.getSnapshot,
      getEpoch,
      setScope: existing.setScope,
      subscribe: existing.subscribe,
    };
  }
}

const scopeKey = Symbol.for("ms903.ccusage-stats.sidebar-scope.v1");
const scopeRuntime = globalThis as typeof globalThis & { [scopeKey]?: LegacySidebarScopeStore };
export const sidebarScopeStore: SidebarScopeStore = Object.prototype.hasOwnProperty.call(scopeRuntime, scopeKey) && scopeRuntime[scopeKey]
  ? ensureSidebarScopeStore(scopeRuntime[scopeKey]!)
  : (scopeRuntime[scopeKey] = createSidebarScopeStore());

export function resolveFleetScope(scope: FleetScope, hosts: readonly Pick<FleetHost, "serverId">[]): FleetScope {
  if (scope === "all") return "all";
  return hosts.some(host => host.serverId === scope) ? scope : "all";
}

/** A mounted surface supplies its own RPC while discovery is pending, including on legacy apps. */
export function fleetCoverage(current: CurrentHost, configured: readonly PluginHostSummary[] | undefined,
  peers: ReadonlyMap<string, HostPeer>) {
  const known = new Map(configured?.map(host => [host.serverId, host]));
  if (!known.has(current.id)) known.set(current.id, { serverId: current.id, label: current.label, status: "online" });
  const hosts: FleetHost[] = [...known.values()].map(({ serverId, label, status }) => {
    const peer = peers.get(serverId);
    if (status !== "online") return { serverId, label, status: "offline" };
    if (peer || serverId === current.id) return { serverId, label, status: "ready", peer };
    return { serverId, label, status: "unready" };
  });
  const ready = hosts.filter(host => host.status === "ready");
  const offlineCount = hosts.filter(host => host.status === "offline").length;
  return {
    hosts, ready, readyCount: ready.length, totalCount: hosts.length, offlineCount,
    unreadyCount: hosts.length - ready.length - offlineCount,
  };
}

export function fleetTargets(fleet: ReturnType<typeof fleetCoverage>, scope: FleetScope) {
  return fleet.ready.filter(host => scope === "all" || host.serverId === scope);
}
