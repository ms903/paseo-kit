import { hashAccountKey, toneFromUsedPct, unavailable, windowFromUsedPct } from "@getpaseo/plugin/server/usage";
import type { UsageSourceRegistration } from "@getpaseo/plugin/server";
import { z } from "zod";
import { accountId, LAUNCH_HOME, SYSTEM, type QuotaIssue } from "../shared/accounts";
import type { AccountStore } from "./accounts";
import type { LiveQuota } from "./live-quota";

const input = z.object({ id: accountId });
const durations: Record<string, number> = { "5h": 18_000, daily: 86_400, weekly: 604_800, monthly: 2_592_000 };
const periodLabels: Record<string, string> = { "5h": "5h", weekly: "7d", daily: "24h", monthly: "Monthly" };
const details: Record<QuotaIssue, string> = {
  "sign-in": "Sign in to this account from Antigravity accounts.",
  "agy-unavailable": "The daemon could not start agy.",
  "no-quota": "agy returned no quota for this account.",
  network: "agy could not reach the quota service from this daemon.",
  timeout: "agy timed out while reading quota.",
  error: "agy did not return a usable quota reading.",
};

export function quotaSource(store: AccountStore, live?: LiveQuota): UsageSourceRegistration {
  return {
    id: "antigravity-accounts",
    label: "Antigravity",
    providers: ["antigravity"],
    input,
    async discover(scope) {
      const { accounts } = await store.read();
      const home = scope.kind === "session" ? scope.env[LAUNCH_HOME] : undefined;
      if (scope.kind === "session" && !await store.profiles.manages(scope.provider)) return [];
      const entries = scope.kind === "global" ? accounts : accounts.filter((entry) =>
        home ? entry.id !== SYSTEM && store.profiles.home(entry.id) === home : entry.id === SYSTEM);
      return entries.map(({ id, label }) => ({
        key: hashAccountKey(store.profiles.data + "/" + id), label, harness: "Antigravity",
        provider: "antigravity", input: { id },
      }));
    },
    async fetch(value) {
      const { id } = input.parse(value);
      const entry = (await store.read()).accounts.find((account) => account.id === id);
      const reading = live && entry ? await live.forUsage(id, entry.quota) : undefined;
      const issue = reading?.issue;
      const snapshot = reading?.quota ?? entry?.quota;
      const windows = snapshot?.windows.flatMap((window) => {
        if (window.remaining === null) return [];
        const utilizationPct = (1 - window.remaining) * 100;
        const period = window.period.toLowerCase();
        return [windowFromUsedPct({
          id: window.pool + "/" + window.id,
          label: window.pool + " · " + (periodLabels[period] ?? window.label),
          shortLabel: period === "weekly" ? "7D" : period.toUpperCase(),
          utilizationPct, tone: toneFromUsedPct(utilizationPct),
          durationSeconds: durations[period], resetsAt: window.resetAt, summary: period === "weekly",
        })];
      }) ?? [];
      if (!snapshot || !windows.length) {
        if (reading?.refreshing) return { status: "error", error: "Reading quota. Try again shortly." };
        const detail = issue ? details[issue] : "Open Antigravity accounts to refresh quota.";
        if (issue && issue !== "sign-in" && issue !== "no-quota") return { status: "error", error: detail };
        return unavailable({ kind: "no_quota", detail });
      }
      return { status: "available", planLabel: snapshot.plan ?? undefined, observedAt: snapshot.observedAt, windows,
        ...(reading?.refreshing ? { details: [{ id: "last-refresh", label: "Last reading", value: new Date(snapshot.observedAt).toISOString().slice(0, 16).replace("T", " ") + " UTC" }] } :
          issue ? { details: [{ id: "last-refresh", label: "Latest refresh", value: details[issue], tone: "warning" as const }] } : {}) };
    },
  };
}
