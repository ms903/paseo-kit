import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, networkInterfaces } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";

type Paseo = PluginHandlerContext["paseo"];
export type ProviderChild = { id: string; provider: string; status: string };
// The plugin installer resolves static type imports too. The local snapshot adapter
// uses the copy of the client shipped with the daemon and needs no npm installation.
type Client = {
  connect(): Promise<void>;
  close(): Promise<void>;
  getLastServerInfoMessage(): { serverId: string } | null;
  getConnectionState(): { status: string };
  listProviderSubagents(agentId: string, options: { timeout: number }): Promise<{ subagents: ProviderChild[] }>;
};
type Connect = (target: string, options: {
  clientId: string; clientType: "cli"; appVersion: string;
  localCredential(): string | undefined; connectTimeoutMs: number; reconnect: { enabled: boolean };
}) => Client;
type Control = {
  readDaemonInstance(home: string): Promise<{ listen?: string } | null>;
  readLocalCredentialForTarget(home: string, target: string): string | null;
};

function normalizeIp(address: string): string {
  const stripped = address.trim().replace(/^\[|\]$/g, "").split("%")[0]!.toLowerCase();
  if (stripped.includes(":")) {
    try {
      return new URL(`http://[${stripped}]`).hostname.slice(1, -1).toLowerCase();
    } catch {
      return stripped;
    }
  }
  return stripped;
}

function localInterfaceAddresses(interfaces: ReturnType<typeof networkInterfaces>): Set<string> {
  const addresses = new Set<string>();
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry?.address) addresses.add(normalizeIp(entry.address));
    }
  }
  return addresses;
}

/**
 * Resolves a daemon `listen` address to a safe local connection target. Allows loopback,
 * wildcard binds, unix sockets, and IPv4/IPv6 addresses assigned to a local network interface
 * (such as a Tailscale IP) while rejecting external hosts.
 */
export function resolveLocalListenTarget(
  listen: string,
  interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces(),
): string | undefined {
  const trimmed = listen.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("unix:///") || trimmed.startsWith("/")) return trimmed;
  const raw = trimmed.startsWith("tcp://") ? trimmed.slice("tcp://".length) : trimmed;
  const portOnly = /^(\d{1,5})$/.exec(raw);
  if (portOnly) {
    const port = Number(portOnly[1]);
    return port >= 1 && port <= 65535 ? `127.0.0.1:${port}` : undefined;
  }
  const ipv6 = /^\[([^\]]+)\]:(\d{1,5})$/.exec(raw);
  if (ipv6) {
    const host = ipv6[1]!;
    const port = Number(ipv6[2]);
    if (port < 1 || port > 65535) return undefined;
    const normalized = normalizeIp(host);
    if (normalized === "::1" || normalized === "::") return `[::1]:${port}`;
    if (localInterfaceAddresses(interfaces).has(normalized)) return `[${host}]:${port}`;
    return undefined;
  }
  const ipv4OrHost = /^([^[\]:/]+):(\d{1,5})$/.exec(raw);
  if (ipv4OrHost) {
    const host = ipv4OrHost[1]!;
    const port = Number(ipv4OrHost[2]);
    if (port < 1 || port > 65535) return undefined;
    const lower = host.toLowerCase();
    if (lower === "127.0.0.1" || lower === "localhost" || lower === "0.0.0.0") return `127.0.0.1:${port}`;
    if (localInterfaceAddresses(interfaces).has(normalizeIp(host))) return `${host}:${port}`;
    return undefined;
  }
  return undefined;
}

// Paseo 0.18 exposes provider lifecycle events to plugins. Its list operation is on
// the daemon client used by the CLI. Read that snapshot on cold start and reconnect.
async function connectLocal(serverId: string): Promise<Client | undefined> {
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
  const control: Control = await load("@getpaseo/server/daemon-control");
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  const listen = (await control.readDaemonInstance(home))?.listen;
  if (!listen) return;
  const target = resolveLocalListenTarget(listen);
  if (!target) return;
  const { createHostClient: create }: { createHostClient: Connect } = await load("@getpaseo/client/node");
  const client = create(target, {
    clientId: "workspace-sessions-" + process.pid, clientType: "cli", appVersion,
    localCredential: () => control.readLocalCredentialForTarget(home, listen) ?? undefined,
    connectTimeoutMs: 2500, reconnect: { enabled: false },
  });
  try {
    await client.connect();
    if (client.getLastServerInfoMessage()?.serverId !== serverId) throw new Error("Different daemon");
    return client;
  } catch {
    await client.close();
  }
}

export function providerActivity() {
  let raw: Promise<Client | undefined> | undefined;
  let retryAt = 0;
  let epoch = 0;
  let disposed = false;
  let stop: (() => void) | undefined;
  const cache = new Map<string, { children: Map<string, ProviderChild>; listed: number; revision: number }>();
  function record(id: string) {
    let row = cache.get(id);
    if (!row) cache.set(id, row = { children: new Map(), listed: 0, revision: 0 });
    return row;
  }
  function observe(paseo: Paseo) {
    if (stop) return;
    const feed = paseo.observeEvents(["agent.provider_subagents.update"]);
    const off = feed.subscribe({
      snapshot() { epoch++; cache.clear(); },
      update(event) {
        if (event.type !== "agent.provider_subagents.update") return;
        const item = event.payload;
        if (item.kind === "timeline") return;
        const row = record(item.kind === "upsert" ? item.subagent.parentAgentId : item.parentAgentId);
        row.revision++;
        if (item.kind === "remove") row.children.delete(item.subagentId);
        else row.children.set(item.subagent.id, { id: item.subagent.id, provider: item.subagent.provider, status: item.subagent.status });
      },
    });
    stop = () => { off(); void feed.release().catch(() => {}); };
  }
  async function read(paseo: Paseo, id: string) {
    observe(paseo);
    const row = record(id);
    if (Date.now() - row.listed > 60_000 && !disposed) {
      const revision = row.revision;
      const generation = epoch;
      if (!raw && Date.now() >= retryAt) {
        retryAt = Date.now() + 30_000;
        raw = connectLocal(paseo.agents.ref(id).address.serverId).catch(() => undefined);
      }
      const connection = raw;
      const client = await connection;
      if (!client) {
        if (raw === connection) raw = undefined;
      } else {
        try {
          const list = await client.listProviderSubagents(id, { timeout: 2500 });
          if (!disposed && generation === epoch && revision === row.revision) {
            row.children = new Map(list.subagents.map(child => [child.id, { id: child.id, provider: child.provider, status: child.status }]));
            row.listed = Date.now();
          }
        } catch {
          if (raw === connection && client.getConnectionState().status !== "connected") {
            raw = undefined;
            await client.close();
          }
        }
      }
    }
    return [...(cache.get(id)?.children.values() ?? [])];
  }
  return { read, prune(ids: ReadonlyMap<string, unknown>) {
    for (const key of cache.keys()) if (!ids.has(key)) cache.delete(key);
  }, dispose() {
    disposed = true;
    epoch++;
    stop?.();
    cache.clear();
    void raw?.then(client => client?.close()).catch(() => {});
  } };
}
