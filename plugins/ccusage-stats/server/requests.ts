import type { TreeContext } from "./agent-tree";
import { normalizeModel, modelOverride, overrideCost } from "./model-normalize";
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { canonicalRequestSession, nativeRequest, requestFilters, type NativeRequest, type RequestFilters, type RequestPage, type RequestRow } from "../shared/requests";
import { annotateCacheAnomalies, cacheHit, requestSpeed } from "../shared/request-metrics";
import type { AgyRates } from "../shared/pricing";
import { generationCost, hasGenerationPrice } from "./antigravity-prices";
import { codexRequestCost } from "./codex-prices";
import { paseoHome } from "./ccusage";
import { EMPTY_CATALOG, findModelPrice, priceTokens, type PriceCatalog } from "./price-catalog";
import { discoverRequestSources, readRequestSource, requestAttribution, type RequestSource } from "./request-sources";

export const PARSER_VERSION = "rev7-1";
const DAY = 86_400_000, PAGE = 40;
export type RequestBindings = ReadonlyMap<string, { id: string | null; title: string | null; subagent?: boolean }>;
export const bindingKey = (provider: string, session: string) => provider + "\0" + session;
type Indexed = { data: string; anomaly: string | null };

export function requestCost(row: NativeRequest, catalog: PriceCatalog, overrides: AgyRates) {
  if (row.recordedCost !== null) return { cost: row.recordedCost, costKind: "recorded" as const };
  if (!row.model || [row.input, row.cached, row.cacheWrite, row.output].some(n => n === null) ||
    !(row.input! + row.cached! + row.cacheWrite! + row.output!)) return { cost: null, costKind: "unknown" as const };
  const tokens = { inputTokens: row.input!, cacheReadTokens: row.cached!, cacheCreationTokens: row.cacheWrite!, outputTokens: row.output! };
  let cost: number | null = null;
  const override = modelOverride(overrides, row.model);
  if (override) cost = overrideCost(tokens, override, tokens.inputTokens + tokens.cacheReadTokens + tokens.cacheCreationTokens);
  else if (row.provider === "antigravity") {
    if (hasGenerationPrice(row.model, catalog, overrides[row.model])) cost = generationCost(row.model, tokens.inputTokens,
      tokens.outputTokens, tokens.cacheReadTokens, tokens.inputTokens + tokens.cacheReadTokens + tokens.cacheCreationTokens,
      new Date(row.at).toISOString().slice(0, 10), catalog, overrides[row.model]);
  } else if (row.provider === "codex") cost = codexRequestCost(row.model, tokens, row.at, row.tier, catalog, overrides);
  else {
    const normalized = normalizeModel(row.model);
    const price = [row.model, "xai/" + row.model, "x-ai/" + row.model, normalized, "xai/" + normalized, "x-ai/" + normalized]
      .map(model => findModelPrice(catalog, model)).find(Boolean);
    if (price) cost = priceTokens(tokens, row.kind === "turn" ? { ...price, context: [] } : price,
      tokens.inputTokens + tokens.cacheReadTokens + tokens.cacheCreationTokens);
  }
  return { cost, costKind: cost === null ? "unknown" as const : "estimated" as const };
}

export interface RequestIndexOptions {
  directory?: string; now?: () => number; catalog?: () => Promise<PriceCatalog>; rates?: () => AgyRates;
  discover?: typeof discoverRequestSources; read?: typeof readRequestSource;
}

async function isMissingOrExpired(file: string, since: number) {
  // lstat on the leaf still follows intermediate links, even when it reports ENOENT.
  let path = file;
  for (;;) {
    const parent = dirname(path);
    try {
      const info = await lstat(path);
      if (path === file) {
        if (!info.isFile() || info.mtimeMs >= since) return false;
      } else if (!info.isDirectory()) return false;
      if (parent === path) return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === path) return false;
    }
    path = parent;
  }
}

/** Derived metadata only. Native logs and SQLite databases are opened read-only. */
export function createRequestIndex(options: RequestIndexOptions = {}) {
  const now = options.now ?? Date.now, lifetime = new AbortController();
  const directory = options.directory ?? join(paseoHome(), "cache", "ccusage-stats");
  const scope = createHash("sha256").update(JSON.stringify([hostname(), process.env.CODEX_HOME,
    process.env.GROK_HOME, process.env.GEMINI_DIR])).digest("hex").slice(0, 16);
  let opening: Promise<DatabaseSync> | undefined, active: Promise<void> | undefined, lastAttempt = 0;
  let scanned = 0, sources = 0, skipped = 0, updatedAt: number | null = null, closed = false;
  async function open() {
    if (closed) throw new Error("Request index is closed");
    opening ??= (async () => {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const { DatabaseSync } = await import("node:sqlite");
      const file = join(directory, "requests-" + scope + "-v1.sqlite");
      const db = new DatabaseSync(file);
      await chmod(file, 0o600).catch(() => {});
      db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=2000;
        CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY,source TEXT NOT NULL,provider TEXT NOT NULL,
          session TEXT NOT NULL,at INTEGER NOT NULL,model TEXT,account TEXT,status TEXT NOT NULL,cache REAL,anomaly TEXT,data TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS request_time ON requests(at DESC,id);
        CREATE INDEX IF NOT EXISTS request_provider_time ON requests(provider,at DESC);
        CREATE INDEX IF NOT EXISTS request_session ON requests(provider,session,at);
        CREATE TABLE IF NOT EXISTS request_sources(source TEXT NOT NULL,id TEXT NOT NULL,PRIMARY KEY(source,id));
        CREATE INDEX IF NOT EXISTS request_source_id ON request_sources(id);
        CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY,signature TEXT NOT NULL,skipped INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS source_paths(id TEXT PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,file TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value INTEGER);
        INSERT OR IGNORE INTO request_sources SELECT source,id FROM requests WHERE NOT EXISTS(SELECT 1 FROM metadata WHERE key='source-refs');
        INSERT OR IGNORE INTO metadata VALUES('source-refs',1);`);
      updatedAt = Number(db.prepare("SELECT value FROM metadata WHERE key='updated'").get()?.value) || null;
      return db;
    })().catch(error => { opening = undefined; throw error; });
    return opening;
  }
  async function scan() {
    const db = await open(), signal = lifetime.signal, since = now() - 90 * DAY;
    const discovered = await (options.discover ?? discoverRequestSources)(now(), signal);
    sources = discovered.sources.length; scanned = 0; skipped = discovered.skipped;
    const attribute = await requestAttribution();
    const catalog = await (options.catalog?.() ?? Promise.resolve(EMPTY_CATALOG));
    const modelKeys = createHash("sha256").update(JSON.stringify([...catalog.keys()].sort())).digest("hex");
    const insert = db.prepare(`INSERT INTO requests VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      source=excluded.source,provider=excluded.provider,session=excluded.session,at=excluded.at,model=excluded.model,
      account=excluded.account,status=excluded.status,cache=excluded.cache,anomaly=excluded.anomaly,data=excluded.data`);
    const reference = db.prepare("INSERT OR IGNORE INTO request_sources VALUES(?,?)");
    const rememberPath = db.prepare("INSERT OR IGNORE INTO source_paths(id,file) VALUES(?,?)");
    const present = new Set<string>();
    for (const source of discovered.sources) {
      if (signal.aborted) return;
      const id = createHash("sha256").update(source.file).digest("hex");
      present.add(id);
      const signature = PARSER_VERSION + ":" + source.signature + (source.provider === "antigravity" ? ":" + attribute.revision + ":" + modelKeys : "");
      const previous = db.prepare("SELECT signature,skipped,file FROM sources LEFT JOIN source_paths USING(id) WHERE id=?").get(id);
      const file = options.discover ? source.file : resolve(source.file);
      if (previous && previous.file === null) rememberPath.run(id, file);
      if (previous?.signature === signature) { skipped += Number(previous.skipped); scanned++; continue; }
      try {
        const result = await (options.read ?? readRequestSource)(source, since, signal, catalog);
        const rows = await attribute(source, result.rows, result.parent);
        const anomalies = annotateCacheAnomalies(rows);
        db.exec("BEGIN IMMEDIATE");
        try {
          if (!result.skipped) db.prepare("DELETE FROM request_sources WHERE source=?").run(id);
          for (const candidate of rows) {
            const row = nativeRequest.parse(candidate);
            if (row.at < since || row.at > now() + 60_000) continue;
            const anomaly = anomalies.get(row.id);
            insert.run(row.id, id, row.provider, row.session, Math.trunc(row.at), row.model, row.account,
              row.status, cacheHit(row), anomaly ? JSON.stringify(anomaly) : null, JSON.stringify(row));
            reference.run(id, row.id);
          }
          db.prepare("DELETE FROM requests WHERE source=? AND NOT EXISTS(SELECT 1 FROM request_sources WHERE request_sources.id=requests.id)").run(id);
          if (!result.skipped) {
            db.prepare("INSERT OR REPLACE INTO sources VALUES(?,?,?)").run(id, signature, 0);
            rememberPath.run(id, file);
          }
          const affected = new Map(rows.map(row => [bindingKey(row.provider, row.session), row]));
          const updateAnomaly = db.prepare("UPDATE requests SET anomaly=? WHERE id=?");
          for (const { provider, session } of affected.values()) {
            const merged = db.prepare("SELECT data FROM requests WHERE provider=? AND session=?").all(provider, session)
              .map(saved => nativeRequest.parse(JSON.parse(String(saved.data))));
            const combined = annotateCacheAnomalies(merged);
            for (const row of merged) updateAnomaly.run(combined.has(row.id) ? JSON.stringify(combined.get(row.id)) : null, row.id);
          }
          db.exec("COMMIT");
        } catch (error) { db.exec("ROLLBACK"); throw error; }
        skipped += result.skipped;
      } catch (error) {
        if (signal.aborted) return;
        skipped++;
        console.warn("[ccusage-stats] A request source could not be refreshed: " + (error as Error).name);
      }
      scanned++;
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    if (signal.aborted) return;
    const removed: string[] = [];
    for (const source of db.prepare("SELECT id,file FROM sources LEFT JOIN source_paths USING(id)").all()) {
      if (signal.aborted) return;
      const id = String(source.id);
      if (present.has(id)) continue;
      // Legacy fingerprints have no recoverable path until their source is rediscovered.
      if (typeof source.file !== "string") { skipped++; continue; }
      if (options.discover && !isAbsolute(source.file)) {
        if (discovered.skipped) continue;
      } else if (!await isMissingOrExpired(source.file, since)) { skipped++; continue; }
      removed.push(id);
    }
    if (signal.aborted) return;
    for (const id of removed) {
      db.prepare("DELETE FROM request_sources WHERE source=?").run(id);
      db.prepare("DELETE FROM sources WHERE id=?").run(id);
    }
    // The same native record can be present in an active log and an archive/mirror.
    // Removing either source must not hide records still owned by the other one.
    db.exec("DELETE FROM requests WHERE NOT EXISTS(SELECT 1 FROM request_sources WHERE request_sources.id=requests.id)");
    db.prepare("DELETE FROM requests WHERE at<?").run(since);
    db.exec("DELETE FROM request_sources WHERE NOT EXISTS(SELECT 1 FROM requests WHERE requests.id=request_sources.id)");
    updatedAt = now();
    db.prepare("INSERT OR REPLACE INTO metadata VALUES('updated',?)").run(updatedAt);
  }
  function refresh(force = false) {
    if (closed || active || !force && lastAttempt > 0 && now() - lastAttempt < 60_000) return active;
    lastAttempt = now();
    active = scan().catch(error => {
      if (!lifetime.signal.aborted) { skipped++; console.warn("[ccusage-stats] Request indexing failed: " + (error as Error).name); }
    }).finally(() => { active = undefined; });
    return active;
  }
  async function query(input: RequestFilters, bindings: RequestBindings = new Map(), treeContext?: TreeContext): Promise<RequestPage> {
    const filters = requestFilters.parse(input);
    if (filters.treeAgentId && treeContext && treeContext.sessions.length === 0) return {
      tree: treeContext.tree, summary: { totals: { requests: 0, inputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0,
        totalTokens: 0, cost: 0, unpricedRequests: 0, avgSpeed: null, avgTtftMs: null, speedSamples: 0, ttftSamples: 0, cacheHitRate: null }, byAccount: [] },
      rows: [], total: 0, offset: 0, pageSize: PAGE, providers: [], models: [], accounts: [], sessions: [],
      indexing: !!active, scanned, sources, skipped, updatedAt,
    };
    const db = await open();
    if (filters.provider && filters.session) filters.session = canonicalRequestSession(filters.provider, filters.session);
    void refresh(filters.refresh);
    // Resolve async dependencies before reading a coherent snapshot of rows and scan state.
    const catalog = await (options.catalog?.() ?? Promise.resolve(EMPTY_CATALOG)), rates = options.rates?.() ?? {};
    const start = now() - ({ "24h": 1, "7d": 7, "30d": 30, "90d": 90 }[filters.range]) * DAY;
    const clauses = ["at>=?", "at<=?"], values: SQLInputValue[] = [start, now() + 60_000];
    if (filters.provider) { clauses.push("provider=?"); values.push(filters.provider); }
    if (filters.treeAgentId && treeContext) {
      clauses.push("(" + treeContext.sessions.map(() => "(provider=? AND session=?)").join(" OR ") + ")");
      for (const { provider, session } of treeContext.sessions) values.push(provider, session);
    }
    const base = clauses.join(" AND ");
    const facets = db.prepare(`SELECT DISTINCT provider,model,account,json_extract(data,'$.accountLabel') AS label,session FROM requests WHERE ${base}`).all(...values);
    for (const [key, value] of [["model", filters.model], ["account", filters.account], ["session", filters.session]] as const)
      if (value) { clauses.push(key + "=?"); values.push(value); }
    if (filters.result === "cache") clauses.push("anomaly IS NOT NULL");
    else if (filters.result !== "all") { clauses.push("status=?"); values.push(filters.result); }
    if (filters.search?.trim()) {
      const search = filters.search.trim().toLowerCase(), like = "%" + search.replace(/[\\%_]/g, "\\$&") + "%";
      const titles = [...new Set(facets.filter(r => bindings.get(bindingKey(String(r.provider), String(r.session)))?.title?.toLowerCase().includes(search))
        .map(r => bindingKey(String(r.provider), String(r.session))))].slice(0, 1000).map(key => key.split("\0"));
      clauses.push(`(lower(coalesce(model,'')) LIKE ? ESCAPE '\\' OR lower(session) LIKE ? ESCAPE '\\'${titles.length ?
        " OR (provider,session) IN (" + titles.map(() => "(?,?)").join(",") + ")" : ""})`);
      values.push(like, like, ...titles.flat());
    }
    const where = clauses.join(" AND ");
    const sort = filters.order === "cache" ? "cache IS NULL,cache ASC,at DESC,id" :
      filters.order === "oldest" ? "at,id" : "at DESC,id";
    const selected = db.prepare(`SELECT data,anomaly FROM requests WHERE ${where} ORDER BY ${sort}`).all(...values) as unknown as Indexed[];
    const matches: RequestRow[] = selected.map(({ data, anomaly }) => {
      const row = nativeRequest.parse(JSON.parse(data)), agent = bindings.get(bindingKey(row.provider, row.session));
      return { ...row, subagent: Boolean(row.subagent || agent?.subagent), ...requestCost(row, catalog, rates), ...requestSpeed(row), cacheHit: cacheHit(row),
        anomaly: anomaly ? JSON.parse(anomaly) : null, agentId: agent?.id ?? null, title: agent?.title ?? null };
    });
    const filtered = matches.filter(row => filters.scope === "all" || Boolean(row.subagent) === (filters.scope === "subagent"));
    const total = filtered.length, offset = Math.min(filters.offset, Math.floor(Math.max(total - 1, 0) / PAGE) * PAGE);
    const rows = filtered.slice(offset, offset + PAGE);
    const aggregate = (items: RequestRow[]) => {
      let speed = 0, speedSamples = 0, ttft = 0, ttftSamples = 0;
      for (const row of items) {
        if (row.speed !== null) { speed += row.speed; speedSamples++; }
        if (row.ttftMs !== null) { ttft += row.ttftMs; ttftSamples++; }
      }
      const sum = (key: "input" | "cached" | "cacheWrite" | "output") => items.reduce((n,r) => n + (r[key] ?? 0), 0);
      const inputTokens = sum("input"), cachedTokens = sum("cached"), cacheWriteTokens = sum("cacheWrite"), outputTokens = sum("output");
      return { requests: items.length, inputTokens, cachedTokens, cacheWriteTokens, outputTokens,
        totalTokens: inputTokens + cachedTokens + cacheWriteTokens + outputTokens,
        cost: items.length && items.every(r => r.cost === null) ? null : items.reduce((n,r) => n + (r.cost ?? 0), 0),
        unpricedRequests: items.filter(r => r.cost === null).length, speedSamples, ttftSamples,
        avgSpeed: speedSamples ? speed / speedSamples : null, avgTtftMs: ttftSamples ? ttft / ttftSamples : null,
        cacheHitRate: inputTokens + cachedTokens + cacheWriteTokens > 0 ? cachedTokens / (inputTokens + cachedTokens + cacheWriteTokens) : null };
    };
    const grouped = new Map<string, RequestRow[]>();
    for (const row of filtered) { const id = row.account ?? "~unknown"; grouped.set(id, [...(grouped.get(id) ?? []), row]); }
    const summary = { totals: aggregate(filtered), byAccount: [...grouped].map(([id, items]) => ({ id, label: items[0].accountLabel ?? (id === "~unknown" ? "Unattributed" : id), ...aggregate(items) })).sort((a,b) => b.totalTokens - a.totalTokens) };
    const accounts = new Map<string, string>(), sessions = new Map<string, RequestPage["sessions"][number]>();
    for (const r of facets) {
      if (r.account) accounts.set(String(r.account), String(r.label || r.account));
      const provider = r.provider as NativeRequest["provider"], id = String(r.session);
      sessions.set(bindingKey(provider, id), { provider, id, label: bindings.get(bindingKey(provider, id))?.title ?? id });
    }
    return { tree: filters.treeAgentId ? treeContext?.tree : undefined, summary, rows, total, offset, pageSize: PAGE, indexing: !!active, scanned, sources, skipped, updatedAt,
      providers: [...new Set(facets.map(r => r.provider as NativeRequest["provider"]))].sort(),
      models: [...new Set(facets.flatMap(r => r.model ? [String(r.model)] : []))].sort(),
      accounts: [...accounts].map(([id, label]) => ({ id, label })),
      sessions: [...sessions.values()].slice(0, 1000) };
  }
  return { query, refresh: () => refresh(true), async stop() {
    closed = true; lifetime.abort(); await active; const db = await opening; db?.close(); opening = undefined;
  } };
}
