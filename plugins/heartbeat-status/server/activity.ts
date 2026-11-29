import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { agyConversation, runningAgyWorkers } from "./agy-workers";
import { providerActivity, type ProviderChild } from "./provider-activity";
import { listAgents, readHeartbeatOwners } from "./summary";
import type { Activity } from "../shared/activity";

type Paseo = PluginHandlerContext["paseo"];
type Agents = Awaited<ReturnType<typeof listAgents>>;
type Agent = Agents extends Map<string, infer A> ? A : never;
type Workers = { native: ProviderChild[]; agy: Iterable<string> };

function family(provider: string) { return provider.split("/")[0]; }
function agyId(value: string) {
  // The native AGY provider prefixes its provider-local UUID with the parent session.
  return /(?:^|:agy:)([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})$/i.exec(value)?.[1]?.toLowerCase();
}
function ancestors(agent: Agent, agents: Agents, serverId: string) {
  const ids = new Set([agent.id]);
  let parent = agent;
  while (parent.labels?.["paseo.parent-agent-id"]) {
    const host = parent.labels["paseo.parent-server-id"];
    const next = agents.get(parent.labels["paseo.parent-agent-id"]);
    if (!next || host && host !== serverId || ids.has(next.id)) break;
    ids.add(next.id);
    parent = next;
  }
  return ids;
}

export function aggregateActivity(agents: Agents, owners: ReadonlySet<string>, workers: Map<string, Workers>, serverId: string) {
  const groups = new Map<string, { ids: Set<string>; heartbeat: boolean }>();
  const links = new Map<string, Set<string>>();
  const aliases = new Map<string, Map<string, string | null>>();
  function add(agentId: string, key: string, heartbeat = false) {
    for (const parent of links.get(agentId) ?? []) {
      const workspace = agents.get(parent)?.workspaceId;
      if (!workspace) continue;
      let group = groups.get(workspace);
      if (!group) groups.set(workspace, group = { ids: new Set(), heartbeat: false });
      group.ids.add(key);
      group.heartbeat ||= heartbeat;
    }
  }
  for (const agent of agents.values()) {
    const parents = ancestors(agent, agents, serverId);
    links.set(agent.id, parents);
    const provider = family(agent.provider);
    const session = agent.persistence;
    const identifiers = [agent.id, session?.sessionId, session?.nativeHandle];
    if (provider === "antigravity") identifiers.push(agyConversation(session));
    for (const parent of parents) {
      if (parent === agent.id) continue;
      let lookup = aliases.get(parent);
      if (!lookup) aliases.set(parent, lookup = new Map());
      for (const alias of identifiers) {
        if (!alias) continue;
        const key = provider + ":" + alias;
        const existing = lookup.get(key);
        lookup.set(key, existing === undefined || existing === agent.id ? agent.id : null);
      }
    }
  }
  for (const agent of agents.values()) {
    const heartbeat = owners.has(agent.id);
    const hasParent = links.get(agent.id)!.size > 1;
    if (heartbeat || hasParent && (agent.status === "running" || (agent.backgroundWork?.runningCount ?? agent.backgroundWork?.count ?? 0) > 0)) {
      add(agent.id, "agent:" + agent.id, heartbeat);
    }
    const children = workers.get(agent.id);
    if (!children) continue;
    const reported = new Set<string>();
    function keyFor(provider: string, id: string) {
      const alias = aliases.get(agent.id)?.get(provider + ":" + id);
      if (alias) return "agent:" + alias;
      return JSON.stringify([provider, provider === "antigravity" ? "" : agent.id, id]);
    }
    for (const child of children.native) {
      const provider = family(child.provider);
      const id = provider === "antigravity" ? agyId(child.id) ?? child.id : child.id;
      if (provider === "antigravity") reported.add(id);
      if (child.status === "running") add(agent.id, keyFor(provider, id));
    }
    for (const id of children.agy) if (!reported.has(id)) add(agent.id, keyFor("antigravity", id));
  }
  return [...groups].map(([workspaceId, row]): Activity => ({ workspaceId, count: row.ids.size, heartbeat: row.heartbeat }));
}

export function workspaceActivity() {
  const providers = providerActivity();
  let saved: { hostId: string | null; workspaces: Activity[] } | undefined;
  let expires = 0;
  let pending: Promise<NonNullable<typeof saved>> | undefined;
  async function collect(paseo: Paseo) {
    const agents = await listAgents(paseo);
    providers.prune(agents);
    const entries = [...agents.values()];
    const hostId = entries.length ? paseo.agents.ref(entries[0].id).address.serverId : null;
    const owners = readHeartbeatOwners(paseo, entries.filter(a => a.backgroundWork &&
      a.backgroundWork.count > (a.backgroundWork.runningCount ?? a.backgroundWork.count)));
    const workers = new Map<string, Workers>();
    let next = 0;
    async function run() {
      while (next < entries.length) {
        const agent = entries[next++];
        const id = family(agent.provider) === "antigravity" ? agyConversation(agent.persistence) : undefined;
        const [native, agy] = await Promise.all([
          providers.read(paseo, agent.id), id ? runningAgyWorkers(id) : [],
        ]);
        workers.set(agent.id, { native, agy });
      }
    }
    await Promise.all(Array.from({ length: Math.min(6, entries.length) }, run));
    const owningAgents = new Set([...((await owners).values())].filter((id): id is string => id !== null));
    return { hostId, workspaces: aggregateActivity(agents, owningAgents, workers, hostId ?? "") };
  }
  return { read(paseo: Paseo) {
    if (saved && Date.now() < expires) return Promise.resolve(saved);
    return pending ??= collect(paseo).then(result => {
      saved = result;
      expires = Date.now() + 2000;
      return result;
    }).finally(() => { pending = undefined; });
  }, dispose: providers.dispose };
}
