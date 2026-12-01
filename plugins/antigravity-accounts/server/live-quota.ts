import { execFile, spawn } from "node:child_process";
import { homedir } from "node:os";
import { promisify } from "node:util";
import { z } from "zod";
import { SYSTEM, type Quota, type QuotaIssue } from "../shared/accounts";
import type { AccountStore } from "./accounts";
import type { Profiles } from "./profiles";

const run = promisify(execFile);
const CACHE_MS = 60_000;
// Paseo ends a usage-source fetch at 20s. A slow account can keep probing after its card returns.
const timing = { printMs: 25_000, warmWaitMs: 3_000, coldWaitMs: 15_000, retryMs: 5_000 };
const PLAN_TIMEOUT_MS = 4_500;
const signInNeeded = /authentication (?:required|failed)|no (?:saved )?credentials|not (?:authenticated|signed in)|paste (?:the|your) authorization code|invalid_grant/i;
const stdoutSchema = z.object({
  status: z.string(),
  command: z.object({
    name: z.string(),
    data: z.object({
      groups: z.array(z.object({
        name: z.string().trim().min(1),
        buckets: z.array(z.object({
          id: z.string().min(1),
          name: z.string().trim().min(1),
          window: z.string().trim().min(1),
          remaining_fraction: z.number().min(0).max(1).nullish(),
          reset_time: z.string().nullish(),
          disabled: z.boolean().optional(),
        })),
      })),
    }),
  }).optional(),
});

function resetDate(value: string | null | undefined) {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? new Date(parsed).toISOString() : null;
}

/** agy versions may print a diagnostic line before the JSON result. */
export function parseUsage(stdout: string): Quota["windows"] | undefined {
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start < 0 || end < start) return;
  let value: unknown;
  try {
    value = JSON.parse(stdout.slice(start, end + 1));
  } catch {
    return;
  }
  const result = stdoutSchema.safeParse(value);
  if (result.data?.status !== "SUCCESS" || result.data.command?.name !== "usage") return;
  return result.data.command.data.groups.flatMap(({ name, buckets }) => buckets.filter(({ disabled }) => !disabled).map((bucket) => ({
    id: bucket.id.slice(0, 180),
    pool: name.slice(0, 80),
    label: bucket.name.slice(0, 100),
    period: bucket.window.toLowerCase().slice(0, 30),
    remaining: bucket.remaining_fraction ?? null,
    resetAt: resetDate(bucket.reset_time),
  }))).slice(0, 64);
}

const handshake = z.object({
  agentCapabilities: z.object({ _meta: z.object({ antigravity: z.object({ tier: z.literal(true) }) }) }),
  authMethods: z.array(z.object({ id: z.string() })),
});
const authResult = z.object({
  _meta: z.object({ antigravity: z.object({ tier: z.object({ name: z.string().trim().min(1) }) }) }),
});
const reply = z.object({ id: z.number(), result: z.unknown() });
const ACP_AUTH = "oauth-personal";

async function invocation(profiles: Profiles, id: string, args: string[]) {
  const [command, ...argv] = id === SYSTEM
    ? [...await profiles.agyCommand(), ...args]
    : await profiles.prepareLogin(id, args);
  return { command, argv, options: {
    cwd: id === SYSTEM ? homedir() : profiles.home(id),
    env: { ...process.env, BROWSER: "/usr/bin/false", AGY_CLI_DISABLE_AUTO_UPDATE: "1" },
  } };
}

async function readPlan(profiles: Profiles, id: string, signal: AbortSignal) {
  const { command, argv, options } = await invocation(profiles, id, ["acp", "--disable-telemetry"]);
  if (signal.aborted) return null;
  return new Promise<string | null>((resolve) => {
    const child = spawn(command, argv, { ...options, stdio: "pipe" });
    let finished = false;
    let buffer = "";
    const finish = (plan: string | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      child.stdin.destroy();
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        const stop = setTimeout(() => child.kill("SIGKILL"), 750);
        stop.unref();
        child.once("close", () => clearTimeout(stop));
      }
      resolve(plan);
    };
    const abort = () => finish(null);
    const timer = setTimeout(abort, PLAN_TIMEOUT_MS);
    signal.addEventListener("abort", abort, { once: true });
    const send = (id: number, method: string, params: object) =>
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.length > 128 * 1024) return finish(null);
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (finished) break;
        try {
          const message = reply.parse(JSON.parse(line));
          if (message.id === 1) {
            const capabilities = handshake.safeParse(message.result).data;
            if (!capabilities?.authMethods.some(({ id }) => id === ACP_AUTH)) return finish(null);
            send(2, "authenticate", { methodId: ACP_AUTH });
          } else if (message.id === 2) {
            finish(authResult.safeParse(message.result).data?._meta.antigravity.tier.name.slice(0, 100) ?? null);
          }
        } catch {
          // agy can write non-RPC messages alongside the JSON lines.
        }
      }
    });
    child.stderr.resume();
    child.once("error", abort);
    child.once("exit", abort);
    child.stdin.once("error", abort);
    send(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
  });
}

type Reading = { quota: Quota | null; issue?: QuotaIssue; refreshing?: boolean };
type Probe = { windows: Promise<Reading>; reading: Promise<Reading>; controller: AbortController };

function probeIssue(output: string, code: unknown, killed: boolean): QuotaIssue {
  if (code === "ENOENT" || code === 127) return "agy-unavailable";
  if (signInNeeded.test(output)) return "sign-in";
  if (killed) return "timeout";
  if (/no such host|\blookup [^\s:]+(?: on |:)|x509:|proxyconnect|connection (?:refused|reset)|network is unreachable|i\/o timeout/i.test(output)) return "network";
  return "error";
}

export class LiveQuota {
  private readonly checks = new Map<string, { observed: number; reading: Reading }>();
  private readonly pending = new Map<string, Probe>();
  private readonly planRead = new Map<string, number>();

  constructor(private readonly store: AccountStore, private readonly authInProgress: (id: string) => boolean,
    private readonly limits = timing) {}

  async view() {
    const view = await this.store.view(await this.store.read());
    return { ...view, entries: view.entries.map((entry) => ({
      ...entry, quotaIssue: this.checks.get(entry.id)?.reading.issue, quotaRefreshing: this.pending.has(entry.id),
    })) };
  }

  refresh(id: string, force = false): Promise<Reading> {
    return this.probe(id, force).reading;
  }

  async forUsage(id: string, previous: Quota | null): Promise<Reading> {
    const probe = this.probe(id, false);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([probe.windows, new Promise<Reading>(resolve => {
        timer = setTimeout(() => resolve({ quota: previous, refreshing: true }),
          previous ? this.limits.warmWaitMs : this.limits.coldWaitMs);
      })]);
    } finally {
      clearTimeout(timer);
    }
  }

  private probe(id: string, force: boolean): Pick<Probe, "windows" | "reading"> {
    const running = this.pending.get(id);
    if (running) return running;
    const cached = this.checks.get(id);
    const ttl = cached?.reading.issue ? this.limits.retryMs : CACHE_MS;
    if (!force && cached && Date.now() - cached.observed < ttl) {
      const reading = Promise.resolve(cached.reading);
      return { windows: reading, reading };
    }
    const controller = new AbortController();
    const windows = this.check(id, controller.signal);
    const reading = windows.then(async result => {
      const { quota, issue } = result;
      if (issue || quota?.source !== "agy" || controller.signal.aborted || this.authInProgress(id) ||
          Date.now() - (this.planRead.get(id) ?? 0) < 15 * CACHE_MS) return result;
      const plan = await readPlan(this.store.profiles, id, controller.signal).catch(() => null);
      if (controller.signal.aborted || this.authInProgress(id)) return result;
      this.planRead.set(id, Date.now());
      if (!plan || plan === quota.plan) return result;
      const withPlan = { ...quota, plan };
      await this.store.recordQuota(id, withPlan);
      return { quota: withPlan };
    }).then(result => {
      if (!controller.signal.aborted && !this.authInProgress(id)) this.checks.set(id, { observed: Date.now(), reading: result });
      return result;
    }).finally(() => this.pending.delete(id));
    // Usage waits only for the numbers. A metadata or storage failure still reaches explicit refresh callers.
    void reading.catch(() => undefined);
    const probe = { windows, reading, controller };
    this.pending.set(id, probe);
    return probe;
  }

  async cancel(id: string) {
    const task = this.pending.get(id);
    task?.controller.abort();
    await task?.reading.catch(() => undefined);
  }

  invalidate(id: string) {
    this.checks.delete(id);
    this.planRead.delete(id);
  }

  stop() {
    for (const { controller } of this.pending.values()) controller.abort();
  }

  private async check(id: string, signal: AbortSignal): Promise<Reading> {
    const { profiles } = this.store;
    const entry = (await this.store.read()).accounts.find((account) => account.id === id);
    if (!entry) return { quota: null };
    if (this.authInProgress(id) || signal.aborted) return { quota: entry.quota };
    if (id !== SYSTEM && !await profiles.ready(id)) return { quota: entry.quota, issue: "sign-in" };
    try {
      const { command, argv, options } = await invocation(profiles, id, ["-p", "/usage", "--output-format", "json"]);
      if (this.authInProgress(id) || signal.aborted) return { quota: entry.quota };
      const read = run(command, argv, { ...options, signal, timeout: this.limits.printMs, killSignal: "SIGKILL", maxBuffer: 512 * 1024 });
      // A signed-out print command can prompt for an OAuth code. A quota check is noninteractive.
      read.child.stdin?.end();
      const { stdout, stderr } = await read;
      const windows = parseUsage(stdout);
      if (!windows) return { quota: entry.quota, issue: probeIssue(stdout + "\n" + stderr, null, false) };
      if (!windows.some(({ remaining }) => remaining !== null)) return { quota: entry.quota, issue: "no-quota" };
      const quota: Quota = { windows, plan: entry.quota?.plan ?? null, observedAt: new Date().toISOString(), source: "agy" };
      if (!signal.aborted) await this.store.recordQuota(id, quota);
      return { quota };
    } catch (error) {
      const failure = error as { stdout?: string; stderr?: string; code?: unknown; killed?: boolean };
      return { quota: entry.quota, issue: probeIssue((failure.stdout ?? "") + "\n" + (failure.stderr ?? ""),
        failure.code, failure.killed === true) };
    }
  }
}
