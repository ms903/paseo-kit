import type { AgentTreeSnapshot } from "./agent-tree";
import { treeSessionKey } from "./agent-tree";
import { aggregateTree, findSession } from "./sessions";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import { SESSION_PAGE_SIZE, type SessionUsage, type sessionListRpc } from "../shared/usage";

export type SessionListInput = RpcInput<typeof sessionListRpc>;
export type SessionListResult = RpcOutput<typeof sessionListRpc>;
type IndexedSession = {
  session: SessionUsage;
  day: string | undefined;
  id: string;
  models: string[];
  nodeId: string | null;
  parentNodeId: string | null;
};

export function createSessionList(timezone: string) {
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
  });
  let indexed: readonly SessionUsage[] | undefined;
  let agents: string[] = [];
  let rows: IndexedSession[] = [];
  let treeRevision: number | undefined;
  let snapshot: AgentTreeSnapshot | undefined;
  let ranked: IndexedSession[] | undefined;

  return (sessions: readonly SessionUsage[], input: SessionListInput, complete: boolean, tree?: AgentTreeSnapshot): SessionListResult => {
    if (indexed !== sessions || treeRevision !== tree?.revision || snapshot !== tree) {
      indexed = sessions; treeRevision = tree?.revision; snapshot = tree;
      ranked = undefined;
      agents = [...new Set(sessions.map(({ agent }) => agent))].sort();
      rows = sessions.map((original) => {
        let session = original;
        let nodeId: string | null = null;
        let parentNodeId: string | null = null;
        const entry = tree?.bySession.get(treeSessionKey(original.agent, original.id));
        if (entry && tree) {
          const n = entry.node, aggregate = aggregateTree(tree, n.id, child => child.sessionId ? findSession(sessions, child.provider ?? undefined, child.sessionId) : undefined);
          nodeId = n.id;
          parentNodeId = n.parentId;
          const safeOpenId = n.nativeSubagent ? (n.openAgentId ?? undefined) : n.id;
          const safeParentId = n.nativeSubagent ? (n.openAgentId ?? null) : n.parentId;
          session = {
            ...original,
            title: n.title,
            ...(safeOpenId ? { paseoAgentId: safeOpenId } : {}),
            subagent: n.nativeSubagent ? true : !!n.parentId,
            parentAgentId: safeParentId,
            subagentCount: entry.children.length,
            treeUsage: aggregate?.usage ?? original.usage,
            treeModels: aggregate?.models ?? original.models,
          };
        }
        const time = Date.parse(session.lastActivity ?? "");
        return {
          session,
          day: Number.isFinite(time) ? date.format(time) : undefined,
          id: [session.id, session.title ?? "", ...(entry?.children.flatMap(n => [n.sessionId ?? "", n.title ?? "", ...(n.sessionId ? findSession(sessions, n.provider ?? undefined, n.sessionId)?.models.map(m => m.model) ?? [] : [])]) ?? [])].join(" ").toLowerCase(),
          models: session.models.map(({ model }) => model.toLowerCase()),
          nodeId,
          parentNodeId,
        };
      });
    }
    const { agent, since, until, sort, offset: requested = 0 } = input;
    if (sort === "tokens") {
      // Sort the whole index before paginating, keeping recency as the tie-breaker.
      ranked = [...rows].sort((a, b) => (input.hierarchy === "tree" ? b.session.treeUsage?.totalTokens ?? b.session.usage.totalTokens : b.session.usage.totalTokens) -
        (input.hierarchy === "tree" ? a.session.treeUsage?.totalTokens ?? a.session.usage.totalTokens : a.session.usage.totalTokens));
    }
    const inWindow = ({ session, day }: IndexedSession) =>
      (agent === undefined || session.agent === agent) &&
      (!since || (day !== undefined && day >= since)) &&
      (!until || (day !== undefined && day <= until));
    // Only ancestors visible under the current provider/date filters can absorb a child row.
    const candidates = (sort === "tokens" ? ranked! : rows).filter(inWindow);
    const available = new Set(candidates.flatMap(r => r.nodeId ? [r.nodeId] : []));
    const visible = (row: IndexedSession) => {
      if (input.hierarchy === "subagents") return row.session.subagent === true;
      if (input.hierarchy !== "tree" || !tree) return true;
      let parent = row.parentNodeId; const seen = new Set(row.nodeId ? [row.nodeId] : []);
      for (let depth = 0; parent && depth < 16; depth++) {
        if (seen.has(parent)) break; seen.add(parent);
        if (available.has(parent)) return false;
        parent = tree.nodes.get(parent)?.parentId ?? null;
      }
      return true;
    };
    const ordered = candidates.filter(visible);
    const search = input.search?.trim().toLowerCase();
    const matches = search ? ordered.filter(({ id, models }) =>
      id.includes(search) || models.some((model) => model.includes(search)),
    ) : ordered;
    const total = matches.length;
    const last = Math.floor(Math.max(0, total - 1) / SESSION_PAGE_SIZE) * SESSION_PAGE_SIZE;
    const offset = Math.min(requested, last);
    return {
      agents, total, offset, complete,
      sessions: matches.slice(offset, offset + SESSION_PAGE_SIZE).map(({ session }) => session),
    };
  };
}
