import type { RpcOutput } from "@getpaseo/plugin";
import type { Activity, activityRpc } from "../shared/activity";

type Snapshot = RpcOutput<typeof activityRpc>;
type Host = { owner: number; rows: Map<string, Activity> };
function newStore() {
  const hosts = new Map<string, Host>();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach(fn => fn());
  let installation = 0;
  return { hosts, notify, nextOwner: () => ++installation, subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; } };
}
// Paseo loads a separate plugin bundle for each daemon but selects one sidebar view for the device.
const key = Symbol.for("ms903.workspace-sessions.activity.v1");
const registry = globalThis as typeof globalThis & { [key]?: ReturnType<typeof newStore> };
export const activityStore = registry[key] ??= newStore();

export function watchActivity(read: () => Promise<Snapshot>) {
  let active = true;
  let reading = false;
  let hostId: string | null = null;
  let previous = "";
  const owner = activityStore.nextOwner();
  function clear() {
    if (hostId && activityStore.hosts.get(hostId)?.owner === owner) {
      activityStore.hosts.delete(hostId);
      activityStore.notify();
    }
    previous = "";
  }
  async function refresh() {
    if (!active || reading) return;
    reading = true;
    try {
      const result = await read();
      if (!active) return;
      if (hostId !== result.hostId) clear();
      hostId = result.hostId;
      if (!hostId || (activityStore.hosts.get(hostId)?.owner ?? 0) > owner) return;
      const signature = JSON.stringify(result.workspaces);
      if (previous === signature && activityStore.hosts.get(hostId)?.owner === owner) return;
      previous = signature;
      activityStore.hosts.set(hostId, { owner, rows: new Map(result.workspaces.map(row => [row.workspaceId, row])) });
      activityStore.notify();
    } catch { if (active) clear(); }
    finally { reading = false; }
  }
  void refresh();
  const timer = setInterval(() => { void refresh(); }, 5000);
  return () => { active = false; clearInterval(timer); clear(); };
}
