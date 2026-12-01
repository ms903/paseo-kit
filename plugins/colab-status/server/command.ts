import { spawn } from "node:child_process";
import { userInfo } from "node:os";
import { join } from "node:path";

export class StatusError extends Error {
  constructor(readonly issue: "missing" | "unavailable" | "invalid" | "timeout") {
    super(issue);
  }
}

// Paseo's plugin worker allows 30 seconds per RPC. The Python wrapper may spawn
// two official CLI processes; stop their entire Linux process group on timeout.
const TIMEOUT_MS = 25_000;
const MAX_BYTES = 1024 * 1024;

function invoke(command: string, env: NodeJS.ProcessEnv, signal: AbortSignal, timeoutMs: number): Promise<string> {
  if (signal.aborted) return Promise.reject(new StatusError("unavailable"));
  return new Promise((resolve, reject) => {
    const child = spawn(command, ["status", "--all", "--json"], {
      env, detached: true, shell: false, stdio: ["ignore", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    let length = 0;
    let failure: StatusError | undefined;
    const kill = (issue: StatusError["issue"]) => {
      if (failure) return;
      failure = new StatusError(issue);
      if (child.pid) {
        try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
      }
    };
    const abort = () => kill("unavailable");
    signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => kill("timeout"), timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      if (failure) return;
      length += chunk.length;
      if (length > MAX_BYTES) kill("invalid");
      else chunks.push(chunk);
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      failure ??= new StatusError(error.code === "ENOENT" ? "missing" : "unavailable");
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (failure) reject(failure);
      // Upstream returns 1 with valid JSON when any account has a partial failure.
      else if ((code === 0 || code === 1) && length > 0) resolve(Buffer.concat(chunks).toString("utf8"));
      else reject(new StatusError("unavailable"));
    });
  });
}

export async function readColabCommand(signal: AbortSignal, env = process.env, timeoutMs = TIMEOUT_MS): Promise<string> {
  if (process.platform !== "linux") throw new StatusError("unavailable");
  // install.sh uses the passwd home (or COLAB_CTL_HOME), even when the daemon has another HOME.
  const home = env.COLAB_CTL_HOME || userInfo().homedir;
  try {
    return await invoke(join(home, ".local", "bin", "colab-ctl"), env, signal, timeoutMs);
  } catch (error) {
    if (!(error instanceof StatusError) || error.issue !== "missing") throw error;
    return invoke("colab-ctl", env, signal, timeoutMs);
  }
}
