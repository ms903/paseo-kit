#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, open, mkdir, rename, unlink, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const registry = "https://raw.githubusercontent.com/ms903/paseo-kit/plugin-registry";
const repository = "ms903/paseo-kit";
const ids = ["antigravity-accounts", "antigravity-artifacts", "ccusage-stats", "colab-status", "file-download",
  "heartbeat-status", "host-monitor", "media-studio", "paseo-latex-companion", "tab-recovery"];

function isKitRemote(remote) {
  if (typeof remote !== "string") return false;
  if (/^git@github\.com:ms903\/paseo-kit(?:\.git)?$/i.test(remote)) return true;
  try {
    const url = new URL(remote);
    return url.hostname === "github.com" && url.pathname.replace(/^\//, "").replace(/\.git$/, "").toLowerCase() === repository;
  } catch { return false; }
}

function git(directory, ...args) {
  return execFileSync("git", args, { cwd: directory, encoding: "utf8", timeout: 120_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

async function detail(id) {
  // Use the same proxy settings as the curl command used to download this tool.
  const text = execFileSync("curl", ["--fail", "--silent", "--show-error", "--location", "--max-time", "20",
    `${registry}/plugins/ms903/${id}.json`], { encoding: "utf8", maxBuffer: 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  return JSON.parse(text);
}

/** Inspect installed code and release pins before stopping the daemon or changing a source. */
export async function planMigration(directory, readDetail = detail) {
  const home = await realpath(directory);
  const configFile = path.join(home, "config.json");
  const sourcesFile = path.join(home, "plugins", "sources.json");
  const [configText, sourcesText] = await Promise.all([readFile(configFile, "utf8"), readFile(sourcesFile, "utf8")]);
  const config = JSON.parse(configText), sources = JSON.parse(sourcesText);
  const entries = [], skipped = [];
  for (const id of ids) {
    const record = sources[id], configured = config.plugins?.[id];
    if (!configured || !record || !isKitRemote(record.remote) || (record.kind && record.kind !== "git")) continue;
    const identity = { url: registry, id: `ms903/${id}` };
    if (record.registry && (record.registry.url !== identity.url || record.registry.id !== identity.id)) {
      skipped.push({ id, reason: "已使用其他注册表" });
      continue;
    }
    const pluginRoot = path.join(home, "plugins", id);
    const installedPath = await realpath(configured.path);
    const parts = path.relative(pluginRoot, installedPath).split(path.sep);
    if (parts.length !== 4 || !/^(?:[a-f0-9]{12}-)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(parts[0]) ||
        parts[1] !== "checkout" || parts[2] !== "plugins" || parts[3] !== id) {
      throw new Error(`${id} 的安装目录不符合 Paseo 管理的 Git 来源格式`);
    }
    const checkout = path.join(pluginRoot, parts[0], "checkout");
    if (await realpath(checkout) !== checkout) {
      throw new Error(`${id} 的安装目录存在重定向`);
    }
    const published = await readDetail(id);
    const artifact = published.artifact;
    const pluginPath = `plugins/${id}`;
    if (published.id !== identity.id || artifact?.kind !== "git" || !isKitRemote(artifact.remote) ||
        artifact.pluginPath !== pluginPath || !/^[a-f0-9]{40}$/.test(artifact.commit)) {
      throw new Error(`${id} 的发布记录与已安装来源不匹配`);
    }
    const current = git(checkout, "rev-parse", "HEAD"), target = artifact.commit;
    try { git(checkout, "cat-file", "-e", `${target}^{commit}`); }
    catch { git(checkout, "fetch", "--no-tags", record.remote, target); }
    const unchanged = git(checkout, "rev-parse", `${current}:${pluginPath}`) === git(checkout, "rev-parse", `${target}:${pluginPath}`);
    const align = unchanged && current !== target;
    if (align && git(checkout, "status", "--porcelain", "--untracked-files=normal")) {
      skipped.push({ id, reason: "安装目录有本地修改，无法对齐发布提交" });
      continue;
    }
    entries.push({ id, checkout, current, target, unchanged, align, identity, migrate: !record.registry });
  }
  return { home, configFile, sourcesFile, configText, sourcesText, entries, skipped };
}

async function lock(directory) {
  const file = path.join(directory, "plugins", ".kit-update-migration.lock");
  const content = JSON.stringify({ pid: process.pid, nonce: randomUUID() });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await writeFile(file, content, { flag: "wx", mode: 0o600 });
      return async () => { if (await readFile(file, "utf8") === content) await unlink(file); };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const existing = JSON.parse(await readFile(file, "utf8"));
      if (!Number.isInteger(existing.pid) || existing.pid <= 0) throw new Error("迁移锁记录无法识别");
      try { process.kill(existing.pid, 0); }
      catch (error) {
        if (error.code !== "ESRCH") throw error;
        await unlink(file);
        continue;
      }
      throw new Error("另一项来源迁移仍在运行");
    }
  }
  throw new Error("无法取得迁移锁，请重试");
}

async function assertSnapshot(plan) {
  const [config, sources] = await Promise.all([readFile(plan.configFile, "utf8"), readFile(plan.sourcesFile, "utf8")]);
  if (config !== plan.configText || sources !== plan.sourcesText) throw new Error("安装记录在检查期间发生了变化，请重试");
  for (const entry of plan.entries) {
    if (git(entry.checkout, "rev-parse", "HEAD") !== entry.current) throw new Error(`${entry.id} 的安装提交发生了变化，请重试`);
  }
}

/** Change only managed-source metadata and equivalent release checkouts. */
export async function applyMigration(plan, ensureStopped) {
  if (typeof ensureStopped !== "function") throw new Error("需要确认 daemon 已停止后再迁移");
  const changes = plan.entries.filter(entry => entry.migrate || entry.align);
  if (!changes.length) return { changed: 0, backup: null };
  const unlock = await lock(plan.home);
  const moved = [];
  let temporary;
  try {
    await ensureStopped();
    await assertSnapshot(plan);
    const backup = path.join(plan.home, "kit-update-backups", randomUUID());
    await mkdir(backup, { recursive: true, mode: 0o700 });
    await writeFile(path.join(backup, "sources.json"), plan.sourcesText, { mode: 0o600, flag: "wx" });
    await writeFile(path.join(backup, "revisions.json"), JSON.stringify(changes.map(({ id, checkout, current, target }) =>
      ({ id, checkout, current, target })), null, 2) + "\n", { mode: 0o600, flag: "wx" });
    const sources = JSON.parse(plan.sourcesText);
    for (const entry of changes) {
      if (entry.align) {
        // The entire plugin tree (including its lockfile) was compared above.
        // Recheck local edits after the daemon stopped and before moving its checkout.
        if (git(entry.checkout, "status", "--porcelain", "--untracked-files=normal")) {
          throw new Error(`${entry.id} 的安装目录发生了变化，请重试`);
        }
        let branch = "";
        try { branch = git(entry.checkout, "symbolic-ref", "--quiet", "--short", "HEAD"); }
        catch (error) { if (error.status !== 1) throw error; }
        moved.push({ ...entry, branch });
        git(entry.checkout, "checkout", "--detach", entry.target);
      }
      sources[entry.id] = { ...sources[entry.id], registry: entry.identity };
    }
    await ensureStopped();
    const [config, metadata] = await Promise.all([readFile(plan.configFile, "utf8"), readFile(plan.sourcesFile, "utf8")]);
    if (config !== plan.configText || metadata !== plan.sourcesText) throw new Error("安装记录发生了变化，请重试");
    temporary = plan.sourcesFile + "." + randomUUID() + ".tmp";
    const file = await open(temporary, "wx", 0o600);
    try { await file.writeFile(JSON.stringify(sources, null, 2) + "\n"); await file.sync(); }
    finally { await file.close(); }
    await rename(temporary, plan.sourcesFile);
    return { changed: changes.length, backup };
  } catch (error) {
    const failures = [];
    for (const entry of moved.reverse()) {
      try {
        if (entry.branch) git(entry.checkout, "checkout", entry.branch);
        else git(entry.checkout, "checkout", "--detach", entry.current);
      } catch (failure) { failures.push(failure); }
    }
    if (failures.length) throw new AggregateError([error, ...failures], "迁移失败，部分安装提交需从备份记录恢复");
    throw error;
  } finally {
    if (temporary) await unlink(temporary).catch(error => { if (error.code !== "ENOENT") throw error; });
    await unlock();
  }
}

function cliCommand(cli, home, args) {
  return execFileSync(cli, [...args, "--home", home], { encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] });
}

function status(cli, home) { return JSON.parse(cliCommand(cli, home, ["daemon", "status", "--json"])); }

async function serviceController(cli, home, state) {
  if (process.platform === "linux" && state.pid) {
    const group = await readFile(`/proc/${state.pid}/cgroup`, "utf8").catch(() => "");
    const unit = group.trim().split("/").reverse().find(part => part.endsWith(".service") && !/^user@\d+\.service$/.test(part));
    if (unit) {
      if (!group.includes("/user.slice/")) throw new Error(`请先停止系统服务 ${unit}，再使用 --apply 迁移`);
      return {
        stop: () => execFileSync("systemctl", ["--user", "stop", unit], { stdio: "inherit", timeout: 120_000 }),
        start: () => execFileSync("systemctl", ["--user", "start", unit], { stdio: "inherit", timeout: 120_000 }),
      };
    }
  }
  const keepTerminals = cliCommand(cli, home, ["daemon", "stop", "--help"]).includes("--keep-terminals");
  return {
    stop: () => cliCommand(cli, home, ["daemon", "stop", ...(keepTerminals ? ["--keep-terminals"] : [])]),
    start: () => cliCommand(cli, home, ["daemon", "start"]),
  };
}

async function main(args) {
  let home = process.env.PASEO_HOME || path.join(homedir(), ".paseo"), cli = "paseo";
  let apply = false, restart = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--home" && args[i + 1]) home = path.resolve(args[++i]);
    else if (args[i] === "--paseo" && args[i + 1]) cli = args[++i];
    else if (args[i] === "--apply") apply = true;
    else if (args[i] === "--restart") restart = true;
    else if (args[i] === "--help") {
      console.log("node migrate-kit-updates.mjs [--home <daemon目录>] [--paseo <CLI路径>] [--apply] [--restart]\n默认预览。--apply 写入来源；--restart 在迁移前后停止、启动正在运行的 daemon。");
      return;
    } else throw new Error(`无法识别参数 ${args[i]}`);
  }
  const plan = await planMigration(home);
  for (const entry of plan.entries) console.log(`${entry.id}  ${entry.current.slice(0, 7)} → ${entry.target.slice(0, 7)}  ${entry.unchanged ? "已安装相同代码" : "有独立版本待更新"}`);
  for (const { id, reason } of plan.skipped) console.log(`${id}  跳过：${reason}`);
  if (!apply) { console.log("预览完成。使用 --apply 写入，正在运行的 daemon 还需 --restart 重新加载来源。"); return; }
  if (!plan.entries.some(entry => entry.migrate || entry.align)) { console.log("已使用独立更新来源。"); return; }
  const state = status(cli, plan.home);
  const running = state.localDaemon !== "stopped";
  if (running && !restart) throw new Error("daemon 正在运行，请加 --restart，或先停止 daemon 后迁移");
  const controller = running ? await serviceController(cli, plan.home, state) : null;
  if (controller) controller.stop();
  try {
    const result = await applyMigration(plan, () => {
      if (status(cli, plan.home).localDaemon !== "stopped") throw new Error("daemon 尚未停止，请先停止其服务后重试");
    });
    console.log(`已迁移 ${result.changed} 个插件。备份 ${result.backup}`);
  } finally { if (controller) controller.start(); }
  if (plan.skipped.length) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
