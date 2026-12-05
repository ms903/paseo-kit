import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { RpcOutput } from "@getpaseo/plugin";
import { agyAnalysis, rateTable, type AgyFilters, type AgyMetrics } from "../shared/agy-analysis";

type Result = RpcOutput<typeof agyAnalysis>;
export interface UsageObservation extends AgyMetrics {
  sourceModel?: string;
  decodeSamples?: number;
  thinkingTokens?: number;
  thinkingMs?: number;
  thinkingSamples?: number;
  tier?: string;
  tierAt?: number;
  conversation: string;
  model: string;
  hour: number;
  first: number;
  last: number;
  day: string;
  file: string;
}
const dayMs = 86_400_000;
const hourMs = 3_600_000;
const unknownAccount = "~unknown";
const span = z.object({ accountId: z.string().min(1).max(120), since: z.number().nonnegative() });
const spans = z.array(span);
type Span = z.infer<typeof span>;
const attributionFile = z.record(z.string(), z.unknown());
const labelFile = z.object({ accounts: z.array(z.object({ id: z.string(), label: z.string() })) });
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

function emptyMetrics(): AgyMetrics {
  return { input: 0, cached: 0, output: 0, requests: 0, cost: 0, decodeSeconds: 0, decodedTokens: 0, firstSeconds: 0, firstSamples: 0 };
}

function include(target: AgyMetrics, sample: AgyMetrics) {
  for (const key of Object.keys(target) as Array<keyof AgyMetrics>) {
    if (key === "cost") target.cost = target.cost === null || sample.cost === null ? null : target.cost + sample.cost;
    else target[key] += sample[key];
  }
}

function bucket(map: Map<string, AgyMetrics>, key: string) {
  let value = map.get(key);
  if (!value) { value = emptyMetrics(); map.set(key, value); }
  return value;
}

async function readFilePrefix(file: string, budget: number, allowTruncate = false): Promise<string> {
  try {
    const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await fd.stat();
      if (!stat.isFile() || (!allowTruncate && stat.size > budget)) return "";
      const buffer = Buffer.alloc(Math.min(stat.size, budget));
      const { bytesRead } = await fd.read(buffer, 0, buffer.length, 0);
      return buffer.toString("utf8", 0, bytesRead);
    } finally {
      await fd.close();
    }
  } catch { return ""; }
}

async function jsonFile(file: string): Promise<unknown> {
  try { return JSON.parse(await readFilePrefix(file, 4 * 1024 * 1024)); } catch { return null; }
}

export async function parentsOf(sample: Pick<UsageObservation, "conversation" | "file">) {
  if (!UUID.test(sample.conversation)) return;
  const brain = join(dirname(dirname(sample.file)), "brain");
  const file = join(brain, sample.conversation, ".system_generated", "logs", "transcript.jsonl");
  const header = await readFilePrefix(file, 32 * 1024, true);
  for (const line of header.split("\n")) {
    try {
      const row = JSON.parse(line);
      if (row.type === "USER_INPUT") return null;
      if (row.type !== "SYSTEM_MESSAGE") continue;
      const content = typeof row.content === "string" ? row.content : "";
      const info = /^\s*(?:The following is a <SYSTEM_MESSAGE>[^\n]*\n\s*)?(?:<SYSTEM_MESSAGE>\s*)?\[Message\]\s+([^\r\n]*)/i.exec(content)?.[1];
      const id = /(?:^|\s)sender=([a-f0-9-]{36})(?:\s|$)/i.exec(info?.split(/\scontent=/, 1)[0] ?? "")?.[1];
      return id && UUID.test(id) ? id : null;
    } catch { /* A partial or unrelated line carries no attribution. */ }
  }
}

export async function legacyAgyRates() {
  const directory = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "plugin-data", "antigravity-accounts");
  const saved = z.object({ overrides: rateTable }).safeParse(await jsonFile(join(directory, "pricing.json")));
  return saved.data?.overrides ?? {};
}

export async function accountData() {
  const directory = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "plugin-data", "antigravity-accounts");
  const [legacy, current, labels] = await Promise.all([
    jsonFile(join(directory, "conversation-accounts.json")),
    jsonFile(join(directory, "kit-attribution.json")),
    jsonFile(join(directory, "kit-state.json")),
  ]);
  const byId = new Map<string, Span[]>();
  for (const input of [legacy, current]) {
    const records = attributionFile.safeParse(input).data ?? {};
    for (const [id, value] of Object.entries(records)) {
      if (!UUID.test(id)) continue;
      const parsed = typeof value === "string" ? [{ accountId: value, since: 0 }] :
        spans.safeParse(Array.isArray(value) ? value : (value as { spans?: unknown } | null)?.spans).data;
      if (parsed) byId.set(id, [...(byId.get(id) ?? []), ...parsed].sort((a, b) => a.since - b.since));
    }
  }
  return { byId, labels: new Map(labelFile.safeParse(labels).data?.accounts.map((account) => [account.id, account.label])) };
}

function accountAt(known: Span[] | undefined, sample: UsageObservation) {
  if (!known) return undefined;
  const firstAt = known.findLastIndex((span) => span.since <= sample.first);
  const lastAt = known.findLastIndex((span) => span.since <= sample.last);
  return firstAt >= 0 && firstAt === lastAt ? known[firstAt].accountId : undefined;
}

export async function summarizeAntigravity(
  observations: UsageObservation[], filters: AgyFilters, timezone: string,
  agents: ReadonlyMap<string, { id: string; title: string | null }>, now = Date.now(),
): Promise<Result> {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" });
  const hours = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", hourCycle: "h23" });
  const today = Date.parse(date.format(now));
  const firstDay = new Date(today - 364 * dayMs).toISOString().slice(0, 10);
  const windowStart = new Date(today - (filters.range === "7d" ? 6 : 29) * dayMs).toISOString().slice(0, 10);
  const hourStart = Math.floor(now / hourMs) * hourMs - 23 * hourMs;
  const days = new Map<string, AgyMetrics>();
  for (let offset = 364; offset >= 0; offset--) bucket(days, new Date(today - offset * dayMs).toISOString().slice(0, 10));
  const totals = emptyMetrics();
  const intervals = new Map<string, AgyMetrics>();
  const models = new Map<string, AgyMetrics>();
  const byAccount = new Map<string, AgyMetrics>();
  const sessions = new Map<string, AgyMetrics>();
  const sessionModel = new Map<string, string>();
  const choices = new Set<string>();
  const { byId, labels } = await accountData();
  const parents = new Map<string, string | null | undefined>();
  const withinYear = observations.filter((sample) => sample.day >= firstDay && sample.first <= now);
  // Read a bounded prefix only once per conversation, independent of the number of requests.
  const unique = new Map(withinYear.map((sample) => [sample.conversation, sample]));
  const selected = [...unique.values()];
  for (let start = 0; start < selected.length; start += 16) {
    await Promise.all(selected.slice(start, start + 16).map(async (sample) => {
      parents.set(sample.conversation, await parentsOf(sample));
    }));
  }
  for (const sample of withinYear) {
    const parent = parents.get(sample.conversation);
    if (filters.scope === "main" && parent !== null && !agents.has(sample.conversation)) continue;
    if (filters.scope === "subagent" && !parent) continue;
    let source: string | null | undefined = sample.conversation;
    const ancestry = new Set<string>();
    while (source && !byId.has(source) && ancestry.size < 16 && !ancestry.has(source)) {
      ancestry.add(source);
      source = parents.get(source);
    }
    const account = accountAt(source ? byId.get(source) : undefined, sample) ?? unknownAccount;
    choices.add(account);
    if (filters.account && filters.account !== account) continue;
    if (!filters.model || filters.model === sample.model) include(bucket(days, sample.day), sample);
    if (filters.range === "24h" ? sample.hour < hourStart : sample.day < windowStart) continue;
    include(bucket(models, sample.model), sample);
    if (filters.model && filters.model !== sample.model) continue;
    include(totals, sample);
    include(bucket(byAccount, account), sample);
    const key = filters.range === "24h" ? new Date(sample.hour).toISOString() :
      filters.range === "7d" ? sample.day + " " + String(6 * Math.floor(Number(hours.format(sample.hour)) / 6)).padStart(2, "0") + ":00" : sample.day;
    include(bucket(intervals, key), sample);
    const session = bucket(sessions, sample.conversation);
    include(session, sample);
    sessionModel.set(sample.conversation, sample.model);
  }
  const labelFor = (id: string) => labels.get(id) ?? (id === unknownAccount ? "Unattributed" : id === "default" ? "System sign-in" : id);
  return {
    totals,
    intervals: [...intervals].sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => ({ key, ...value })),
    daily: [...days].map(([day, value]) => ({ day, sources: [{ agent: "antigravity", tokens: value.input + value.cached + value.output }] })),
    accounts: [...choices].sort().map((id) => ({ id, label: labelFor(id) })),
    byAccount: [...byAccount].map(([id, value]) => ({ id, label: labelFor(id), ...value })),
    models: [...models].map(([key, value]) => ({ key, ...value })),
    sessions: [...sessions].map(([id, value]) => ({ id, ...value, key: sessionModel.get(id) ?? "",
      agentId: agents.get(id)?.id ?? null, title: agents.get(id)?.title ?? null }))
      .sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1) || b.output - a.output).slice(0, 40),
  };
}
