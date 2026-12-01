import type { RpcOutput } from "@getpaseo/plugin";
import type { Activity, activityRpc } from "../shared/activity";
import { projectActivity, type LiveAgent } from "../shared/live-activity";

type Snapshot = RpcOutput<typeof activityRpc>;
type LiveFeed = (publish: (host: string, agents: ReadonlyMap<string, LiveAgent>) => void) => () => void;
type Source = { owner: number; snapshot?: Snapshot; live?: ReadonlyMap<string, LiveAgent> };
type Host = { owner: number; rows: Map<string, Activity> };

function newStore() {
  const hosts = new Map<string, Host>();
  const sources = new Map<string, Source>();
  const listeners = new Set<() => void>();
  let installation = 0;
  function project() {
    const inputs = new Map([...sources].flatMap(([host, source]) =>
      source.live ? [[host, { agents: source.live, signals: source.snapshot?.signals ?? [] }] as const] : []));
    const projected = projectActivity(inputs);
    for (const host of hosts.keys()) if (!sources.has(host)) hosts.delete(host);
    for (const [host, source] of sources) {
      const prior = hosts.get(host)?.rows;
      const fallback = new Map(source.snapshot?.workspaces.map(row => [row.workspaceId, row]));
      const rows = source.live && (!source.snapshot || source.snapshot.signals)
        ? projected.get(host) ?? new Map<string, Activity>() : fallback;
      for (const [id, row] of rows) {
        const old = prior?.get(id);
        if (old && old.count === row.count && old.heartbeat === row.heartbeat) rows.set(id, old);
      }
      hosts.set(host, { owner: source.owner, rows });
    }
    listeners.forEach(fn => fn());
  }
  return { hosts, sources, project, nextOwner: () => ++installation,
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; } };
}
// Installations share the graph on this device so a worker on another connected host can reach its parent.
const key = Symbol.for("ms903.workspace-sessions.activity.v2");
const registry = globalThis as typeof globalThis & { [key]?: ReturnType<typeof newStore> };
export const activityStore = registry[key] ??= newStore();

export function watchActivity(read: () => Promise<Snapshot>, live?: LiveFeed) {
  let active = true;
  let reading = false;
  let hostId: string | null = null;
  let lastSuccess = 0;
  let signature: string | undefined;
  const owner = activityStore.nextOwner();
  function clear() {
    if (hostId && activityStore.sources.get(hostId)?.owner === owner) {
      activityStore.sources.delete(hostId);
      activityStore.project();
    }
    signature = undefined;
  }
  function claim(host: string) {
    if (!active) return;
    if (hostId !== host) { clear(); hostId = host; }
    const previous = activityStore.sources.get(host);
    if (previous && previous.owner > owner) return;
    if (previous?.owner === owner) return previous;
    const source: Source = { owner };
    activityStore.sources.set(host, source);
    return source;
  }
  const stop = live?.((host, agents) => {
    const source = claim(host);
    if (source) { source.live = agents; activityStore.project(); }
  });
  async function refresh() {
    if (!active || reading) return;
    reading = true;
    try {
      const snapshot = await read();
      if (!active) return;
      if (!snapshot.hostId) { clear(); return; }
      const source = claim(snapshot.hostId);
      if (!source) return;
      lastSuccess = Date.now();
      const next = JSON.stringify(snapshot);
      if (signature === next) return;
      signature = next;
      source.snapshot = snapshot;
      activityStore.project();
    } catch {
      // An inventory timeout must not clear an open turn from the independent live feed.
      const source = hostId && activityStore.sources.get(hostId);
      if (active && source && source.owner === owner && source.snapshot && Date.now() - lastSuccess > 15_000) {
        source.snapshot = undefined;
        signature = undefined;
        activityStore.project();
      }
    } finally { reading = false; }
  }
  void refresh();
  const timer = setInterval(() => { void refresh(); }, 5000);
  return () => { active = false; clearInterval(timer); stop?.(); clear(); };
}
