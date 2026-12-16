import { access, lstat, mkdir, open, readdir, readlink, realpath, stat, symlink, unlink } from "node:fs/promises";
import { constants, existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { z } from "zod";
import { isAgy, LAUNCH_HOME, profileId, SYSTEM } from "../shared/accounts";
import { missing, privateDirectory, readObject } from "./files";

const agySubdir = "antigravity-cli";
const tokens = new Set(["antigravity-oauth-token", "oauth-token.json", "oauth_token.json", "oauth-tokens.json", "oauth_creds.json", "token.json"]);
const sharedData = ["conversations", "brain", "implicit"];
const ENV_OPTIONS_WITH_ARG = new Set(["-u", "--unset", "-C", "--chdir", "-S", "--split-string"]);
const daemonCommand = z.object({
  agents: z.object({ providers: z.object({ antigravity: z.object({ command: z.array(z.string()).min(1) }) }) }),
});

function commandName(token: string): string {
  return basename(token.replace(/\\/g, "/")).toLowerCase();
}

export function isAgyAcpCommand(command: readonly string[] | undefined): boolean {
  if (!command || command.length === 0) return false;
  let index = 0;
  if (commandName(command[0] ?? "") === "env") {
    index = 1;
    let optionsEnded = false;
    while (index < command.length) {
      const token = command[index]!;
      if (!optionsEnded && token === "--") {
        optionsEnded = true;
        index++;
        continue;
      }
      if (!optionsEnded && token === "-") {
        index++;
        continue;
      }
      if (!optionsEnded && token.startsWith("-")) {
        index += ENV_OPTIONS_WITH_ARG.has(token) ? 2 : 1;
        continue;
      }
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
        index++;
        continue;
      }
      break;
    }
  }
  const executable = command[index];
  if (!executable) return false;
  const name = commandName(executable);
  if (name !== "agy" && name !== "agy.exe" && name !== "agy.cmd") return false;
  return command.slice(index + 1).includes("acp");
}

export function paths(paseoHome = process.env.PASEO_HOME || join(homedir(), ".paseo"),
  sharedGemini = process.env.GEMINI_DIR || join(homedir(), ".gemini")) {
  return { data: resolve(paseoHome, "plugin-data", "antigravity-accounts"), gemini: resolve(sharedGemini) };
}

export class Profiles {
  constructor(readonly data: string, readonly gemini: string) {}

  home(id: string) {
    return join(this.data, "profiles", profileId.parse(id), "kit-home");
  }

  /** Inspect only metadata of known, private credential files in the isolated home. */
  private async credentials(id: string) {
    const home = this.home(id);
    const gemini = join(home, ".gemini");
    const cli = join(gemini, agySubdir);
    const files = new Map<string, string>();
    try {
      for (const dir of [join(this.data, "profiles"), dirname(home), home, gemini, cli]) {
        const stat = await lstat(dir);
        if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0) return files;
      }
      for (const dir of [gemini, cli]) {
        for (const name of tokens) {
          const file = join(dir, name);
          const stat = await lstat(file).catch((error: unknown) => {
            if (missing(error)) return null;
            throw error;
          });
          if (stat?.isFile() && stat.uid === process.getuid?.() && stat.nlink === 1 &&
              (stat.mode & 0o077) === 0 && stat.size > 0) {
            files.set(file, `${file}:${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`);
          }
        }
      }
    } catch (error) {
      if (!missing(error)) throw error;
    }
    return files;
  }

  async signInFiles(id: string): Promise<Set<string>> {
    return new Set((await this.credentials(id)).values());
  }

  async ready(id: string): Promise<boolean> {
    return (await this.credentials(id)).size > 0;
  }

  async signOut(id: string) {
    for (const file of (await this.credentials(id)).keys()) {
      await unlink(file).catch((error: unknown) => { if (!missing(error)) throw error; });
    }
  }

  environment(id: string): Record<string, string> {
    const home = this.home(id);
    return {
      [LAUNCH_HOME]: home,
      HOME: home,
      ...(!Object.hasOwn(process.env, "GIT_CONFIG_GLOBAL") && existsSync(join(process.env.HOME || homedir(), ".gitconfig"))
        ? { GIT_CONFIG_GLOBAL: join(process.env.HOME || homedir(), ".gitconfig") } : {}),
      GEMINI_DIR: join(home, ".gemini"),
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_DATA_HOME: join(home, ".local", "share"),
      XDG_STATE_HOME: join(home, ".local", "state"),
      XDG_CACHE_HOME: join(home, ".cache"),
      XDG_RUNTIME_DIR: join(home, ".run"),
      DBUS_SESSION_BUS_ADDRESS: "unix:path=" + join(home, ".run", "session-bus"),
      GNOME_KEYRING_CONTROL: "",
      GEMINI_API_KEY: "",
      GOOGLE_API_KEY: "",
      GOOGLE_APPLICATION_CREDENTIALS: "",
      // Select agy's file-backed mode, as documented by Paseo's Antigravity provider.
      SSH_CONNECTION: "paseo",
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    };
  }

  async canPrepare() {
    return process.platform === "linux" && await access("/usr/bin/bwrap", constants.X_OK).then(() => true, () => false);
  }

  private providerCache?: { at: number; ids: Promise<string[]> };

  agyProviders() {
    if (this.providerCache && Date.now() - this.providerCache.at < 5_000) return this.providerCache.ids;
    const ids = readObject(join(this.data, "..", "..", "config.json")).then(config => {
      const definitions = z.object({ agents: z.object({ providers: z.record(z.string(), z.unknown()) }) })
        .safeParse(config).data?.agents.providers ?? {};
      const definition = z.object({ extends: z.string().optional(), command: z.array(z.string()).optional() });
      const managed = (id: string, seen: Set<string>): boolean => {
        if (isAgy(id)) return true;
        if (seen.has(id)) return false;
        seen.add(id);
        const item = definition.safeParse(definitions[id]).data;
        if (!item?.extends) return false;
        if (item.extends === "acp") return isAgyAcpCommand(item.command);
        return managed(item.extends, seen);
      };
      return Object.keys(definitions).filter(id => !isAgy(id) && managed(id, new Set()));
    }).catch(() => []);
    this.providerCache = { at: Date.now(), ids };
    return ids;
  }

  async manages(provider: string) {
    return isAgy(provider) || isAgy(provider, await this.agyProviders());
  }

  async agyCommand() {
    const config = await readObject(join(this.data, "..", "..", "config.json")).catch(() => null);
    const command = daemonCommand.safeParse(config).data?.agents.providers.antigravity.command ?? ["agy", "acp"];
    const acp = command.indexOf("acp");
    return acp > 0 ? command.slice(0, acp) : command;
  }

  async prepareLogin(id: string, args: string[] = []) {
    if (!await this.canPrepare()) throw new Error("Install bubblewrap on the Ubuntu daemon to prepare an isolated profile.");
    const home = this.home(id);
    for (const directory of [
      join(this.data, "profiles"), dirname(home), home, join(home, ".config"),
      join(home, ".local"), join(home, ".local", "share"), join(home, ".local", "state"),
      join(home, ".cache"), join(home, ".run"), join(home, ".gemini"), join(home, ".gemini", agySubdir),
    ]) await privateDirectory(directory);

    // Share the conversation history on launch through three explicit data directories.
    // They are read-only while the user performs login in the sandbox.
    for (const name of sharedData) {
      const target = join(this.gemini, agySubdir, name);
      await mkdir(target, { recursive: true, mode: 0o700 });
      const link = join(home, ".gemini", agySubdir, name);
      await symlink(target, link).catch(async (error: unknown) => {
        if ((error as NodeJS.ErrnoException)?.code !== "EEXIST" || await readlink(link) !== target) throw error;
      });
    }

    const scratchMounts = ["--tmpfs", "/tmp", "--tmpfs", "/run"];
    // Ubuntu's resolver file often lives under /run. Preserve the file while hiding session sockets.
    const resolver = await realpath("/etc/resolv.conf").catch(() => null);
    if (resolver && (resolver.startsWith("/run/") || resolver.startsWith("/tmp/")) &&
        await stat(resolver).then((entry) => entry.isFile(), () => false)) {
      scratchMounts.push("--ro-bind-try", resolver, resolver);
    }
    const launcher = [
      "/usr/bin/bwrap", "--die-with-parent", "--unshare-pid", "--new-session",
      "--ro-bind", "/", "/", "--proc", "/proc", "--dev", "/dev", ...scratchMounts,
      "--bind", home, home, "--chdir", home,
      "--unsetenv", "DISPLAY", "--unsetenv", "WAYLAND_DISPLAY",
      "--unsetenv", "GEMINI_API_KEY", "--unsetenv", "GOOGLE_API_KEY",
      "--unsetenv", "GOOGLE_APPLICATION_CREDENTIALS", "--setenv", "BROWSER", "/usr/bin/false",
      "--setenv", "AGY_CLI_DISABLE_AUTO_UPDATE", "1",
    ];
    for (const [name, value] of Object.entries(this.environment(id))) launcher.push("--setenv", name, value);
    // Keep newly created credentials private even when the daemon runs with umask 022.
    // agy accepts --gemini-dir on its ACP command. Print mode and models use the isolated HOME.
    const scoped = args[0] === "acp" ? [...args, "--gemini-dir", join(home, ".gemini")] : args;
    return launcher.concat("--", "/bin/sh", "-c", 'umask 077; exec "$@"', "agy-profile",
      ...await this.agyCommand(), ...scoped);
  }

  async loginCommand(id: string) {
    const args = id === SYSTEM ? await this.agyCommand() : await this.prepareLogin(id);
    // The shell expands only arguments individually quoted for the daemon's terminal.
    return args.map((arg) => "'" + arg.replaceAll("'", "'\\''") + "'").join(" ");
  }
}

/** Copy saved workspace files from a profile without reading its login or following old home links. */
export async function recoverFiles(profiles: Profiles, id: string, preview = false): Promise<{ folder: string | null; items: string[] }> {
  const { createWriteStream } = await import("node:fs");
  const { mkdtemp } = await import("node:fs/promises");
  const { pipeline } = await import("node:stream/promises");
  const current = profiles.home(id);
  const legacy = join(dirname(current), "home");
  const targets: { file: string; path: string; size: number }[] = [];
  let visited = 0;
  async function collect(root: string, subpath: string, prefix: string, depth: number) {
    if (depth > 12) throw new Error("The saved profile folder is too deeply nested.");
    let entries;
    try {
      const directory = join(root, subpath);
      const stat = await lstat(directory);
      if (!stat.isDirectory()) return;
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (missing(error)) return;
      throw error;
    }
    for (const entry of entries) {
      if (++visited > 1000) throw new Error("Too many saved files to recover in one request.");
      if (entry.name.startsWith(".") || tokens.has(entry.name) || entry.isSymbolicLink()) continue;
      const name = join(subpath, entry.name);
      if (entry.isDirectory()) await collect(root, name, prefix, depth + 1);
      else if (entry.isFile()) {
        const file = join(root, name);
        const stat = await lstat(file);
        if (stat.isFile() && stat.nlink === 1) targets.push({ file, path: join(prefix, name), size: stat.size });
      }
    }
  }
  await privateDirectory(join(profiles.data, "profiles"));
  await privateDirectory(dirname(current));
  await collect(current, "", "kit-profile", 0);
  await collect(legacy, "", "previous-profile", 0);
  if (preview || !targets.length) return { folder: null, items: targets.map(({ path }) => path) };
  if (targets.reduce((total, entry) => total + entry.size, 0) > 256 * 1024 * 1024) {
    throw new Error("The saved files exceed the 256 MB recovery limit.");
  }
  const destination = join(profiles.data, "recovered");
  await privateDirectory(destination);
  const folder = await mkdtemp(join(destination, id + "-"));
  const items = [];
  for (const { file, path: relative } of targets) {
    const target = join(folder, relative);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1) continue;
      await pipeline(handle.createReadStream({ autoClose: false }), createWriteStream(target, { flags: "wx", mode: 0o600 }));
    } finally {
      await handle.close();
    }
    items.push(relative);
  }
  return { folder, items };
}
