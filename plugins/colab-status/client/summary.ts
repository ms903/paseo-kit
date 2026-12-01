import type { ColabStatus } from "../shared/status";

export function summarize(status?: ColabStatus) {
  const accounts = status?.accounts ?? [];
  let balance: number | null = null;
  let rate: number | null = null;
  let count: number | null = null;
  let missingBalance = false;
  let missingRate = false;
  let missingMachines = false;
  let stale = false;
  let issue = false;
  for (const a of accounts) {
    if (a.balance === null) missingBalance = true;
    else balance = (balance ?? 0) + a.balance;
    if (a.rate === null) missingRate = true;
    else rate = (rate ?? 0) + a.rate;
    if (a.machines === null) missingMachines = true;
    else count = (count ?? 0) + a.machines.length;
    issue ||= a.issue !== null;
    stale ||= (a.usageAt !== null && a.usageAt !== status?.checkedAt)
      || (a.machinesAt !== null && a.machinesAt !== status?.checkedAt);
  }
  return {
    balance, rate, count, stale,
    partial: issue || missingBalance || missingRate || missingMachines,
    partialBalance: balance !== null && missingBalance,
    partialRate: rate !== null && missingRate,
    partialCount: count !== null && missingMachines,
  };
}

export function formatReading(value: number | null, locale: string) {
  if (value === null) return "—";
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
}
