import type { PluginClientContext } from "@getpaseo/plugin/client";
import { liveAgent, type LiveAgent } from "../shared/live-activity";

type Paseo = PluginClientContext["paseo"];
type Agent = Awaited<ReturnType<Paseo["agents"]["list"]>>["entries"][number]["agent"];

/** The first page stays subscribed. Fetch further pages without overwriting newer updates. */
export function watchManagedAgents(paseo: Paseo, publish: (host: string, agents: ReadonlyMap<string, LiveAgent>) => void) {
  const abort = new AbortController();
  let revision = 0;
  let host: string | undefined;
  const agents = new Map<string, LiveAgent>();
  let changed: Set<string> | undefined;
  function put(agent: Agent) {
    host ??= paseo.agents.ref(agent.id).address.serverId;
    if (agent.archivedAt || agent.internal) return agents.delete(agent.id);
    const node = liveAgent(agent);
    const last = agents.get(agent.id);
    if (last && last.running === node.running && last.parentHost === node.parentHost &&
        last.parentId === node.parentId && last.workspaceId === node.workspaceId) return false;
    agents.set(agent.id, node);
    return true;
  }
  function emit() { if (host && !abort.signal.aborted) publish(host, agents); }
  async function pages(cursor: string | null, generation: number, updated: Set<string>) {
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor) && generation === revision && !abort.signal.aborted) {
      seen.add(cursor);
      const result = await paseo.agents.list({ page: { cursor, limit: 100 }, includeBackground: true, signal: abort.signal });
      if (generation !== revision || abort.signal.aborted) return;
      for (const { agent } of result.entries) if (!updated.has(agent.id)) put(agent);
      emit();
      cursor = result.pageInfo.nextCursor;
    }
    if (generation === revision) changed = undefined;
  }
  let unsubscribe: (() => void) | undefined;
  let subscriptionHandle: { release?: () => Promise<unknown> | void } | undefined;
  void paseo.agents.list({ subscribe: {}, includeBackground: true, page: { limit: 100 }, signal: abort.signal })
    .then(({ subscription }) => {
      if (abort.signal.aborted) {
        void Promise.resolve(subscription.release?.()).catch(() => {});
        return;
      }
      subscriptionHandle = subscription;
      unsubscribe = subscription.subscribe({
        snapshot: ({ entries, pageInfo }) => {
          agents.clear();
          changed = new Set();
          for (const { agent } of entries) put(agent);
          emit();
          void pages(pageInfo.nextCursor, ++revision, changed).catch(() => {});
        },
        update: message => {
          if (message.type !== "agent_update") return;
          const event = message.payload;
          changed?.add(event.kind === "upsert" ? event.agent.id : event.agentId);
          if (event.kind === "upsert" ? put(event.agent) : agents.delete(event.agentId)) emit();
        },
      });
    }).catch(() => { /* The daemon snapshot also reports managed children. */ });
  return () => {
    abort.abort();
    if (typeof unsubscribe === "function") unsubscribe();
    unsubscribe = undefined;
    void Promise.resolve(subscriptionHandle?.release?.()).catch(() => {});
    subscriptionHandle = undefined;
  };
}
