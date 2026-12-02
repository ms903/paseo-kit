import type { Quota } from "../shared/accounts";
import { quotaPool } from "../shared/routing";

type Window = Quota["windows"][number];
const periodOrder = ["5h", "daily", "weekly", "monthly"];
const shortPeriods: Record<string, string> = { "5h": "5H", daily: "1D", weekly: "7D", monthly: "1M" };

function periodRank(bucket: Window) {
  const rank = periodOrder.indexOf(bucket.period);
  return rank < 0 ? periodOrder.length : rank;
}

function poolLabel(pool: string) {
  if (/^gemini(?: models)?$/i.test(pool)) return "Gemini";
  if (/^(?:claude (?:and|\/) gpt|third[ _-]party)(?: models)?$/i.test(pool)) return "Claude / GPT";
  return pool;
}

export function groupQuotaWindows(windows: readonly Window[], model?: string | null) {
  const requested = quotaPool(model);
  const groups = new Map<string, Window[]>();
  for (const bucket of windows) {
    if (requested !== "all" && quotaPool(bucket.pool) !== requested) continue;
    const group = groups.get(bucket.pool);
    if (group) group.push(bucket);
    else groups.set(bucket.pool, [bucket]);
  }
  return [...groups].map(([pool, buckets]) => ({
    pool, label: poolLabel(pool), buckets: buckets.sort((a, b) => periodRank(a) - periodRank(b)),
  }));
}

/** Compare each pool by its least remaining known window when the model is unspecified. */
export function quotaChoiceLabel(windows: readonly Window[], model: string | null | undefined, locale: string) {
  const groups = groupQuotaWindows(windows, model);
  if (!groups.length) return "";
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const describe = (bucket: Window) => (shortPeriods[bucket.period] ?? bucket.label) + " " +
    (bucket.remaining === null ? "—" : percent.format(bucket.remaining));
  if (quotaPool(model) !== "all" && groups.length === 1 && groups[0].buckets.length <= 2) {
    return groups[0].buckets.map(describe).join(" · ");
  }
  return groups.map(group => {
    let lowest = group.buckets[0];
    for (const bucket of group.buckets) {
      if (bucket.remaining !== null && (lowest.remaining === null || bucket.remaining < lowest.remaining)) lowest = bucket;
    }
    return group.label + " " + (lowest.remaining === null ? "—" : describe(lowest));
  }).join(" · ");
}
