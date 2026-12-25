import type { AgentTree } from "./agent-tree";
import { existsSync, readFileSync } from "node:fs";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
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

type SubagentRow = Pick<Row, "item" | "timestamp">;

function parsePort(raw: string): number | undefined {
  if (!/^\d{1,5}$/.test(raw)) return;
  const port = Number(raw);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : undefined;
}

function canonicalIpv6(ip: string): string | undefined {
  if (isIP(ip) !== 6) return;
  try {
    return new URL(`http://[${ip}]/`).hostname.slice(1, -1).toLowerCase();
  } catch {
    return;
  }
}

export function resolveLocalListenAddress(
  listen: string | undefined,
  interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces(),
): string | undefined {
  if (typeof listen !== "string") return;
  const trimmed = listen.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) return;
  if (trimmed.startsWith("/") || trimmed.startsWith("unix:///")) return trimmed;

  const barePort = parsePort(trimmed);
  if (barePort !== undefined) return `127.0.0.1:${barePort}`;

  const ipv6Match = /^\[([^\]]+)\]:(\d{1,5})$/.exec(trimmed);
  if (ipv6Match) {
    const port = parsePort(ipv6Match[2]!);
    if (port === undefined) return;
    const rawHost = ipv6Match[1]!.trim();
    const parts = rawHost.split("%");
    if (parts.length > 2) return;
    const [rawIp = "", zone] = parts;
    const target = canonicalIpv6(rawIp);
    if (!target) return;
    if (!zone && (target === "::1" || target === "::")) return `[::1]:${port}`;
    if (zone && !/^[A-Za-z0-9._-]+$/.test(zone)) return;
    for (const [ifaceName, addrs] of Object.entries(interfaces)) {
      for (const addr of addrs ?? []) {
        if (addr.family !== "IPv6" && (addr.family as unknown) !== 6) continue;
        const [ifaceIp = "", ifaceZone] = addr.address.split("%");
        if (canonicalIpv6(ifaceIp) !== target) continue;
        if (!zone || zone === ifaceName || zone === ifaceZone || (addr.scopeid !== undefined && String(addr.scopeid) === zone)) {
          return `[${rawHost}]:${port}`;
        }
      }
    }
    return;
  }

  const hostPortMatch = /^([^:\s/@?#]+):(\d{1,5})$/.exec(trimmed);
  if (!hostPortMatch) return;
  const port = parsePort(hostPortMatch[2]!);
  if (port === undefined) return;
  const host = hostPortMatch[1]!.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "0.0.0.0") return `127.0.0.1:${port}`;
  if (isIP(host) !== 4) return;
  if (host.startsWith("127.")) return `${host}:${port}`;
  for (const addrs of Object.values(interfaces)) {
    for (const addr of addrs ?? []) {
      if ((addr.family === "IPv4" || (addr.family as unknown) === 4) && addr.address === host) {
        return `${host}:${port}`;
      }
    }
  }
  return;
}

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
  const local = resolveLocalListenAddress(listen);
  if (!listen || !local) return;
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
  let disposed = false;
  let paused = false;
  let generation = 0;
  let pending: Promise<Wire | undefined> | undefined, retryAt = 0;
  const snapshots = new Map<string, { at: number; children: Child[] }>();
  const eventTimelines = new Map<string, SubagentRow[]>();
  let unsubscribe: (() => void) | undefined;
  const timelineKey = (owner: string, childId: string) => owner + "\0" + childId;
  function pruneTimelinesForOwner(owner: string, keep?: Set<string>) {
    const prefix = owner + "\0";
    for (const k of eventTimelines.keys()) {
      if (k.startsWith(prefix) && (!keep || !keep.has(k.slice(prefix.length)))) {
        eventTimelines.delete(k);
      }
    }
  }
  function watch(paseo: Paseo, epoch: number) {
    if (disposed || paused || unsubscribe || typeof paseo.observeEvents !== "function") return;
    const feed = paseo.observeEvents(["agent.provider_subagents.update"]);
    const off = feed.subscribe({
      snapshot() {
        if (disposed || paused || epoch !== generation) return;
        snapshots.clear();
        eventTimelines.clear();
      },
      update(event) {
        if (disposed || paused || epoch !== generation) return;
        if (event.type !== "agent.provider_subagents.update") return;
        const update = event.payload;
        if (update.kind === "timeline") {
          const tk = timelineKey(update.parentAgentId, update.subagentId);
          const list = eventTimelines.get(tk) ?? [];
          list.push({ item: update.item, timestamp: update.timestamp } as SubagentRow);
          if (list.length > 32) list.splice(0, list.length - 32);
          eventTimelines.delete(tk);
          eventTimelines.set(tk, list);
          if (eventTimelines.size > 256) eventTimelines.delete(eventTimelines.keys().next().value!);
          return;
        }
        const owner = update.kind === "remove" ? update.parentAgentId : update.subagent.parentAgentId;
        const row = snapshots.get(owner);
        const id = update.kind === "remove" ? update.subagentId : update.subagent.id;
        const children = row?.children.filter(child => child.id !== id) ?? [];
        if (update.kind === "upsert") {
          children.push(update.subagent);
          if (update.subagent.status !== "running") eventTimelines.delete(timelineKey(owner, id));
        } else {
          eventTimelines.delete(timelineKey(owner, id));
        }
        snapshots.set(owner, { at: row?.at ?? 0, children });
      },
    });
    unsubscribe = () => { off(); void feed.release().catch(() => {}); };
  }
  async function connection(serverId: string, epoch: number) {
    if (disposed || paused || epoch !== generation) return;
    let wire = await pending;
    if (disposed || paused || epoch !== generation) return;
    if (wire?.getConnectionState().status === "connected") return wire;
    if (Date.now() < retryAt) return;
    retryAt = Date.now() + 8000;
    await wire?.close().catch(() => {});
    if (disposed || paused || epoch !== generation) return;
    const attempt = connect(serverId).then(async wire => {
      if (disposed || paused || epoch !== generation) { await wire?.close().catch(() => {}); return; }
      return wire;
    }).catch(() => undefined);
    pending = attempt;
    return attempt;
  }
  async function teardown() {
    generation++;
    unsubscribe?.();
    unsubscribe = undefined;
    snapshots.clear();
    eventTimelines.clear();
    const closing = pending;
    pending = undefined;
    retryAt = 0;
    await (await closing)?.close().catch(() => {});
  }
  async function read(paseo: Paseo, id: string, scope: "session" | "active" = "session") {
    if (disposed) return { members: [], partial: true };
    if (paused) return { members: [], partial: false };
    const epoch = generation;
    watch(paseo, epoch);
    const agents = new Map<string, Agent>();
    const ref = paseo.agents.ref(id);
    const serverId = ref.address.serverId;
    let cursor: string | undefined, partial = false;
    const visited = new Set<string>();
    do {
      const result = await paseo.agents.list({ filter: { includeBackground: true }, page: { limit: 200, cursor } });
      if (disposed || paused || epoch !== generation) return { members: [], partial: disposed };
      for (const { agent } of result.entries) if (!agent.archivedAt && !agent.internal) agents.set(agent.id, agent);
      cursor = result.pageInfo.nextCursor ?? undefined;
      if (cursor && (visited.has(cursor) || visited.size >= 15)) { partial = true; break; }
      if (cursor) visited.add(cursor);
    } while (cursor);
    for (const old of snapshots.keys()) if (!agents.has(old)) {
      snapshots.delete(old);
      pruneTimelinesForOwner(old);
    }
    const selected = new Set([id]);
    const children = new Map<string, string[]>();
    for (const a of agents.values()) {
      const parent = parentOf(a, serverId);
      if (parent) children.set(parent, [...children.get(parent) ?? [], a.id]);
      if (scope === "active" && (a.status === "running" || (a.backgroundWork?.runningCount ?? a.backgroundWork?.count ?? 0) > 0)) selected.add(a.id);
    }
    const tree = scope === "session" && agentTree ? await agentTree.sync(paseo) : undefined;
    if (disposed || paused || epoch !== generation) return { members: [], partial: disposed };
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
    const wire = await connection(serverId, epoch);
    if (disposed || paused || epoch !== generation) return { members: [], partial: disposed };
    const members: Member[] = [];
    const aliases = new Map<string, string | null>();
    const hasAgyAgent =
      [...agents.values()].some(a => a.provider.split("/")[0] === "antigravity" || sessionTarget(a).provider === "antigravity") ||
      Boolean(tree && tree.descendantsOf(id).some(n => n.provider === "antigravity"));
    const local = hasAgyAgent ? agyRoster?.() : undefined;
    const agyIds = new Map<string, string>();
    const terminal = new Set<string>();
    function request(provider: string, session?: string | null) {
      if (provider.split("/")[0] !== "antigravity" || !session) return;
      return local?.requests.get(session) ?? local?.requests.get(session.toLowerCase());
    }
    const extra: { owner: string; child: Child }[] = [];
    const selectedAgents = [...selected].map(id => agents.get(id)).filter((a): a is Agent => !!a);
    async function inspect(a: Agent) {
      if (disposed || paused || epoch !== generation) return;
      const parent = parentOf(a, serverId);
      const target = sessionTarget(a);
      const session = target.sessionId;
      if ((a.provider.split("/")[0] === "antigravity" || target.provider === "antigravity") && session) {
        agyIds.set(session.toLowerCase(), a.id);
      }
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
        if (disposed || paused || epoch !== generation) return;
        if (!live) partial = true;
        rows = live?.entries.filter(r => r.turnId === a.activeTurn?.turnId) ?? [];
      }
      members.push({ id: a.id, parent, title: a.title || a.id, provider: a.provider,
        phase: a.status === "running" && !a.pendingPermissions?.length && observed?.phase() || activityPhase(a.status, !!a.pendingPermissions?.length, rows), model: a.runtimeInfo?.model || a.model,
        mode: executionMode(a.options, a.runtimeInfo?.extra), effort: a.runtimeInfo?.thinkingOptionId || a.effectiveThinkingOptionId || a.thinkingOptionId || null,
        thinking: observed?.thinking() ?? thinkingSpeed(rows), request: request(a.provider, sessionTarget(a).sessionId) });
      let cached = snapshots.get(a.id);
      if (wire) {
        if (!cached || Date.now() - cached.at >= (a.status === "running" || cached.children.some(c => c.status === "running") || scope === "session" ? 5000 : 120_000)) {
          let listed;
          try { listed = await wire.listProviderSubagents(a.id, { timeout: 2200 }); }
          catch { /* Older CLI clients may lack this optional method. */ }
          if (disposed || paused || epoch !== generation) return;
          if (!listed) {
            cached = snapshots.get(a.id);
            if (scope === "active") partial = true;
          } else if (snapshots.get(a.id) === cached) {
            cached = { at: Date.now(), children: listed.subagents };
            snapshots.set(a.id, cached);
            pruneTimelinesForOwner(a.id, new Set(listed.subagents.filter(c => c.status === "running").map(c => c.id)));
          } else cached = snapshots.get(a.id);
        }
      } else if (scope === "active" && a.provider && /^(antigravity|codex|claude|opencode)(\/|$)/.test(a.provider)) {
        partial = true;
      }
      for (const child of cached?.children ?? []) {
        if (child.status === "running") extra.push({ owner: a.id, child });
        else if (child.provider.split("/")[0] === "antigravity") terminal.add(key(child.provider, child.id));
      }
    }
    for (let i = 0; i < selectedAgents.length; i += 6) await Promise.all(selectedAgents.slice(i,i+6).map(inspect));
    if (disposed || paused || epoch !== generation) return { members: [], partial: disposed };
    const nativeId = (owner: string, c: Child, childId: string) =>
      aliases.get(JSON.stringify([owner, key(c.provider, childId)])) || JSON.stringify([owner, c.provider, childId]);
    for (let i = 0; i < extra.length; i += 6) await Promise.all(extra.slice(i,i+6).map(async ({ owner, child }) => {
      if (disposed || paused || epoch !== generation) return;
      const childId = nativeId(owner, child, child.id);
      if (child.provider.split("/")[0] === "antigravity") agyIds.set(key(child.provider, child.id).slice("antigravity/".length), childId);
      if (members.some(m => m.id === childId)) return;
      const result = wire
        ? await wire.fetchProviderSubagentTimeline(owner, child.id, { limit: 32, timeout: 2200 }).catch(() => undefined)
        : undefined;
      if (disposed || paused || epoch !== generation) return;
      const events = eventTimelines.get(timelineKey(owner, child.id));
      if (!result && (scope === "active" || wire && !events?.length)) partial = true;
      const rows = result?.rows ?? events ?? [];
      members.push({ id: childId, parent: child.parentSubagentId ? nativeId(owner, child, child.parentSubagentId) : owner,
        title: child.title || child.id, phase: activityPhase(child.status, false, rows), provider: child.provider,
        model: null, mode: null, effort: null, thinking: thinkingSpeed(rows), request: request(child.provider, key(child.provider, child.id).slice("antigravity/".length)) });
    }));
    if (disposed || paused || epoch !== generation) return { members: [], partial: disposed };
    if (scope === "session" && tree) {
      const now = Date.now();
      for (const n of tree.descendantsOf(id)) {
        if (!n.nativeSubagent || !n.sessionId) continue;
        const lowerSession = n.sessionId.toLowerCase();
        if (agyIds.has(lowerSession) || members.some(m => m.id === n.id)) continue;
        const worker = local?.activities.get(lowerSession);
        const freshWorker = worker && now - worker.at <= 300_000 && worker.at <= now ? worker : undefined;
        const phase: Member["phase"] = n.archivedAt
          ? "archived"
          : freshWorker && freshWorker.phase !== "idle"
            ? freshWorker.phase
            : n.status === "running"
              ? "working"
              : "idle";
        members.push({
          id: n.id,
          parent: n.parentId,
          title: n.title || n.sessionId.slice(0, 8),
          provider: n.provider ?? "antigravity",
          phase,
          model: freshWorker?.model || n.model,
          mode: null,
          effort: null,
          thinking: null,
          request: request(n.provider ?? "antigravity", n.sessionId),
        });
        agyIds.set(lowerSession, n.id);
      }
    }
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
  return {
    read,
    async pause() {
      paused = true;
      await teardown();
    },
    resume() {
      if (!disposed) paused = false;
    },
    async stop() {
      disposed = true;
      paused = true;
      await teardown();
    },
  };
}
