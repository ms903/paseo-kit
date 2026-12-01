import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { cooldown, defaultRouting, routingSettings } from "./routing";

export const SYSTEM = "default";
export const ACCOUNT = "antigravity-accounts.account";
export const PENDING = "antigravity-accounts.pendingAccount";
export const LEGACY_RUNTIME = "antigravity-accounts.runtimeAccount";
export const LAUNCH_HOME = "PASEO_KIT_AGY_HOME";
export const MANUAL_ACCOUNT = "antigravity-accounts.manual";
// A create hook cannot see parent labels. Resolve implicit choices in the first open hook.
export const INITIAL_ROUTE = "antigravity-accounts.initialRoute";
export const CREATED_MODEL = "antigravity-accounts.createdModel";
export const profileId = z.string().regex(/^a[0-9a-f]{8,24}$/);
export const accountId = z.union([z.literal(SYSTEM), profileId]);
export const label = z.string().trim().min(1).max(40);
export const note = z.string().trim().max(80);
export const entityId = z.string().min(1).max(192);
export function isAgy(provider: string | null | undefined, aliases: readonly string[] = []) {
  if (!provider) return false;
  const base = provider.split("/")[0];
  return base === "antigravity" || aliases.includes(provider) || aliases.includes(base);
}

export const quotaWindow = z.object({
  id: z.string().min(1).max(180),
  pool: z.string().min(1).max(80),
  label: z.string().min(1).max(100),
  period: z.string().min(1).max(30),
  remaining: z.number().min(0).max(1).nullable(),
  resetAt: z.iso.datetime({ offset: true }).nullable(),
});
export const quota = z.object({
  observedAt: z.iso.datetime({ offset: true }),
  plan: z.string().max(100).nullable(),
  windows: z.array(quotaWindow).max(64),
  source: z.enum(["agy", "snapshot"]).optional(),
});
export type Quota = z.infer<typeof quota>;
export const quotaIssue = z.enum(["sign-in", "agy-unavailable", "no-quota", "network", "timeout", "error"]);
export type QuotaIssue = z.infer<typeof quotaIssue>;

export const account = z.object({
  id: accountId,
  label,
  note,
  availability: z.enum(["system", "ready", "sign-in", "unverified"]),
  quota: quota.nullable(),
  quotaIssue: quotaIssue.optional(),
  quotaRefreshing: z.boolean().optional(),
  manualOnly: z.boolean().default(false),
  models: z.array(z.string()).optional(),
  cooldowns: z.array(cooldown).optional(),
});

export const accounts = z.object({
  entries: z.array(account),
  providers: z.array(z.string()).optional(),
  defaultId: z.union([accountId, z.literal("auto")]),
  canPrepareLogin: z.boolean(),
  routing: routingSettings.default(defaultRouting),
});

export const display = defineSettings({
  id: "display", scope: "host", version: 1,
  schema: z.object({ showQuotaShortcut: z.boolean().default(false) }),
});

export const list = defineRpc({ name: "accounts.list", input: z.object({}), output: accounts });
const scope = z.object({ accountId });
const done = z.object({ ok: z.literal(true) });

export const refreshQuotas = defineRpc({
  name: "accounts.refresh-quotas",
  input: z.object({ accountId: accountId.optional(), force: z.boolean().optional() }),
  output: accounts,
});

export const edit = defineRpc({
  name: "accounts.edit",
  input: z.discriminatedUnion("action", [
    z.object({ action: z.literal("add"), label }),
    scope.extend({ action: z.literal("rename"), label, note }),
    scope.extend({ action: z.literal("move"), by: z.union([z.literal(-1), z.literal(1)]) }),
    z.object({ action: z.literal("default"), accountId: accounts.shape.defaultId }),
    scope.extend({ action: z.literal("quota"), snapshot: quota.nullable() }),
    scope.extend({ action: z.literal("manual"), enabled: z.boolean() }),
    z.object({ action: z.literal("routing"), options: routingSettings.partial() }),
    scope.extend({ action: z.literal("remove") }),
  ]),
  output: accounts,
});

export const login = defineRpc({
  name: "accounts.login-command", input: scope, output: z.object({ command: z.string() }),
});

export const sessionAccount = defineRpc({
  name: "accounts.session", input: z.object({ agentId: entityId }),
  output: z.object({ effective: accountId, next: accountId.nullable(), model: z.string().nullish(), busy: z.boolean().optional() }),
});

export const sessionSwitch = defineRpc({
  name: "accounts.switch", input: sessionAccount.input.extend({
    next: accountId.nullable(), when: z.enum(["on-open", "now"]),
  }), output: done,
});

export const assigned = defineRpc({
  name: "accounts.agents", input: scope, output: z.object({
    entries: z.array(z.object({ id: entityId, title: z.string().nullable(), workspaceId: z.string().nullable() })),
  }),
});

export const migrate = defineRpc({
  name: "accounts.migrate",
  input: z.object({ from: accountId, to: accountId, mode: z.enum(["on-open", "closed", "now"]) }),
  output: z.object({ changed: z.number(), skipped: z.number() }),
});

export const recover = defineRpc({
  name: "accounts.recover",
  input: z.object({ accountId: profileId, preview: z.boolean().optional() }),
  output: z.object({ folder: z.string().nullable(), items: z.array(z.string()) }),
});

export const startLogin = defineRpc({
  name: "accounts.login-start", input: z.object({ accountId: profileId }),
  output: z.object({ id: z.uuid(), url: z.url() }),
});
const loginProblem = z.object({
  ok: z.literal(false),
  issue: z.enum([
    "invalid-code", "different-attempt", "code-rejected", "google-rejected", "dns", "proxy", "tls",
    "connection", "timed-out", "credentials-not-saved", "cli-failed",
  ]),
});
export type LoginProblem = z.infer<typeof loginProblem>;

export const finishLogin = defineRpc({
  name: "accounts.login-finish",
  input: z.object({ id: z.uuid(), code: z.string().min(1).max(4096) }),
  output: z.union([done, loginProblem]),
});
export const cancelLogin = defineRpc({
  name: "accounts.login-cancel", input: z.object({ id: z.uuid() }), output: done,
});

export const signOut = defineRpc({
  name: "accounts.sign-out", input: z.object({ accountId: profileId }), output: accounts,
});

export const resumeAccount = defineRpc({ name: "accounts.resume", input: scope, output: accounts });
