import { readFileSync } from "node:fs";
import { mkdir, writeFile, chmod, rename } from "node:fs/promises";
import { join } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { canonicalRequestSession } from "../shared/requests";
import { PARENT_AGENT_LABEL } from "../shared/usage";
import {
  AGY_SUBAGENT_ID_PREFIX,
  discoverNativeAgySubagents,
  isAgyUuid,
  normalizeAgyUuid,
} from "./antigravity-subagents";
import { paseoHome } from "./ccusage";
import { sessionTarget } from "./sessions";

type Paseo = PluginHandlerContext["paseo"];
type Agent = NonNullable<ReturnType<ReturnType<Paseo["agents"]["ref"]>["current"]>>;
type TreeAgent = Partial<Pick<Agent, "internal" | "provider" | "labels" | "persistence" | "title" | "model" | "status" | "createdAt" | "updatedAt" | "archivedAt" | "runtimeInfo">> & { id: string };
export interface AgentTreeNode {
  id: string; parentId: string | null; serverId: string; provider: string | null; sessionId: string | null;
  canonicalSession: string | null; title: string | null; model: string | null; status: string | null;
  createdAt: string; updatedAt: string; archivedAt: string | null;
  nativeSubagent?: true;
  openAgentId?: string | null;
}
export type TreeChild = AgentTreeNode & { depth: number };
export interface TreeContext {
  sessions: { provider: string; session: string }[];
  tree: { agentId: string; title: string | null; sessionCount: number; subagentCount: number };
}
export interface AgentTreeSnapshot {
  revision: number; nodes: ReadonlyMap<string, AgentTreeNode>;
  bindings: ReadonlyMap<string, { id: string | null; title: string | null; subagent?: boolean }>;
  bySession: ReadonlyMap<string, { node: AgentTreeNode; children: readonly TreeChild[] }>;
  descendantsOf(id: string): readonly TreeChild[];
}
export const FULL_SYNC_TTL_MS = 180_000, ACTIVE_SYNC_TTL_MS = 10_000;
export const MAX_DEPTH = 16, MAX_TREE_NODES = 256;
export const treeSessionKey = (provider: string, session: string) => provider + "\0" + canonicalRequestSession(provider, session);

export function createAgentTree(directory?: string, scope = "local") {
  const dir = directory ?? join(paseoHome(), "cache", "ccusage-stats");
  const file = join(dir, "agent-tree-" + scope.replace(/[^a-z0-9_-]/gi, "_") + "-v1.json");
  const nodes = new Map<string, AgentTreeNode>();
  let virtualNodes = new Map<string, AgentTreeNode>();
  let revision = 0, view: AgentTreeSnapshot | undefined, fullAt = 0, activeAt = 0;
  let job: Promise<AgentTreeSnapshot> | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  let writes = Promise.resolve(), stopped = false;
  const refreshing = new Map<string, Promise<void>>();
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    if (saved.version === 1 && Array.isArray(saved.nodes)) for (const n of saved.nodes.slice(0, 10_000)) {
      if (n && typeof n.id === "string" && !n.id.startsWith(AGY_SUBAGENT_ID_PREFIX) && typeof n.serverId === "string" &&
          ["parentId", "provider", "sessionId", "canonicalSession", "title", "model", "status", "archivedAt"].every(k => n[k] === null || typeof n[k] === "string") &&
          typeof n.createdAt === "string" && typeof n.updatedAt === "string") {
        const normalizedProvider = typeof n.provider === "string" && n.provider.startsWith("antigravity/") ? "antigravity" : n.provider;
        nodes.set(n.id, normalizedProvider === n.provider ? n : { ...n, provider: normalizedProvider });
      }
    }
  } catch { /* Missing or invalid caches are rebuilt from the host. */ }
  function persist() {
    const body = JSON.stringify({ version: 1, nodes: [...nodes.values()] });
    writes = writes.catch(() => {}).then(async () => {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await chmod(dir, 0o700);
      const temp = file + "." + process.pid + ".tmp";
      await writeFile(temp, body, { mode: 0o600 }); await chmod(temp, 0o600); await rename(temp, file);
    });
    return writes;
  }
  function changed() {
    revision++; view = undefined;
    if (!stopped && !timer) { timer = setTimeout(() => { timer = undefined; void persist().catch(() => {}); }, 1500); timer.unref(); }
  }
  function upsert(paseo: Paseo, agent: TreeAgent) {
    if (agent.internal === true) return;
    const serverId = paseo.agents.ref(agent.id).address.serverId;
    const target = sessionTarget(agent), old = nodes.get(agent.id);
    const parentId = agent.labels?.["paseo.parent-server-id"] && agent.labels["paseo.parent-server-id"] !== serverId
      ? null : agent.labels?.[PARENT_AGENT_LABEL] || (agent.labels === undefined ? old?.parentId ?? null : null);
    const rawProvider = target.provider ?? old?.provider ?? null;
    const provider = rawProvider && rawProvider.startsWith("antigravity/") ? "antigravity" : rawProvider;
    const sessionId = target.sessionId ?? old?.sessionId ?? null;
    const n: AgentTreeNode = { id: agent.id, parentId, serverId, provider,
      sessionId, canonicalSession: sessionId && provider ? canonicalRequestSession(provider, sessionId) : old?.canonicalSession ?? null,
      title: agent.title ?? old?.title ?? null, model: agent.runtimeInfo?.model ?? agent.model ?? old?.model ?? null, status: agent.status ?? old?.status ?? null,
      createdAt: agent.createdAt ?? old?.createdAt ?? new Date().toISOString(), updatedAt: agent.updatedAt ?? old?.updatedAt ?? new Date().toISOString(), archivedAt: agent.archivedAt === undefined ? old?.archivedAt ?? null : agent.archivedAt };
    if (JSON.stringify(old) === JSON.stringify(n)) return;
    nodes.set(n.id, n);
    while (nodes.size > 10_000) {
      const parents = new Set([...nodes.values()].map(n => n.parentId));
      const candidates = [...nodes.values()].filter(n => n.archivedAt && !parents.has(n.id)).sort((a,b) => a.archivedAt!.localeCompare(b.archivedAt!));
      const victim = candidates[0] ?? [...nodes.values()].sort((a,b) => a.updatedAt.localeCompare(b.updatedAt))[0];
      nodes.delete(victim.id);
    }
    changed();
  }
  function virtualMapsEqual(a: ReadonlyMap<string, AgentTreeNode>, b: ReadonlyMap<string, AgentTreeNode>): boolean {
    if (a.size !== b.size) return false;
    for (const [id, nodeA] of a) {
      const nodeB = b.get(id);
      if (!nodeB) return false;
      if (
        nodeA.parentId !== nodeB.parentId ||
        nodeA.serverId !== nodeB.serverId ||
        nodeA.sessionId !== nodeB.sessionId ||
        nodeA.title !== nodeB.title ||
        nodeA.model !== nodeB.model ||
        nodeA.status !== nodeB.status ||
        nodeA.createdAt !== nodeB.createdAt ||
        nodeA.updatedAt !== nodeB.updatedAt ||
        nodeA.archivedAt !== nodeB.archivedAt ||
        nodeA.openAgentId !== nodeB.openAgentId
      ) {
        return false;
      }
    }
    return true;
  }

  async function syncNativeSubagents() {
    if (stopped) return;
    const realAgyNodes = [...nodes.values()]
      .filter((n) => n.provider === "antigravity" && isAgyUuid(n.sessionId))
      .sort(
        (a, b) =>
          Number(!b.archivedAt) - Number(!a.archivedAt) ||
          b.updatedAt.localeCompare(a.updatedAt) ||
          b.createdAt.localeCompare(a.createdAt),
      );

    if (realAgyNodes.length === 0) {
      if (virtualNodes.size > 0) {
        virtualNodes = new Map();
        revision++;
        view = undefined;
      }
      return;
    }

    const realBySession = new Map<string, AgentTreeNode>();
    for (const n of realAgyNodes) {
      const lower = normalizeAgyUuid(n.sessionId);
      if (lower && !realBySession.has(lower)) realBySession.set(lower, n);
    }

    const roots = [...realBySession.entries()].slice(0, 128);
    const nextVirtual = new Map<string, AgentTreeNode>();
    const claimed = new Set<string>(realBySession.keys());
    const nowMs = Date.now();

    for (let i = 0; i < roots.length; i += 8) {
      const batch = roots.slice(i, i + 8);
      const discovered = await Promise.all(
        batch.map(async ([rootUuid, rootNode]) => ({
          rootUuid,
          rootNode,
          children: await discoverNativeAgySubagents(rootUuid, {
            nowMs,
            parentCreatedAt: rootNode.createdAt,
          }).catch(() => []),
        })),
      );
      if (stopped) return;
      for (const { rootNode, children } of discovered) {
        for (const child of children) {
          if (claimed.has(child.conversationId)) continue;
          claimed.add(child.conversationId);
          const id = AGY_SUBAGENT_ID_PREFIX + child.conversationId;
          const realParent = child.depth > 1 ? realBySession.get(child.parentConversationId) : undefined;
          const parentId =
            child.depth === 1
              ? rootNode.id
              : realParent?.id ?? (AGY_SUBAGENT_ID_PREFIX + child.parentConversationId);
          const createdAt = child.createdAt ?? rootNode.createdAt;
          const updatedAt = child.updatedAt ?? createdAt;
          nextVirtual.set(id, {
            id,
            parentId,
            serverId: rootNode.serverId,
            provider: "antigravity",
            sessionId: child.conversationId,
            canonicalSession: canonicalRequestSession("antigravity", child.conversationId),
            title: child.title,
            model: child.model,
            status: child.status,
            createdAt,
            updatedAt,
            archivedAt: (realParent ?? rootNode).archivedAt !== null ? (realParent ?? rootNode).archivedAt : null,
            nativeSubagent: true,
            openAgentId: realParent?.id ?? rootNode.id,
          });
        }
      }
    }

    if (!virtualMapsEqual(virtualNodes, nextVirtual)) {
      virtualNodes = nextVirtual;
      revision++;
      view = undefined;
    }
  }

  function snapshot(): AgentTreeSnapshot {
    if (view) return view;
    const copy = new Map<string, AgentTreeNode>([...nodes, ...virtualNodes]);
    const edges = new Map<string, AgentTreeNode[]>(), descendants = new Map<string, readonly TreeChild[]>();
    for (const n of copy.values()) if (n.parentId) { const list = edges.get(n.parentId) ?? []; list.push(n); edges.set(n.parentId, list); }
    function descendantsOf(id: string) {
      const cached = descendants.get(id); if (cached) return cached;
      const seen = new Set([id]), result: TreeChild[] = [], queue = [{ id, depth: 0 }];
      for (let i = 0; i < queue.length && result.length < MAX_TREE_NODES; i++) {
        const parent = queue[i]; if (parent.depth >= MAX_DEPTH) continue;
        for (const n of edges.get(parent.id) ?? []) {
          if (seen.has(n.id)) continue; seen.add(n.id);
          const child = { ...n, depth: parent.depth + 1 }; result.push(child); queue.push(child);
          if (result.length >= MAX_TREE_NODES) break;
        }
      }
      descendants.set(id, result); return result;
    }
    const bindings = new Map<string, { id: string | null; title: string | null; subagent?: boolean }>();
    const bySession = new Map<string, { node: AgentTreeNode; children: readonly TreeChild[] }>();
    const ranked = [...copy.values()].sort(
      (a, b) =>
        Number(!a.nativeSubagent) - Number(!b.nativeSubagent) ||
        Number(!a.archivedAt) - Number(!b.archivedAt) ||
        a.updatedAt.localeCompare(b.updatedAt) ||
        a.createdAt.localeCompare(b.createdAt),
    );
    for (const node of ranked) if (node.provider && node.sessionId) {
      const entry = { node, children: descendantsOf(node.id) };
      bySession.set(treeSessionKey(node.provider, node.sessionId), entry);
      bySession.set(node.provider + "\0" + node.sessionId, entry);
      bindings.set(treeSessionKey(node.provider, node.sessionId), {
        id: node.nativeSubagent ? null : node.id,
        title: node.title,
        subagent: node.nativeSubagent ? true : !!node.parentId,
      });
    }
    return view = { revision, nodes: copy, bindings, bySession, descendantsOf };
  }
  function refreshOne(paseo: Paseo, id: string): Promise<void> {
    const existing = refreshing.get(id); if (existing) return existing;
    const pending = (async () => {
      const result = await paseo.agents.ref(id).refresh(); if (result?.agent) upsert(paseo, result.agent);
    })().finally(() => { refreshing.delete(id); });
    refreshing.set(id, pending); return pending;
  }
  function turnUpdate(paseo: Paseo, agent: TreeAgent) {
    if (stopped) return;
    // Lifecycle payloads omit persistence and labels; current() is a local memory read.
    upsert(paseo, { ...paseo.agents.ref(agent.id).current?.(), ...agent });
  }
  async function pages(paseo: Paseo, full: boolean) {
    const active = new Set<string>(); let cursor: string | undefined;
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) {
      let page;
      try { page = await paseo.agents.list({ filter: { includeBackground: true, ...(full ? { includeArchived: true } : {}) }, page: { limit: 200, cursor } }); }
      catch { try { page = await paseo.agents.list({ filter: { includeBackground: true }, page: { limit: 200, cursor } }); }
        catch { page = await paseo.agents.list({ page: { limit: 200, cursor } }); } }
      for (const { agent } of page.entries) { upsert(paseo, agent); if (!agent.archivedAt) active.add(agent.id); }
      cursor = page.pageInfo.nextCursor ?? undefined; if (!cursor || seen.has(cursor)) break; seen.add(cursor);
    }
    return active;
  }
  async function sync(paseo: Paseo, force = false): Promise<AgentTreeSnapshot> {
    if (job) return job;
    const now = Date.now(), full = !fullAt || now - fullAt >= FULL_SYNC_TTL_MS || force && now - fullAt >= 5000;
    if (stopped) return snapshot();
    if (!full && now - activeAt < ACTIVE_SYNC_TTL_MS) {
      if (force) {
        job = (async () => {
          await syncNativeSubagents();
          return snapshot();
        })().finally(() => { job = undefined; });
        return job;
      }
      return snapshot();
    }
    job = (async () => {
      const active = await pages(paseo, full);
      if (full) fullAt = Date.now();
      else {
        const missing = [...nodes.values()].filter(n => !n.archivedAt && !active.has(n.id)).slice(0, 12);
        for (let i = 0; i < missing.length; i += 4) await Promise.all(missing.slice(i,i+4).map(n => refreshOne(paseo, n.id).catch(() => {})));
      }
      await syncNativeSubagents();
      activeAt = Date.now(); return snapshot();
    })().finally(() => { job = undefined; });
    return job;
  }
  async function observe(paseo: Paseo, agent: TreeAgent): Promise<AgentTreeSnapshot> {
    if (stopped) return snapshot();
    upsert(paseo, agent);
    const node = nodes.get(agent.id);
    if (node?.provider === "antigravity" && isAgyUuid(node.sessionId)) {
      await syncNativeSubagents();
    }
    return snapshot();
  }
  return {
    sync, observe, snapshot, descendantsOf: (id: string) => snapshot().descendantsOf(id),
    async treeSessions(paseo: Paseo, rootAgentId: string, force = false): Promise<TreeContext> {
      await sync(paseo, force);
      if (!nodes.has(rootAgentId) || !nodes.get(rootAgentId)?.sessionId) { await refreshOne(paseo, rootAgentId).catch(() => {}); }
      const rootNode = nodes.get(rootAgentId);
      if (rootNode?.provider === "antigravity" && isAgyUuid(rootNode.sessionId)) {
        await syncNativeSubagents();
      }
      const snap = snapshot();
      const root = snap.nodes.get(rootAgentId), children = snap.descendantsOf(rootAgentId), sessions = new Map<string, { provider: string; session: string }>();
      for (const n of [...root ? [root] : [], ...children]) if (n.provider && n.canonicalSession && ["antigravity", "codex", "grok"].includes(n.provider))
        sessions.set(treeSessionKey(n.provider, n.canonicalSession), { provider: n.provider, session: n.canonicalSession });
      return { sessions: [...sessions.values()], tree: { agentId: rootAgentId, title: root?.title ?? null, sessionCount: sessions.size, subagentCount: children.length } };
    },
    onTurnStarted(paseo: Paseo, agent: TreeAgent) { turnUpdate(paseo, agent); },
    onTurnEnded(paseo: Paseo, agent: TreeAgent) { turnUpdate(paseo, agent); activeAt = 0; if (!stopped && !nodes.get(agent.id)?.sessionId) void refreshOne(paseo, agent.id).catch(() => {}); },
    async stop() { stopped = true; if (timer) clearTimeout(timer); await job?.catch(() => {}); await Promise.allSettled([...refreshing.values()]); await persist(); },
  };
}
export type AgentTree = ReturnType<typeof createAgentTree>;
