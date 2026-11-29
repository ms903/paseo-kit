import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { LoginProblem } from "../shared/accounts";
import type { Profiles } from "./profiles";

const GOOGLE_ORIGIN = "https://accounts.google.com";
const LOGIN_CODE = /^[\w./~+=-]{8,2048}$/;
const START_TIMEOUT_MS = 15_000;
// The Paseo daemon drops a plugin RPC after 30 seconds.
const SUBMIT_TIMEOUT_MS = 24_000;
const LOGIN_EXPIRY_MS = 4 * 60_000;
const DIAGNOSTIC_TAIL = 8_192;

type Session = {
  profile: string;
  process: ChildProcessWithoutNullStreams;
  expires: ReturnType<typeof setTimeout>;
  prompt: { state: string; redirect: URL } | null;
  submitting: boolean;
  done: Promise<number | null>;
};

function loginPrompt(value: string) {
  // The CLI's output can split the authorization URL across chunks.
  for (const match of value.matchAll(/https:\/\/[^\s<>"'\x1b]+(?=[\s<>"'\x1b])/g)) {
    try {
      const url = new URL(match[0]);
      if (url.origin !== GOOGLE_ORIGIN || url.username || url.password || !url.searchParams.get("client_id")) continue;
      const state = url.searchParams.get("state");
      if (!state) continue;
      const redirect = new URL(url.searchParams.get("redirect_uri") ?? "");
      const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(redirect.hostname) &&
        (redirect.protocol === "http:" || redirect.protocol === "https:");
      if (redirect.username || redirect.password || (!loopback && redirect.origin !== "https://antigravity.google")) continue;
      return { url, state, redirect };
    } catch {
      // The CLI may print other links before the Google authorization URL.
    }
  }
}

function codeFromPaste(raw: string, { state, redirect }: NonNullable<Session["prompt"]>): string | LoginProblem {
  const value = raw.trim();
  if (LOGIN_CODE.test(value)) return value;
  if (value.includes("%")) {
    try {
      const decoded = decodeURIComponent(value);
      if (LOGIN_CODE.test(decoded)) return decoded;
    } catch { /* A callback URL is parsed below. */ }
  }

  let callback: URL;
  try {
    callback = new URL(value);
  } catch {
    return { ok: false, issue: "invalid-code" };
  }
  if (callback.origin !== redirect.origin || callback.pathname !== redirect.pathname || callback.username ||
      callback.password || callback.searchParams.get("state") !== state) {
    return { ok: false, issue: "different-attempt" };
  }
  const code = callback.searchParams.get("code");
  if (!code || !LOGIN_CODE.test(code)) {
    return { ok: false, issue: "invalid-code" };
  }
  return code;
}

function loginIssue(output: string): LoginProblem["issue"] {
  if (/\b(?:invalid_grant|expired_token)\b/i.test(output)) return "code-rejected";
  if (/\b(?:access_denied|org_internal|invalid_client|unauthorized_client|redirect_uri_mismatch)\b/i.test(output)) return "google-rejected";
  if (/\blookup [^\s:]+(?: on |:)|no such host|failure in name resolution/i.test(output)) return "dns";
  if (/\bx509:|certificate verify failed|certificate has expired/i.test(output)) return "tls";
  if (/\bproxyconnect\b|proxy authentication required|proxy tunnel|token exchange failed: Post [^\r\n]+: Bad Gateway/i.test(output)) return "proxy";
  if (/connection (?:refused|reset)|network is unreachable|i\/o timeout|TLS handshake timeout|context deadline exceeded/i.test(output)) return "connection";
  if (/read-only file system|no space left on device|failed to (?:save|write|store) (?:the )?(?:OAuth )?(?:credentials|token)/i.test(output)) return "credentials-not-saved";
  return "cli-failed";
}

export class LoginSessions {
  private readonly active = new Map<string, Session>();
  private readonly starting = new Set<string>();
  private disposed = false;

  constructor(private readonly profiles: Profiles) {}

  profileOf(id: string) {
    return this.active.get(id)?.profile;
  }

  busy(profile: string) {
    return this.starting.has(profile) || [...this.active.values()].some((session) => session.profile === profile);
  }

  async start(profile: string, beforeSpawn?: () => Promise<void>) {
    if (this.disposed || this.starting.has(profile)) throw new Error("A sign-in is already being prepared.");
    this.starting.add(profile);
    try {
      for (const [id, session] of this.active) {
        if (session.profile !== profile) continue;
        if (session.submitting) throw new Error("This account is completing a sign-in.");
        this.cancel(id);
        await session.done;
      }
      await beforeSpawn?.();

      const [executable, ...args] = await this.profiles.prepareLogin(profile, ["acp", "--login"]);
      if (this.disposed) throw new Error("The plugin stopped.");
      const process = spawn(executable, args, { stdio: "pipe" });
      process.stdin.on("error", () => {});
      const done = new Promise<number | null>((resolve) => {
        process.once("error", () => resolve(null));
        process.once("close", (code) => resolve(code));
      });
      const id = randomUUID();
      const session: Session = { profile, process, prompt: null, submitting: false, done,
        expires: setTimeout(() => this.cancel(id), LOGIN_EXPIRY_MS) };
      session.expires.unref();
      this.active.set(id, session);

      try {
        const prompt = await new Promise<NonNullable<ReturnType<typeof loginPrompt>>>((resolve, reject) => {
          const { stdout, stderr } = process;
          let out = "";
          let err = "";
          const finish = () => {
            clearTimeout(timeout);
            stdout.off("data", onOut);
            stderr.off("data", onErr);
          };
          const timeout = setTimeout(() => {
            finish();
            reject(new Error("agy did not produce a Google login link for this profile."));
          }, START_TIMEOUT_MS);
          const scan = (buffer: string) => {
            const prompt = loginPrompt(buffer);
            if (prompt) {
              finish();
              resolve(prompt);
            }
          };
          const onOut = (chunk: Buffer) => scan(out = (out + chunk.toString("utf8")).slice(-32_768));
          const onErr = (chunk: Buffer) => scan(err = (err + chunk.toString("utf8")).slice(-32_768));
          stdout.on("data", onOut);
          stderr.on("data", onErr);
          void done.then(() => {
            finish();
            reject(new Error("The isolated agy login ended before opening Google sign-in."));
          });
        });
        // CLI output can include sign-in details. Drain it without logging or forwarding it.
        process.stdout.resume();
        process.stderr.resume();
        session.prompt = { state: prompt.state, redirect: prompt.redirect };
        return { id, url: prompt.url.href };
      } catch (error) {
        this.cancel(id);
        throw error;
      }
    } finally {
      this.starting.delete(profile);
    }
  }

  async finish(id: string, input: string): Promise<LoginProblem | undefined> {
    const session = this.active.get(id);
    if (!session?.prompt) throw new Error("This sign-in has expired. Start a new sign-in.");
    if (session.submitting) throw new Error("This account is completing a sign-in.");
    // Parse before consuming the session so an invalid paste can be corrected.
    const code = codeFromPaste(input, session.prompt);
    if (typeof code !== "string") return code;
    session.submitting = true;
    clearTimeout(session.expires);
    const wait = new AbortController();
    const { stdin, stdout, stderr } = session.process;
    let out = "";
    let err = "";
    const onOut = (chunk: Buffer) => { out = (out + chunk.toString("utf8")).slice(-DIAGNOSTIC_TAIL); };
    const onErr = (chunk: Buffer) => { err = (err + chunk.toString("utf8")).slice(-DIAGNOSTIC_TAIL); };
    stdout.on("data", onOut);
    stderr.on("data", onErr);

    try {
      const before = await this.profiles.signInFiles(session.profile);
      const expires = delay(SUBMIT_TIMEOUT_MS, undefined, { signal: wait.signal }).catch(() => undefined);
      const submitted = new Promise<number | null>((resolve, reject) => {
        stdin.write(code + "\n", (error) => {
          if (error) reject(new Error("agy stopped accepting authorization codes. Start a new sign-in."));
          else void session.done.then(resolve);
        });
      });
      const result = await Promise.race([submitted, expires]);
      if (this.active.get(id) !== session) throw new Error("This sign-in expired or was cancelled.");
      if (result === undefined) return { ok: false, issue: "timed-out" };
      if (result !== 0) {
        // The CLI can include the URL or authorization code in errors. Return only a known reason.
        return { ok: false, issue: loginIssue(out + "\n" + err) };
      }
      const after = await this.profiles.signInFiles(session.profile);
      if (![...after].some((entry) => !before.has(entry))) {
        return { ok: false, issue: "credentials-not-saved" };
      }
    } finally {
      stdout.off("data", onOut);
      stderr.off("data", onErr);
      wait.abort();
      this.cancel(id);
    }
  }

  cancel(id: string) {
    const session = this.active.get(id);
    if (!session) return;
    this.active.delete(id);
    clearTimeout(session.expires);
    session.process.stdin.destroy();
    if (session.process.exitCode === null && session.process.signalCode === null) {
      session.process.kill("SIGTERM");
      const force = setTimeout(() => session.process.kill("SIGKILL"), 1_000);
      force.unref();
      void session.done.then(() => clearTimeout(force));
    }
  }

  stop() {
    this.disposed = true;
    for (const id of this.active.keys()) this.cancel(id);
  }
}
