import type { AgentTree } from "./agent-tree";
import { existsSync, readFileSync } from "node:fs";
import type { ReportCache } from "./report";
import type { TurnObservation } from "./turn-observation";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { Member } from "../shared/performance";
import { activityPhase, thinkingSpeed, type Page, type Row } from "./performance";
import { sessionTarget } from "./sessions";
import { paseoHome } from "./ccusage";

type Paseo = PluginHandlerContext["paseo"];
type Agent = NonNullable<Page["agent"]>;
type Child = { id: string; parentSubagentId?: string | null; title?: string | null; provider: string; status: string };
type Wire = {
  connect(): Promise<void>; close(): Promise<void>; getLastServerInfoMessage(): { serverId: string } | null;
  getConnectionState(): { status: string };
  listProviderSubagents(id: string, options: { timeout: number }): Promise<{ subagents: Child[] }>;
  fetchProviderSubagentTimeline(id: string, child: string, options: { limit: number; timeout: number }):
    Promise<{ rows: Pick<Row,"item" | "timestamp">[] }>;
};
type Connect = (address: string, options: { clientId: string; clientType: "cli"; appVersion: string;
  localCredential(): string | undefined; connectTimeoutMs: number; reconnect: { enabled: boolean } }) => Wire;

// Provider-private children live on the same local daemon as the managed agent. The
// public plugin handle currently exposes their events, while the initial list lives on the CLI client.
async function nativeConnection(serverId: string): Promise<Wire | undefined> {
  const runtime = createRequire(resolve(process.argv[1]));
  let appVersion = "0.0.0";
  try {
    let directory = dirname(runtime.resolve("@getpaseo/server/daemon-control"));
    for (let depth = 0; depth < 10; depth++) {
      const file = join(directory, "package.json");
      if (existsSync(file)) { const manifest = JSON.parse(readFileSync(file, "utf8")); if (manifest.name === "@getpaseo/server" && typeof manifest.version === "string") { appVersion = manifest.version; break; } }
      const parent = dirname(directory); if (parent === directory) break; directory = parent;
    }
  } catch { /* Unknown host package: use the protocol-safe fallback. */ }
  const load = (id: string) => import(pathToFileURL(runtime.resolve(id)).href);
  const control = await load("@getpaseo/server/daemon-control");
  const home = paseoHome();
  const listen: string | undefined = (await control.readDaemonInstance(home))?.listen;
  if (!listen) return;
  const port = /^(?:(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]):)?(\d{1,5})$/.exec(listen);
  const local = port ? (listen.startsWith("[") ? "[::1]:" : "127.0.0.1:") + port[1]
    : listen.startsWith("/") || listen.startsWith("unix:///") ? listen : undefined;
  if (!local) return;
  const { createHostClient }: { createHostClient: Connect } = await load("@getpaseo/client/node");
  const wire = createHostClient(local, { clientId: "usage-roster-" + process.pid, clientType: "cli", appVersion,
    localCredential: () => control.readLocalCredentialForTarget(home, listen) ?? undefined, connectTimeoutMs: 2000, reconnect: { enabled: false } });
  try {
    await wire.connect();
    if (wire.getLastServerInfoMessage()?.serverId === serverId) return wire;
  } catch { /* A disconnected daemon has no native roster to add. */ }
  await wire.close();
}

const label = (v: unknown) => typeof v === "string" && v.trim() ? v.trim().slice(0, 160) : null;
export function executionMode(options?: Record<string, unknown>, extra?: Record<string, unknown>) {
  const tier = label(extra?.serviceTier ?? extra?.service_tier ?? options?.service_tier ?? options?.serviceTier);
  if (tier) return /^(priority|fast)$/i.test(tier) ? "Fast" : tier;
  if (extra?.fastMode === true || options?.fast_mode === true) return "Fast";
  return null;
}
function parentOf(agent: Agent, serverId: string) {
  const labels = agent.labels;
  if (labels?.["paseo.parent-server-id"] && labels["paseo.parent-server-id"] !== serverId) return null;
  return labels?.["paseo.parent-agent-id"] || null;
}
function key(provider: string, id: string) {
  const family = provider.split("/")[0];
  const uuid = family === "antigravity" && /(?:^|:agy:)([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i.exec(id);
  return family + "/" + (uuid ? uuid[1].toLowerCase() : id);
}

export function createAgentRoster(connect = nativeConnection, live?: (id: string, turn?: string) => TurnObservation | undefined,
  agyRoster?: ReportCache["agyRoster"], agentTree?: AgentTree) {
  let stopped = false;
  let pending: Promise<Wire | undefined> | undefined, retryAt = 0;
  const snapshots = new Map<string, { at: number; children: Child[] }>();
  let unsubscribe: (() => void) | undefined;
  function watch(paseo: Paseo) {
    if (stopped || unsubscribe || typeof paseo.observeEvents !== "function") return;
    const feed = paseo.observeEvents(["agent.provider_subagents.update"]);
    const off = feed.subscribe({ snapshot() { snapshots.clear(); }, update(event) {
      if (event.type !== "agent.provider_subagents.update" || event.payload.kind === "timeline") return;
      const update = event.payload;
      const owner = update.kind === "remove" ? update.parentAgentId : update.subagent.parentAgentId;
      const row = snapshots.get(owner);
      const id = update.kind === "remove" ? update.subagentId : update.subagent.id;
      const children = row?.children.filter(child => child.id !== id) ?? [];
      if (update.kind === "upsert") children.push(update.subagent);
      snapshots.set(owner, { at: row?.at ?? 0, children });
    } });
    unsubscribe = () => { off(); void feed.release().catch(() => {}); };
  }
  async function connection(serverId: string) {
    if (stopped) return;
    let wire = await pending;
    if (stopped) return;
    if (wire?.getConnectionState().status === "connected") return wire;
    if (Date.now() < retryAt) return;
    retryAt = Date.now() + 8000;
    await wire?.close().catch(() => {});
    if (stopped) return;
    pending = connect(serverId).then(async wire => {
      if (stopped) { await wire?.close(); return; }
      return wire;
    }).catch(() => undefined);
    return pending;
  }
  async function read(paseo: Paseo, id: string, scope: "session" | "active") {
    if (stopped) return { members: [], partial: true };
    watch(paseo);
    const agents = new Map<string, Agent>();
    const ref = paseo.agents.ref(id);
    const serverId = ref.address.serverId;
    let cursor: string | undefined, partial = false;
    const visited = new Set<string>();
    do {
      const result = await paseo.agents.list({ filter: { includeBackground: true }, page: { limit: 200, cursor } });
      for (const { agent } of result.entries) if (!agent.archivedAt && !agent.internal) agents.set(agent.id, agent);
      cursor = result.pageInfo.nextCursor ?? undefined;
      if (cursor && (visited.has(cursor) || visited.size >= 15)) { partial = true; break; }
      if (cursor) visited.add(cursor);
    } while (cursor);
    for (const old of snapshots.keys()) if (!agents.has(old)) snapshots.delete(old);
    const selected = new Set([id]);
    const children = new Map<string, string[]>();
    for (const a of agents.values()) {
      const parent = parentOf(a, serverId);
      if (parent) children.set(parent, [...children.get(parent) ?? [], a.id]);
      if (scope === "active" && (a.status === "running" || (a.backgroundWork?.runningCount ?? a.backgroundWork?.count ?? 0) > 0)) selected.add(a.id);
    }
    const tree = scope === "session" && agentTree ? await agentTree.sync(paseo) : undefined;
    if (tree) for (const child of tree.descendantsOf(id)) selected.add(child.id);
    if (scope === "session") for (const parent of selected) for (const child of children.get(parent) ?? []) selected.add(child);
    if (scope === "active") {
      const unknown = [];
      for (const a of agents.values()) {
        const cached = snapshots.get(a.id);
        if (cached?.children.some(c => c.status === "running")) selected.add(a.id);
        else if (!selected.has(a.id) && (!cached || Date.now() - cached.at > 120_000)) unknown.push(a);
      }
      unknown.sort((a,b) => (snapshots.get(a.id)?.at ?? 0) - (snapshots.get(b.id)?.at ?? 0));
      for (const a of unknown.slice(0, 16)) selected.add(a.id);
      if (unknown.length > 16) partial = true;
    }
    const wire = await connection(serverId);
    const members: Member[] = [];
    const aliases = new Map<string, string | null>();
    const local = [...agents.values()].some(a => a.provider.split("/")[0] === "antigravity") ? agyRoster?.() : undefined;
    const agyIds = new Map<string, string>();
    const terminal = new Set<string>();
    function request(provider: string, session?: string | null) {
      if (provider.split("/")[0] !== "antigravity" || !session) return;
      return local?.requests.get(session);
    }
    const extra: { owner: string; child: Child }[] = [];
    const selectedAgents = [...selected].map(id => agents.get(id)).filter((a): a is Agent => !!a);
    async function inspect(a: Agent) {
      const parent = parentOf(a, serverId);
      const session = sessionTarget(a).sessionId;
      if (a.provider.split("/")[0] === "antigravity" && session) agyIds.set(session.toLowerCase(), a.id);
      for (const alias of new Set([a.id, sessionTarget(a).sessionId, a.runtimeInfo?.sessionId, a.persistence?.sessionId])) {
        if (!alias) continue;
        const k = JSON.stringify([parent, key(a.provider, alias)]);
        if (!aliases.has(k)) aliases.set(k, a.id);
        else if (aliases.get(k) !== a.id) aliases.set(k, null);
      }
      const observed = live?.(a.id, a.activeTurn?.turnId);
      let rows: Row[] = [];
      if (!observed && a.status === "running" && a.activeTurn?.turnId) {
        const live = await paseo.agents.ref(a.id).timeline.refetch({ projection: "canonical", direction: "tail", limit: 32 }).catch(() => null);
        if (!live) partial = true;
        rows = live?.entries.filter(r => r.turnId === a.activeTurn?.turnId) ?? [];
      }
      members.push({ id: a.id, parent, title: a.title || a.id, provider: a.provider,
        phase: a.status === "running" && !a.pendingPermissions?.length && observed?.phase() || activityPhase(a.status, !!a.pendingPermissions?.length, rows), model: a.runtimeInfo?.model || a.model,
        mode: executionMode(a.options, a.runtimeInfo?.extra), effort: a.runtimeInfo?.thinkingOptionId || a.effectiveThinkingOptionId || a.thinkingOptionId || null,
        thinking: observed?.thinking() ?? thinkingSpeed(rows), request: request(a.provider, sessionTarget(a).sessionId) });
      if (wire) {
        let cached = snapshots.get(a.id);
        if (!cached || Date.now() - cached.at >= (a.status === "running" || cached.children.some(c => c.status === "running") || scope === "session" ? 5000 : 120_000)) {
          const listed = await wire.listProviderSubagents(a.id, { timeout: 2200 }).catch(() => null);
          if (!listed) partial = true;
          else if (!stopped && snapshots.get(a.id) === cached) {
            cached = { at: Date.now(), children: listed.subagents };
            snapshots.set(a.id, cached);
          } else cached = snapshots.get(a.id);
        }
        for (const child of cached?.children ?? []) {
          if (child.status === "running") extra.push({ owner: a.id, child });
          else if (child.provider.split("/")[0] === "antigravity") terminal.add(key(child.provider, child.id));
        }
      } else if (a.provider && /^(antigravity|codex|claude|opencode)(\/|$)/.test(a.provider)) partial = true;
    }
    for (let i = 0; i < selectedAgents.length; i += 6) await Promise.all(selectedAgents.slice(i,i+6).map(inspect));
    const nativeId = (owner: string, c: Child, childId: string) =>
      aliases.get(JSON.stringify([owner, key(c.provider, childId)])) || JSON.stringify([owner, c.provider, childId]);
    for (let i = 0; i < extra.length; i += 6) await Promise.all(extra.slice(i,i+6).map(async ({ owner, child }) => {
      const childId = nativeId(owner, child, child.id);
      if (child.provider.split("/")[0] === "antigravity") agyIds.set(key(child.provider, child.id).slice("antigravity/".length), childId);
      if (members.some(m => m.id === childId)) return;
      const result = await wire?.fetchProviderSubagentTimeline(owner, child.id, { limit: 32, timeout: 2200 }).catch(() => undefined);
      if (!result) partial = true;
      const rows = result?.rows ?? [];
      members.push({ id: childId, parent: child.parentSubagentId ? nativeId(owner, child, child.parentSubagentId) : owner,
        title: child.title || child.id, phase: activityPhase(child.status, false, rows), provider: child.provider,
        model: null, mode: null, effort: null, thinking: thinkingSpeed(rows), request: request(child.provider, key(child.provider, child.id).slice("antigravity/".length)) });
    }));
    if (local) {
      // A stock AGY provider may not publish internal workers. Anchor each database parent chain to
      // a managed or native agent, keeping provider terminal events authoritative over disk snapshots.
      if (scope === "active") for (const a of agents.values()) {
        const session = a.provider.split("/")[0] === "antigravity" && sessionTarget(a).sessionId;
        if (session && !agyIds.has(session)) agyIds.set(session.toLowerCase(), a.id);
      }
      const seen = new Set<string>();
      function append(id: string, depth = 0): string | undefined {
        const existing = agyIds.get(id);
        if (existing) return existing;
        if (depth >= 64 || seen.has(id) || terminal.has("antigravity/" + id)) return;
        seen.add(id);
        const worker = local!.activities.get(id);
        if (!worker) return;
        const parent = append(worker.parent, depth + 1);
        if (!parent) return;
        const age = Date.now() - worker.at;
        const phase = age < 0 || age > 300_000 ? "idle" : worker.phase;
        const memberId = "agy-worker/" + id;
        members.push({ id: memberId, parent, title: "AGY · " + id.slice(0,8), provider: "antigravity",
          phase, model: worker.model || null, mode: null, effort: null, thinking: null, request: request("antigravity", id) });
        agyIds.set(id, memberId);
        return memberId;
      }
      for (const [id, w] of local.activities) {
        if (w.phase !== "idle" && Date.now() - w.at <= 300_000 && w.at <= Date.now()) append(id);
      }
    }
    if (tree) {
      for (const n of tree.descendantsOf(id)) if (n.archivedAt && !members.some(m => m.id === n.id)) {
        members.push({ id: n.id, parent: n.parentId, title: n.title || n.id, provider: n.provider ?? "unknown",
          phase: "archived", model: n.model, mode: null, effort: null, thinking: null, request: request(n.provider ?? "", n.sessionId) });
      }
    }
    const ordered = members.filter(m => scope === "session" || m.phase !== "idle").sort((a,b) =>
      Number(b.id === id) - Number(a.id === id) || Number(!!a.parent) - Number(!!b.parent) || a.title.localeCompare(b.title));
    return { members: ordered, partial };
  }
  return { read, async stop() { stopped = true; unsubscribe?.(); unsubscribe = undefined; snapshots.clear(); const closing = pending; pending = undefined; retryAt = 0; await (await closing)?.close(); } };
}
