import type { z } from "zod";
import { account, type Quota } from "../shared/accounts";
import { supportsVariant } from "../shared/orchestrator";
import { quotaPool, type cooldown, type FailureReason, type Pool, type RoutingSettings } from "../shared/routing";

type Candidate = z.infer<typeof account>;
type Cooldown = z.infer<typeof cooldown>;
const QUOTA_AGE_MS = 5 * 60_000;

export function failureType(message: string, code?: string): FailureReason | undefined {
  const text = (code ?? "") + " " + message;
  if (/resource.?exhausted|\b429\b|quota|usage limit|rate.?limit|too many requests/i.test(text)) return "quota";
  if (/authentication|sign.?in|\b401\b|\b403\b|unauthori[sz]ed|invalid.?grant|credentials expired/i.test(text)) return "auth";
  if (/\b5\d\d\b|unavailable|timed? ?out|timeout|econn|socket|network|overloaded|temporar|process exited/i.test(text)) return "transient";
}

function activeWindows(quota: Quota | null, pool: Pool, now: number) {
  if (quota?.source !== "agy" || now - Date.parse(quota.observedAt) > QUOTA_AGE_MS) return [];
  return quota.windows.filter((entry) => (pool === "all" || quotaPool(entry.pool) === pool) &&
    (!entry.resetAt || Date.parse(entry.resetAt) > now));
}

export function remainingFor(quota: Quota | null, model: string | null | undefined, now = Date.now()) {
  const fractions = activeWindows(quota, quotaPool(model), now).flatMap(({ remaining }) => remaining === null ? [] : [remaining]);
  return fractions.length ? Math.min(...fractions) : undefined;
}

function nextReset(quota: Quota | null, model: string | null | undefined, now: number) {
  const dates = activeWindows(quota, quotaPool(model), now).flatMap(({ resetAt, remaining }) =>
    resetAt && remaining !== null && remaining > 0 ? [Date.parse(resetAt)] : []);
  return Math.min(Infinity, ...dates);
}

export function pickAccount(
  entries: readonly Candidate[], model: string | null | undefined, settings: RoutingSettings,
  exclude: ReadonlySet<string> = new Set(), healthierThan?: number, now = Date.now(),
) {
  const pool = quotaPool(model);
  const eligible = entries.filter((entry) => {
    if ((entry.availability !== "ready" && entry.availability !== "system") || entry.quotaIssue === "sign-in" ||
        entry.manualOnly || exclude.has(entry.id)) return false;
    if (model && entry.models && !supportsVariant(entry.models, model)) return false;
    if (entry.cooldowns?.some((cool) => (pool === "all" || cool.pool === "all" || cool.pool === pool) && Date.parse(cool.until) > now)) return false;
    const remaining = remainingFor(entry.quota, model, now);
    return remaining !== 0 && (healthierThan === undefined || (remaining ?? -1) > healthierThan);
  });
  if (settings.strategy === "quota") {
    eligible.sort((a, b) => (remainingFor(b.quota, model, now) ?? -1) - (remainingFor(a.quota, model, now) ?? -1));
  } else if (settings.strategy === "reset") {
    eligible.sort((a, b) => nextReset(a.quota, model, now) - nextReset(b.quota, model, now));
  }
  return eligible[0]?.id;
}

export class AccountCooldowns {
  private readonly readings = new Map<string, Cooldown[]>();

  get(id: string) {
    const active = this.readings.get(id)?.filter(({ until }) => Date.parse(until) > Date.now());
    if (!active?.length) this.readings.delete(id);
    return active ?? [];
  }

  clear(id: string) {
    this.readings.delete(id);
  }

  add(entry: Candidate | undefined, model: string | null | undefined, reason: FailureReason) {
    if (!entry) return;
    const now = Date.now();
    const pool = reason === "auth" ? "all" : quotaPool(model);
    const ends = reason === "quota" ? activeWindows(entry.quota, pool, now).flatMap(({ remaining, resetAt }) =>
      remaining === 0 && resetAt ? [Date.parse(resetAt)] : []) : [];
    const fallback = reason === "auth" ? 600_000 : reason === "transient" ? 45_000 : 300_000;
    const until = new Date(ends.length ? Math.max(...ends) : now + fallback).toISOString();
    this.readings.set(entry.id, [...this.get(entry.id).filter((item) => item.pool !== pool), { pool, reason, until }]);
  }
}
