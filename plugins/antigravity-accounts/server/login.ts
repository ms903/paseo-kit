import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Profiles } from "./profiles";

type Session = {
  profile: string;
  process: ChildProcessWithoutNullStreams;
  expires: ReturnType<typeof setTimeout>;
  state: string | null;
  ready: boolean;
  done: Promise<number | null>;
};

function googleUrl(value: string) {
  for (const match of value.matchAll(/https:\/\/[^\s<>"']+/g)) {
    try {
      const url = new URL(match[0]);
      if (url.hostname === "accounts.google.com" && url.protocol === "https:" && !url.username && !url.password) return url;
    } catch { /* Ignore non-URL prompts. */ }
  }
}

function authorizationCode(raw: string, state: string | null) {
  const trimmed = raw.trim();
  if (/^[a-z0-9/_+.%=-]{8,2048}$/i.test(trimmed)) return trimmed;
  let code: string | null = null;
  try {
    const url = new URL(trimmed);
    const trustedCallback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
      (url.protocol === "http:" || url.protocol === "https:");
    if (trustedCallback && state && url.searchParams.get("state") === state) code = url.searchParams.get("code");
  } catch { /* A login response must be an authorization code or a matching loopback URL. */ }
  if (!code || !/^[a-z0-9/_+.%=-]{8,2048}$/i.test(code)) throw new Error("Enter the authorization code or matching redirect from this login.");
  return code;
}

export class LoginSessions {
  private readonly active = new Map<string, Session>();
  private readonly starting = new Set<string>();
  private disposed = false;

  constructor(private readonly profiles: Profiles) {}

  async start(profile: string) {
    if (this.disposed || this.starting.has(profile)) throw new Error("A sign-in is already being prepared.");
    this.starting.add(profile);
    try {
      for (const [id, session] of this.active) if (session.profile === profile) this.cancel(id);
      const [executable, ...args] = await this.profiles.prepareLogin(profile, ["acp", "--login"]);
      if (this.disposed) throw new Error("The plugin stopped.");
      const process = spawn(executable, args, { stdio: "pipe" });
      process.stdin.on("error", () => {});
      const done = new Promise<number | null>((resolve) => {
        process.once("error", () => resolve(null));
        process.once("close", resolve);
      });
      const id = randomUUID();
      const session: Session = { profile, process, state: null, ready: false, done,
        expires: setTimeout(() => this.cancel(id), 4 * 60_000) };
      session.expires.unref();
      this.active.set(id, session);
      const url = await new Promise<URL>((resolve, reject) => {
        let buffer = "";
        const finish = () => {
          clearTimeout(timeout);
          process.stdout.off("data", data);
          process.stderr.off("data", data);
        };
        const timeout = setTimeout(() => {
          finish();
          reject(new Error("agy did not produce a Google login link. Check the isolated login command in the daemon’s terminal."));
        }, 15_000);
        const data = (chunk: Buffer) => {
          buffer = (buffer + chunk.toString("utf8")).slice(-16_384);
          const match = googleUrl(buffer);
          if (match) {
            finish();
            resolve(match);
          }
        };
        process.stdout.on("data", data);
        process.stderr.on("data", data);
        void done.then(() => {
          finish();
          reject(new Error("The isolated agy login ended before opening Google sign-in."));
        });
      }).catch((error) => { this.cancel(id); throw error; });
      // Drain child output without retaining process logs or codes.
      process.stdout.resume();
      process.stderr.resume();
      session.state = url.searchParams.get("state");
      session.ready = true;
      return { id, url: url.href };
    } finally {
      this.starting.delete(profile);
    }
  }

  async finish(id: string, code: string) {
    const session = this.active.get(id);
    if (!session?.ready) throw new Error("Start a new sign-in.");
    const value = authorizationCode(code, session.state);
    session.ready = false;
    try {
      session.process.stdin.end(value + "\n");
      const outcome = await session.done;
      if (outcome !== 0 || !await this.profiles.ready(session.profile)) {
        throw new Error("agy did not save a verified sign-in under this profile.");
      }
    } finally {
      this.cancel(id);
    }
  }

  cancel(id: string) {
    const session = this.active.get(id);
    if (!session) return;
    this.active.delete(id);
    clearTimeout(session.expires);
    session.process.stdin.destroy();
    session.process.kill("SIGTERM");
  }

  stop() {
    this.disposed = true;
    for (const id of this.active.keys()) this.cancel(id);
  }
}
