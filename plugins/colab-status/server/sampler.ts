import type { ColabAccount, ColabMachine, ColabRateSample, ColabStatus } from "../shared/status";
import { readColabCommand, StatusError } from "./command";

const CACHE_MS = 55_000;
const MANUAL_CACHE_MS = 5_000;
const RETAIN_MS = 60 * 60_000;
const HISTORY_LIMIT = 24;
const HISTORY_BUCKET_MS = 60_000;
// Allow a missed tick at the slowest (5-minute) polling interval plus CLI latency.
const HISTORY_MAX_GAP_MS = 11 * 60_000;

type Row = Record<string, unknown>;
function isRow(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}
function label(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 128);
  return name && name !== "?" ? name : null;
}

function machines(row: Row): ColabMachine[] | null {
  if (!Array.isArray(row.sessions)) return null;
  const leases = Array.isArray(row.leases) ? row.leases.filter(isRow) : [];
  const byEndpoint = new Map(leases.filter(lease => typeof lease.endpoint === "string").map(lease => [lease.endpoint, lease]));
  const unbound = new Map(leases.filter(lease => !lease.endpoint).map(lease => [lease.session, lease]));
  const live = new Map<string, ColabMachine>();
  for (const machine of row.sessions) {
    if (!isRow(machine) || typeof machine.endpoint !== "string" || !machine.endpoint ||
      typeof machine.session !== "string" || typeof machine.managed !== "boolean") return null;
    const lease = machine.managed ? byEndpoint.get(machine.endpoint) ?? unbound.get(machine.session) : undefined;
    const created = lease?.created_at;
    live.set(machine.endpoint, {
      name: label(machine.session), managed: machine.managed,
      accelerator: label(lease?.gpu) ?? label(lease?.tpu), highMemory: lease?.high_mem === true,
      startedAt: finite(created) && created > 0 && created <= 8.64e12 ? Math.round(created * 1000) : null,
    });
  }
  return Array.from(live.values());
}

function retained(name: string, previous: ColabAccount | undefined, at: number): ColabAccount {
  const keepUsage = previous?.usageAt != null && at - previous.usageAt <= RETAIN_MS;
  const keepMachines = previous?.machinesAt != null && at - previous.machinesAt <= RETAIN_MS;
  return {
    name, balance: keepUsage ? previous.balance : null, rate: keepUsage ? previous.rate : null,
    usageAt: keepUsage ? previous.usageAt : null, machines: keepMachines ? previous.machines : null,
    machinesAt: keepMachines ? previous.machinesAt : null, issue: "unavailable",
  };
}

function recordRate(previous: ColabStatus | undefined, accounts: Map<string, ColabAccount>, sample: ColabRateSample) {
  const history = previous?.rateHistory ?? [];
  const last = history.at(-1);
  const elapsed = last ? sample.at - last.at : Infinity;
  if (!previous || !last || elapsed < 0 || elapsed > HISTORY_MAX_GAP_MS ||
      previous.accounts.length !== accounts.size || !previous.accounts.every(({ name }) => accounts.has(name))) {
    return [sample];
  }
  // Keep the latest actual reading in each minute, even on repeated manual refreshes.
  if (Math.floor(sample.at / HISTORY_BUCKET_MS) === Math.floor(last.at / HISTORY_BUCKET_MS)) {
    return [...history.slice(0, -1), sample];
  }
  return [...history.slice(-(HISTORY_LIMIT - 1)), sample];
}

// Consume only the published JSON fields. Raw errors, endpoints and lease records
// may contain account-local paths or credentials and stay off the wire.
export function parseStatus(text: string, at: number, previous?: ColabStatus): ColabStatus {
  let rows: unknown;
  try { rows = JSON.parse(text); } catch { throw new StatusError("invalid"); }
  if (!Array.isArray(rows) || !rows.length) throw new StatusError("invalid");
  const accounts = new Map<string, ColabAccount>();
  let totalRate: number | null = 0;
  for (const row of rows) {
    if (!isRow(row) || typeof row.account !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(row.account)
      || accounts.has(row.account)) throw new StatusError("invalid");
    const account = retained(row.account, previous?.accounts.find(item => item.name === row.account), at);
    const { balance, rate_per_hour: rate } = row;
    const hasUsage = finite(balance) && finite(rate);
    totalRate = totalRate !== null && hasUsage && rate >= 0 ? totalRate + rate : null;
    if (hasUsage) {
      account.balance = balance;
      account.rate = rate;
      account.usageAt = at;
    }
    const inventory = machines(row);
    if (inventory !== null) {
      account.machines = inventory;
      account.machinesAt = at;
    }
    if (hasUsage && inventory !== null && !row.error) account.issue = null;
    else if (typeof row.error === "string" && /setup-auth|invalid_grant|unauthenticated|reauthentication|\b401\b/i.test(row.error)) {
      account.issue = "auth";
    }
    accounts.set(account.name, account);
  }
  const rateHistory = finite(totalRate) ? recordRate(previous, accounts, { at, rate: totalRate }) : [];
  return { checkedAt: at, issue: null, accounts: [...accounts.values()], rateHistory };
}

export function createColabSampler(read: (signal: AbortSignal) => Promise<string> = readColabCommand, now = Date.now) {
  const controller = new AbortController();
  let cached: ColabStatus | undefined;
  let pending: Promise<ColabStatus> | undefined;

  async function collect(): Promise<ColabStatus> {
    try {
      const text = await read(controller.signal);
      cached = parseStatus(text, now(), cached);
    } catch (error) {
      const checkedAt = now();
      cached = {
        checkedAt, issue: error instanceof StatusError ? error.issue : "unavailable",
        accounts: cached?.accounts.map(account => retained(account.name, account, checkedAt)) ?? [],
        rateHistory: [],
      };
    }
    return cached;
  }

  return {
    read(refresh = false): Promise<ColabStatus> {
      if (pending) return pending;
      const age = cached ? now() - cached.checkedAt : Infinity;
      if (cached && age >= 0 && age < (refresh ? MANUAL_CACHE_MS : CACHE_MS)) return Promise.resolve(cached);
      pending = collect().finally(() => { pending = undefined; });
      return pending;
    },
    stop: () => controller.abort(),
  };
}
