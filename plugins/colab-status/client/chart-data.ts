import type { ColabRateSample, ColabStatus } from "../shared/status";

export interface BalanceShare {
  name: string;
  share: number;
  colorIndex: number;
}

export function balanceShares(status?: ColabStatus): BalanceShare[] {
  if (!status || status.issue || status.accounts.length < 2) return [];
  const amounts: { name: string; balance: number }[] = [];
  for (const { name, balance, usageAt } of status.accounts) {
    if (balance === null || !Number.isFinite(balance) || balance < 0 || usageAt !== status.checkedAt) return [];
    amounts.push({ name, balance });
  }
  const sum = amounts.reduce((total, row) => total + row.balance, 0);
  if (sum <= 0 || !Number.isFinite(sum)) return [];

  // Account rows and segments follow the CLI's order. Color assignments survive a reorder.
  const names = amounts.map(row => row.name).sort();
  return amounts.map(row => ({ name: row.name, share: row.balance / sum, colorIndex: names.indexOf(row.name) }));
}

export const trendWidth = 68;
export const trendHeight = 22;

export function trendCoordinates(points: readonly ColabRateSample[]) {
  if (points.length < 3) return [];
  let peak = 0;
  for (let i = 0; i < points.length; i++) {
    const { at, rate } = points[i];
    if (!Number.isFinite(rate) || !Number.isFinite(at) || rate < 0 || (i > 0 && at <= points[i - 1].at)) return [];
    peak = Math.max(peak, rate);
  }
  const start = points[0].at;
  const duration = points[points.length - 1].at - start;
  const pad = 3;
  return points.map(({ at, rate }) => ({
    at,
    x: pad + (at - start) / duration * (trendWidth - pad * 2),
    // A zero baseline preserves small relative changes and allows a flat, zero-rate series.
    y: trendHeight - pad - (peak === 0 ? 0 : rate / peak * (trendHeight - pad * 2)),
  }));
}
