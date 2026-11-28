import { hashAccountKey, toneFromUsedPct, unavailable, windowFromUsedPct } from "@getpaseo/plugin/server/usage";
import type { UsageSourceRegistration } from "@getpaseo/plugin/server";
import { z } from "zod";
import { accountId, isAgy, LAUNCH_HOME, SYSTEM } from "../shared/accounts";
import type { AccountStore } from "./accounts";

const input = z.object({ id: accountId });
const durations: Record<string, number> = { "5h": 18_000, daily: 86_400, weekly: 604_800, monthly: 2_592_000 };

export function quotaSource(store: AccountStore): UsageSourceRegistration {
  return {
    id: "antigravity-accounts",
    label: "Antigravity",
    providers: ["antigravity"],
    input,
    async discover(scope) {
      const { accounts } = await store.read();
      const home = scope.kind === "session" ? scope.env[LAUNCH_HOME] : undefined;
      if (scope.kind === "session" && !isAgy(scope.provider)) return [];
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
      const snapshot = entry?.quota;
      const windows = snapshot?.windows.flatMap((window) => {
        if (window.remaining === null) return [];
        const utilizationPct = (1 - window.remaining) * 100;
        const period = window.period.toLowerCase();
        return [windowFromUsedPct({
          id: window.pool + "/" + window.id,
          label: window.pool + " · " + window.label,
          shortLabel: period === "weekly" ? "7D" : period.toUpperCase(),
          utilizationPct, tone: toneFromUsedPct(utilizationPct),
          durationSeconds: durations[period], resetsAt: window.resetAt, summary: period === "weekly",
        })];
      }) ?? [];
      if (!snapshot || !windows.length) {
        return unavailable({ kind: "no_quota", detail: "No quota snapshot. Open Antigravity accounts to add a reading." });
      }
      return { status: "available", planLabel: snapshot.plan ?? undefined, observedAt: snapshot.observedAt, windows };
    },
  };
}
