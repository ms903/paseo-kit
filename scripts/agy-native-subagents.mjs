import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { access, chmod, lstat, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { delimiter, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const supported = new Set(["0.18.1", "0.18.2"]);
const fork = "342d60f06967a72a5897cdd13682593ba8d03738";
const bridgeHash = "784c5f9ee3f3e2255045c215199d9663a8211bfc15c519199e2f0c412cad5793";
const patchedHash = "b942e863eab1761038cfb318e78b05d65c4d771c7ef2cecd505fb07f643e8bd1";
const stockProviderHash = "79e4e4a1a8ee943d2b48d8cdc95611507585a34476afeb4973d4d0a608b449c1";
const stock = `import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createAntigravityProvider } from "./server/provider.js";

export default function contribute(server: PluginServerContext) {
  server.registerProvider(createAntigravityProvider());
  return () => {};
}
`;
const wrapper = `const provider = createAntigravityProvider();
  server.registerProvider({
    ...provider,
    async connect(request) {
      return withAntigravitySubagents(
        await provider.connect(request),
        request.launch?.env,
        request.capabilities.includes("session.subsession"),
      );
    },
  });`;
const digest = data => createHash("sha256").update(data).digest("hex");

export function renderEntry(source) {
  const entry = stock.replace("server.registerProvider(createAntigravityProvider());", wrapper);
  return "// Paseo Kit · Antigravity native subagents\n" + source + "\n" + entry;
}

function bridgeSource() {
  const url = `https://raw.githubusercontent.com/ms903/paseo/${fork}/plugins/antigravity-provider/server/subagents.ts`;
  const source = execFileSync("curl", [
    "--proto", "=https", "--proto-redir", "=https", "--fail", "--silent", "--show-error",
    "--location", "--max-time", "45", url,
  ], { encoding: "utf8", maxBuffer: 128 * 1024 });
  if (digest(source) !== bridgeHash) {
    throw new Error("The downloaded provider adapter does not match its release checksum.");
  }
  return source;
}

async function packageRoot(start, name) {
  let dir = dirname(start);
  while (dir !== dirname(dir)) {
    const manifest = await readFile(join(dir, "package.json"), "utf8").catch(() => null);
    if (manifest && JSON.parse(manifest).name === name) return dir;
    dir = dirname(dir);
  }
  throw new Error("Could not locate " + name + " from " + start);
}

async function onPath() {
  for (const dir of (process.env.PATH || "").split(delimiter)) {
    const candidate = join(dir, "paseo");
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR" && error.code !== "EACCES") throw error;
    }
  }
}

async function cliServer(command) {
  command ??= await onPath();
  if (!command) throw new Error("Use --paseo /path/to/paseo from the daemon service's ExecStart.");
  const entry = await realpath(command);
  await packageRoot(entry, "@getpaseo/cli");
  return packageRoot(createRequire(entry).resolve("@getpaseo/server"), "@getpaseo/server");
}

async function updateProvider(serverDir, action) {
  if (process.platform !== "linux") throw new Error("Run this helper on the Ubuntu daemon host.");
  const root = await realpath(serverDir);
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  if (pkg.name !== "@getpaseo/server" || !supported.has(pkg.version)) {
    throw new Error("Supported npm daemon versions are 0.18.1 and 0.18.2. Found " + pkg.name + " " + pkg.version);
  }
  const directory = join(root, "dist/server/builtin-plugins/antigravity-provider");
  const entry = join(directory, "index.server.ts");
  const st = await lstat(entry);
  if (!st.isFile()) throw new Error("Expected a regular built-in provider entry at " + entry);
  const provider = await readFile(join(directory, "server/provider.ts"));
  if (digest(provider) !== stockProviderHash) throw new Error("The bundled Antigravity provider differs from the supported official build at " + directory);
  const current = await readFile(entry, "utf8");
  const active = digest(current) === patchedHash;
  if (!active && current !== stock) throw new Error("Unrecognized provider entry at " + entry);
  console.log(`Paseo ${pkg.version} · ${active ? "native AGY subagents installed" : "official provider"}\n${entry}`);
  if (action === "status" || (action === "install" && active) || (action === "remove" && !active)) return;
  const next = action === "install" ? renderEntry(bridgeSource()) : stock;
  if (action === "install" && digest(next) !== patchedHash) throw new Error("The generated provider entry does not match the release.");
  const temp = join(directory, ".native-agy-" + randomUUID() + ".tmp");
  try {
    await writeFile(temp, next, { flag: "wx", mode: st.mode & 0o777 });
    await chmod(temp, st.mode & 0o777);
    if ((await readFile(entry, "utf8")) !== current) throw new Error("The installed provider changed during setup. Run status again.");
    await rename(temp, entry);
  } finally {
    await unlink(temp).catch(error => { if (error.code !== "ENOENT") throw error; });
  }
  console.log((action === "install" ? "Installed." : "Restored the official provider.") + " Restart this daemon when its active work has finished.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [action = "status", flag, value, ...extra] = process.argv.slice(2);
  try {
    if (!["status", "install", "remove"].includes(action) || extra.length ||
        (flag !== undefined && (!["--paseo", "--server-dir"].includes(flag) || !value))) {
      throw new Error("Usage: node agy-native-subagents.mjs [status|install|remove] [--paseo /path/to/paseo | --server-dir /path/to/@getpaseo/server]");
    }
    await updateProvider(flag === "--server-dir" ? value : await cliServer(value), action);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
