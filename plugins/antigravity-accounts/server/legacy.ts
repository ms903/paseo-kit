import { z } from "zod";
import { profileId, accountId, quota, SYSTEM, type Quota } from "../shared/accounts";

const legacyProfile = z.object({
  id: profileId,
  label: z.string(),
  note: z.string().nullish(),
  unsafeDetail: z.string().nullish(),
});
const entries = z.object({
  version: z.literal(1).optional(),
  accounts: z.array(z.unknown()).optional(),
  systemLabel: z.string().optional(),
  systemNote: z.string().nullish(),
  defaultAccountId: z.union([accountId, z.literal("auto")]).optional(),
  order: z.array(accountId).optional(),
});
const snapshots = z.record(z.string(), z.unknown());
const snapshot = z.object({
  checkedAt: z.iso.datetime({ offset: true }),
  plan: z.object({ name: z.string() }).nullish(),
  quota: z.array(z.object({
    name: z.string(),
    buckets: z.array(z.object({
      id: z.string(), name: z.string(), window: z.string(),
      remainingFraction: z.number().min(0).max(1).nullable(), resetTime: z.string().nullable(),
      disabled: z.boolean().optional(),
    })),
  })),
});

function previousQuota(id: string, previous: Record<string, unknown>): Quota | null {
  const parsed = snapshot.safeParse(previous[id]);
  if (!parsed.success) return null;
  const { checkedAt, plan, quota: groups } = parsed.data;
  const windows = groups.flatMap((group) => group.buckets.map((bucket) => ({
    id: bucket.id, pool: group.name, label: bucket.name, period: bucket.window,
    remaining: bucket.disabled ? null : bucket.remainingFraction,
    resetAt: bucket.disabled ? null : z.iso.datetime({ offset: true }).safeParse(bucket.resetTime).data ?? null,
  })));
  return quota.safeParse({
    observedAt: checkedAt, plan: plan?.name.slice(0, 100) || null, windows, source: "snapshot",
  }).data ?? null;
}

export function migrateAccounts(raw: unknown, cache: unknown) {
  const old = entries.parse(raw ?? {});
  const previous = snapshots.safeParse(cache).data ?? {};
  const accounts = [{
    id: SYSTEM,
    label: old.systemLabel?.trim().slice(0, 40) || "System sign-in",
    note: old.systemNote?.trim().slice(0, 80) || "",
    legacy: false,
    quota: previousQuota(SYSTEM, previous),
  }];
  const seen = new Set<string>([SYSTEM]);
  for (const input of old.accounts ?? []) {
    const parsed = legacyProfile.safeParse(input);
    if (!parsed.success || seen.has(parsed.data.id)) continue;
    const entry = parsed.data;
    seen.add(entry.id);
    accounts.push({
      id: entry.id, label: entry.label.trim().slice(0, 40) || "Antigravity account",
      note: entry.note?.trim().slice(0, 80) || "",
      legacy: true,
      quota: previousQuota(entry.id, previous),
    });
  }
  const order = new Map(old.order?.map((id, index) => [id, index]));
  accounts.sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
  const choice = old.defaultAccountId ?? SYSTEM;
  return { version: 1 as const, accounts, defaultId: choice === "auto" || seen.has(choice) ? choice : SYSTEM };
}
