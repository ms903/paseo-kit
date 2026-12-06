import type { Activity, ActivitySignal } from "./activity";

export interface LiveAgent {
  id: string;
  workspaceId?: string | null;
  parentId?: string;
  parentHost?: string;
  running: boolean;
}

export function liveAgent(agent: {
  id: string; workspaceId?: string | null; status: string;
  activeTurn?: { turnId: string } | null;
  labels?: Readonly<Record<string, string>> | null;
  backgroundWork?: { count: number; runningCount?: number | null } | null;
}): LiveAgent {
  // Paseo's composer treats an open turn as authoritative. Older hosts omit activeTurn.
  const open = agent.activeTurn === undefined ? agent.status === "running" : !!agent.activeTurn;
  return { id: agent.id, workspaceId: agent.workspaceId,
    parentId: agent.labels?.["paseo.parent-agent-id"]?.trim() || undefined,
    parentHost: agent.labels?.["paseo.parent-server-id"]?.trim() || undefined,
    running: open || agent.status !== "error" && (agent.backgroundWork?.runningCount ?? agent.backgroundWork?.count ?? 0) > 0 };
}

interface Source {
  agents: ReadonlyMap<string, LiveAgent>;
  signals: readonly ActivitySignal[];
}

/** Follow the same parent addresses as the composer, including across connected daemons. */
export function projectActivity(sources: ReadonlyMap<string, Source>) {
  const groups = new Map<string, Map<string, { members: Set<string>; heartbeat: boolean }>>();
  function add(host: string, agentId: string, key: string, heartbeat: boolean, seen = new Set<string>()) {
    let node = sources.get(host)?.agents.get(agentId);
    while (node) {
      const address = JSON.stringify([host, node.id]);
      if (seen.has(address)) break;
      seen.add(address);
      if (node.workspaceId) {
        let rows = groups.get(host);
        if (!rows) groups.set(host, rows = new Map());
        let row = rows.get(node.workspaceId);
        if (!row) rows.set(node.workspaceId, row = { members: new Set(), heartbeat: false });
        row.members.add(key);
        row.heartbeat ||= heartbeat;
      }
      if (!node.parentId) break;
      host = node.parentHost || host;
      node = sources.get(host)?.agents.get(node.parentId);
    }
  }
  for (const [host, { agents, signals }] of sources) {
    for (const agent of agents.values()) {
      if (agent.running && agent.parentId && sources.get(agent.parentHost || host)?.agents.has(agent.parentId))
        add(agent.parentHost || host, agent.parentId, JSON.stringify([host, "agent:" + agent.id]), false, new Set([JSON.stringify([host, agent.id])]));
    }
    for (const { owner, member, heartbeat } of signals) add(host, owner, JSON.stringify([host, member]), heartbeat);
  }
  const result = new Map<string, Map<string, Activity>>();
  for (const [host, rows] of groups) result.set(host, new Map([...rows].map(([workspaceId, row]) =>
    [workspaceId, { workspaceId, count: row.members.size, heartbeat: row.heartbeat }])));
  return result;
}
