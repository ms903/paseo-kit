import type { PluginHandlerContext } from "@getpaseo/plugin/server";
type Paseo = Pick<PluginHandlerContext["paseo"], "agents">;
type Agent = Awaited<ReturnType<Paseo["agents"]["list"]>>["entries"][number]["agent"];
const PAGE_SIZE = 200, INVENTORY_CONCURRENCY = 8, REQUEST_TIMEOUT_MS = 3000;
const HEARTBEAT_PREFIX = "heartbeat:";

export async function listAgents(paseo: Paseo): Promise<Map<string, Agent>> {
  const agents = new Map<string, Agent>();
  const visited = new Set<string>();
  let cursor: string | null | undefined;
  do {
    if (cursor) {
      if (visited.has(cursor)) throw new Error("Paseo agent pagination did not advance");
      visited.add(cursor);
    }
    const { entries, pageInfo } = await paseo.agents.list({
      includeBackground: true,
      page: { limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) },
      sort: [{ key: "created_at", direction: "asc" }],
      timeout: REQUEST_TIMEOUT_MS,
    });
    for (const { agent } of entries) {
      if (agent.archivedAt || agent.internal) agents.delete(agent.id);
      else agents.set(agent.id, agent);
    }
    cursor = pageInfo.nextCursor;
  } while (cursor);
  return agents;
}

export async function readHeartbeatOwners(paseo: Paseo, agents: Agent[]): Promise<Map<string, string | null>> {
  const owners = new Map<string, string | null>();
  // An advertised count can disappear before the inventory request reaches the host.
  // A failed read proves no item is safe to report for that agent on this pass.
  const readAgent = async ({ id }: Agent) => {
    try {
      const items = await paseo.agents.ref(id).backgroundWork.list({ timeout: REQUEST_TIMEOUT_MS });
      for (const item of items) {
        // The daemon reserves this namespace and escapes any provider item with the same prefix.
        if (item.kind !== "heartbeat" || !item.id.startsWith(HEARTBEAT_PREFIX) || item.id.length === HEARTBEAT_PREFIX.length) continue;
        const previous = owners.get(item.id);
        owners.set(item.id, previous === undefined || previous === id ? id : null);
      }
    } catch {
      // The next pass uses a fresh agent and work inventory.
    }
  };

  let next = 0;
  async function readWork() {
    while (next < agents.length) {
      const agent = agents[next++]!;
      await readAgent(agent);
    }
  }
  await Promise.all(Array.from({ length: Math.min(INVENTORY_CONCURRENCY, agents.length) }, readWork));
  return owners;
}
