import type { AgentTree, AgentTreeSnapshot, AgentTreeNode } from "./agent-tree";
import { canonicalRequestSession } from "../shared/requests";
import { addUsage, EMPTY_USAGE, mergeModelUsages, type SessionTreeDetail } from "../shared/usage";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { PARENT_AGENT_LABEL, type SessionMatch, type SessionUsage, type sessionDetailRpc, type sessionUsageRpc } from "../shared/usage";
import { createCodexSessionReader } from "./codex-session";
import type { ReportCache } from "./report";

type PaseoApi = PluginHandlerContext["paseo"];
type Agent = NonNullable<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["current"]>>;

// A provider session id rarely changes once an agent has one; a resume or refresh can replace it.
const SESSION_ID_TTL_MS = 5 * 60_000;
const MAX_SESSION_IDS = 1000;
const MAX_REFRESHED = 32;

interface CachedSessionId {
  /** null: the agent has no provider session yet. */
  sessionId: string | null;
  provider?: string;
  child?: boolean;
  createdAt?: string;
  at: number;
}

const antigravityPersistence = z
  .object({
    version: z.literal(1),
    // ACP stores sessionId. Saved agents from the stream-json provider use conversationId.
    data: z.union([
      z.object({ sessionId: z.string().min(1) }),
      z.object({ conversationId: z.string().min(1) }),
    ]),
  })
  .transform(({ data }) => ("sessionId" in data ? data.sessionId : data.conversationId));
const PLUGIN_SESSION_PREFIX = "plugin:";

function antigravityConversationId(sessionId: string, metadata: unknown): string | null {
  const saved = antigravityPersistence.safeParse(metadata);
  if (saved.success) return saved.data;
  if (!sessionId.startsWith(PLUGIN_SESSION_PREFIX)) return sessionId || null;

  // Paseo also serializes the provider persistence in the session id.
  try {
    const parsed = antigravityPersistence.safeParse(
      JSON.parse(sessionId.slice(PLUGIN_SESSION_PREFIX.length)),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Paseo agents carry their provider's session handle: a Claude Code session UUID, which is
 * ccusage's session key, or a Codex thread id, which ends ccusage's rollout file name
 * (`rollout-<time>-<thread id>`, sometimes under a `YYYY/MM/DD/` path).
 */
export function sessionKeyMatches(ccusageId: string, providerSessionId: string): boolean {
  if (ccusageId === providerSessionId) return true;
  return ccusageId.endsWith(`-${providerSessionId}`) || ccusageId.endsWith(`/${providerSessionId}`);
}

export function sessionTarget(agent: Partial<Pick<Agent, "persistence" | "provider" | "labels" | "createdAt">> | undefined): CachedSessionId {
  const persistence = agent?.persistence;
  const provider = persistence?.provider ?? agent?.provider;
  const sessionId = persistence && provider === "antigravity" && !persistence.nativeHandle
    ? antigravityConversationId(persistence.sessionId, persistence.metadata?.pluginProviderPersistence)
    : persistence?.nativeHandle || persistence?.sessionId || null;
  return { sessionId, provider, child: !!agent?.labels?.[PARENT_AGENT_LABEL], createdAt: agent?.createdAt, at: Date.now() };
}

function contextOf(usage: Agent["lastUsage"]) {
  const used = usage?.contextWindowUsedTokens;
  const limit = usage?.contextWindowMaxTokens;
  const validUsed = typeof used === "number" && Number.isSafeInteger(used) && used >= 0 ? used : undefined;
  const validLimit = typeof limit === "number" && Number.isSafeInteger(limit) && limit > 0 ? limit : undefined;
  return validUsed === undefined && validLimit === undefined ? undefined : { used: validUsed, limit: validLimit };
}

function latestCodexRequest(usage: Agent["lastUsage"]) {
  const input = usage?.inputTokens;
  const output = usage?.outputTokens;
  if (typeof input !== "number" || typeof output !== "number" ||
    !Number.isSafeInteger(input) || !Number.isSafeInteger(output) || input < 0 || output < 0 || !input && !output) return;
  const cached = usage?.cachedInputTokens;
  const cacheReadTokens = typeof cached === "number" && Number.isSafeInteger(cached)
    ? Math.min(Math.max(cached, 0), input) : 0;
  return {
    inputTokens: input - cacheReadTokens, outputTokens: output, cacheReadTokens,
    cacheCreationTokens: 0, totalTokens: input + output, cost: null,
  };
}

// Each suffix is indexed once per immutable report snapshot, preserving first-match order.
const lookups = new WeakMap<readonly SessionUsage[], { length: number; index: Map<string, SessionUsage> }>();
export function findSession(sessions: readonly SessionUsage[], provider: string | undefined, id: string): SessionUsage | undefined {
  const cached = lookups.get(sessions);
  let index = cached?.length === sessions.length ? cached.index : undefined;
  if (!index) {
    index = new Map();
    const put = (key: string, row: SessionUsage) => { if (!index!.has(key)) index!.set(key, row); };
    for (const row of sessions) {
      put(row.agent + "\0exact\0" + row.id, row);
      const aliases = new Set([row.id]);
      for (let i = 0; i < row.id.length; i++) if (row.id[i] === "-" || row.id[i] === "/") aliases.add(row.id.slice(i + 1));
      for (const alias of aliases) { put("*\0" + alias, row); put(row.agent + "\0" + alias, row); }
    }
    lookups.set(sessions, { length: sessions.length, index });
  }
  return index.get((provider === "antigravity" ? "antigravity\0exact" : provider === "codex" ? "codex" : "*") + "\0" + id);
}

function treeRows(snapshot: AgentTreeSnapshot, id: string, get: (node: AgentTreeNode) => SessionUsage | undefined): SessionUsage[] {
  const children = snapshot.descendantsOf(id);
  const seen = new Set<string>(), rows: SessionUsage[] = [];
  for (const node of [...snapshot.nodes.has(id) ? [snapshot.nodes.get(id)!] : [], ...children]) {
    if (!node.provider || !node.sessionId) continue;
    const key = node.provider + "\0" + canonicalRequestSession(node.provider, node.sessionId);
    if (seen.has(key)) continue; seen.add(key);
    const row = get(node); if (row) rows.push(row);
  }
  return rows;
}

export function aggregateTree(snapshot: AgentTreeSnapshot, id: string, get: (node: AgentTreeNode) => SessionUsage | undefined): SessionTreeDetail | undefined {
  const children = snapshot.descendantsOf(id); if (!children.length) return;
  const rows = treeRows(snapshot, id, get);
  return { usage: rows.reduce((sum, row) => addUsage(sum, row.usage), EMPTY_USAGE), models: mergeModelUsages(rows.map(r => r.models)),
    subagentCount: children.length, activeCount: children.filter(n => !n.archivedAt).length, archivedCount: children.filter(n => !!n.archivedAt).length,
    children: children.map(n => { const row = get(n); return { agentId: n.id, parentAgentId: n.parentId, depth: n.depth,
      title: n.title, provider: n.provider, sessionId: n.sessionId, model: n.model, status: n.status,
      archived: !!n.archivedAt, lastActivity: row?.lastActivity ?? n.updatedAt, usage: row?.usage ?? null }; }) };
}

export function createSessionMatcher(cache: Pick<ReportCache, "sessions"> & Partial<Pick<ReportCache, "refreshSession">>, agentTree?: AgentTree) {
  const sessionIds = new Map<string, CachedSessionId>();
  const updated = new Map<string, { session: SessionUsage; at: number }>();
  const refreshing = new Map<string, Promise<void>>();
  const readCodex = createCodexSessionReader();
  const lastChecked = new Map<string, number>();
  let checkedOrder = 0;
  function rememberCheck(key: string) {
    lastChecked.delete(key);
    // Break same-millisecond ties so repeated detail calls rotate fairly even on fast reads.
    lastChecked.set(key, checkedOrder = Math.max(Date.now(), checkedOrder + 1));
    if (lastChecked.size > 512) lastChecked.delete(lastChecked.keys().next().value!);
  }

  async function providerSession(paseo: PaseoApi, agentId: string): Promise<CachedSessionId> {
    const cached = sessionIds.get(agentId);
    if (cached && Date.now() - cached.at < (cached.sessionId ? SESSION_ID_TTL_MS : 10_000)) {
      return cached;
    }
    const result = await paseo.agents.ref(agentId).refresh();
    return remember(agentId, sessionTarget(result?.agent));
  }

  function remember(agentId: string, entry: CachedSessionId) {
    sessionIds.delete(agentId);
    if (sessionIds.size >= MAX_SESSION_IDS) sessionIds.delete(sessionIds.keys().next().value!);
    sessionIds.set(agentId, entry);
    return entry;
  }

  function refreshUsage(key: string, read: () => Promise<SessionUsage | undefined>) {
    let job = refreshing.get(key);
    if (!job) {
      job = read().then((session) => {
        if (!session) return;
        updated.delete(key);
        updated.set(key, { session, at: Date.now() });
        if (updated.size > MAX_REFRESHED) updated.delete(updated.keys().next().value!);
      }).finally(() => { refreshing.delete(key); });
      refreshing.set(key, job);
    }
    return job;
  }

  function match(
    agentId: string,
    target: CachedSessionId | null,
    sessions: SessionUsage[],
  ): SessionMatch {
    const sessionId = target?.sessionId;
    if (!sessionId) return { status: "unknown", agentId };
    let session = findSession(sessions, target.provider, sessionId);
    const refreshed = updated.get(`${target.provider}:${sessionId}`)?.session;
    if (refreshed) {
      const recordedAt = Date.parse(refreshed.lastActivity ?? "") || 0;
      const indexedAt = Date.parse(session?.lastActivity ?? "") || 0;
      const usedMoreTokens = refreshed.usage.totalTokens > (session?.usage.totalTokens ?? 0);
      // Keep a priced Codex row once the report covers the same activity.
      const newer = refreshed.recorded
        ? recordedAt > indexedAt && usedMoreTokens
        : recordedAt > indexedAt || (recordedAt === indexedAt && usedMoreTokens);
      if (!session || newer) session = refreshed;
    }
    return session
      ? { status: "matched", agentId, providerSessionId: sessionId, session }
      : {
        status: "pending", agentId, providerSessionId: sessionId,
        canRefresh: target.provider === "antigravity" ? true : undefined,
      };
  }

  function nodeTarget(n: AgentTreeNode | undefined): CachedSessionId | null {
    return n ? { sessionId: n.sessionId, provider: n.provider ?? undefined, child: !!n.parentId, createdAt: n.createdAt, at: Date.now() } : null;
  }
  function rowFor(n: AgentTreeNode, sessions: SessionUsage[]) {
    const target = nodeTarget(n); if (!target) return;
    const found = match(n.id, target, sessions); return found.status === "matched" ? found.session : undefined;
  }

  return {
    async resolve(
      { agentIds }: RpcInput<typeof sessionUsageRpc>,
      paseo: PaseoApi,
    ): Promise<RpcOutput<typeof sessionUsageRpc>> {
      const snapshot = agentTree ? await agentTree.sync(paseo) : undefined;
      const sessions = await cache.sessions(false);
      const unique = [...new Set(agentIds)];
      const targets = await Promise.all(
        unique.map((agentId) => {
          const node = snapshot?.nodes.get(agentId);
          return node?.sessionId ? Promise.resolve(nodeTarget(node)) : providerSession(paseo, agentId).catch(() => null);
        }),
      );
      return {
        generatedAt: Date.now(),
        sessions: unique.map((agentId, index) => {
          const current = match(agentId, targets[index] ?? null, sessions);
          const subagentCount = snapshot?.descendantsOf(agentId).length ?? 0;
          if (!snapshot || !subagentCount || current.status === "unknown") return current;
          // Capsules need only totals: avoid allocating child detail rows and model tables here.
          const treeUsage = treeRows(snapshot, agentId, n => rowFor(n, sessions)).reduce((sum, row) => addUsage(sum, row.usage), EMPTY_USAGE);
          return current.status === "matched" || treeUsage.totalTokens > 0 ? { ...current, treeUsage, subagentCount } : current;
        }),
      };
    },
    async detail(
      { agentId, refresh }: RpcInput<typeof sessionDetailRpc>,
      paseo: PaseoApi,
    ): Promise<RpcOutput<typeof sessionDetailRpc>> {
      const snapshot = agentTree ? await agentTree.sync(paseo, Boolean(refresh)) : undefined;
      const result = await paseo.agents.ref(agentId).refresh();
      const checkedAt = Date.now();
      const target = result ? remember(agentId, sessionTarget(result.agent))
        : sessionIds.get(agentId) ?? sessionTarget(undefined);
      const sessions = await cache.sessions(false);
      const { sessionId, provider } = target;
      const key = `${provider}:${sessionId}`;
      const readAntigravity = cache.refreshSession;
      const archivedAt = result?.agent.archivedAt ?? snapshot?.nodes.get(agentId)?.archivedAt;
      const immutable = !!archivedAt && !!sessionId &&
        (!!findSession(sessions, provider, sessionId) || (updated.get(key)?.at ?? 0) >= Date.parse(archivedAt));
      if (!immutable && refresh && provider === "antigravity" && sessionId && readAntigravity) {
        await refreshUsage(key, () => readAntigravity(sessionId));
      }
      if (!immutable && provider === "codex" && target.child && sessionId) {
        const indexed = findSession(sessions, provider, sessionId);
        await refreshUsage(key, () => readCodex(sessionId, target.createdAt, indexed?.id)).catch(() => {});
      }
      if (snapshot) {
        const candidates = snapshot.descendantsOf(agentId).filter(n => {
          if (!n.sessionId || !n.provider) return false;
          if (!n.archivedAt) return true;
          const cached = updated.get(`${n.provider}:${n.sessionId}`);
          if (findSession(sessions, n.provider, n.sessionId) || cached && cached.at >= Date.parse(n.archivedAt)) return false;
          return Boolean(refresh);
        }).sort((a, b) => (lastChecked.get(`${a.provider}:${a.sessionId}`) ?? 0) -
          (lastChecked.get(`${b.provider}:${b.sessionId}`) ?? 0)).slice(0, 16);
        for (let i = 0; i < candidates.length; i += 4) await Promise.all(candidates.slice(i,i+4).map(async n => {
          const key = `${n.provider}:${n.sessionId}`;
          rememberCheck(key);
          if (n.provider === "antigravity" && readAntigravity) await refreshUsage(key, () => readAntigravity(n.sessionId!));
          if (n.provider === "codex") await refreshUsage(key, () => readCodex(n.sessionId!, n.createdAt, findSession(sessions, n.provider ?? undefined, n.sessionId!)?.id));
        }));
      }
      const tree = snapshot && aggregateTree(snapshot, agentId, n => rowFor(n, sessions));
      const current = match(agentId, target, sessions);
      return {
        match: current,
        tree,
        latestRequest: provider === "codex" && target.child && current.status !== "matched"
          ? latestCodexRequest(result?.agent.lastUsage) : undefined,
        context: contextOf(result?.agent.lastUsage),
        checkedAt,
        usageCheckedAt: sessionId ? updated.get(key)?.at : undefined,
      };
    },
    /** A turn can start a new provider session; look the id up again next time. */
    forget(agentId: string) {
      sessionIds.delete(agentId);
    },
  };
}
