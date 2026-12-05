#!/usr/bin/env node
import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, open, mkdir, rename, unlink, realpath, rmdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

const exec = promisify(execFile);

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
export async function planMigration(directory, readDetail = detail, { fetch = false } = {}) {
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
    catch {
      if (!fetch) { skipped.push({ id, reason: "发布提交尚未下载，执行迁移时再获取" }); continue; }
      git(checkout, "fetch", "--no-tags", record.remote, target);
    }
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

async function lock(directory, name = ".kit-update-migration.lock") {
  const file = path.join(directory, "plugins", name);
  const content = JSON.stringify({ pid: process.pid, nonce: randomUUID() });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await writeFile(file, content, { flag: "wx", mode: 0o600 });
      return async () => { if (await readFile(file, "utf8") === content) await unlink(file); };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const reclaim = file + ".reclaim";
      await mkdir(reclaim, { mode: 0o700 });
      try {
        let existing;
        try { existing = JSON.parse(await readFile(file, "utf8")); }
        catch (error) { if (error.code === "ENOENT") continue; throw error; }
        if (!Number.isInteger(existing.pid) || existing.pid <= 0) throw new Error("迁移锁记录无法识别");
        try { process.kill(existing.pid, 0); }
        catch (error) {
          if (error.code !== "ESRCH") throw error;
          await unlink(file);
          continue;
        }
      } finally { await rmdir(reclaim); }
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

async function run(command, args, options = {}) {
  const { stdout } = await exec(command, args, { encoding: "utf8", timeout: 30_000, maxBuffer: 1024 * 1024, ...options });
  return stdout;
}

async function status(cli, home) {
  return JSON.parse(await run(cli, ["daemon", "status", "--json", "--home", home]));
}

function unitName(value) {
  return typeof value === "string" && /^[a-zA-Z0-9_.@:\\-]+\.service$/.test(value) && !/^user@\d+\.service$/.test(value);
}

/** Verify the service owns this daemon; a terminal's cgroup alone does not prove ownership. */
export async function serviceController(state, explicitUnit, command = run, readGroup = pid => readFile(`/proc/${pid}/cgroup`, "utf8")) {
  if (process.platform !== "linux" || !state.pid) throw new Error("无法确认原启动服务，未停止 daemon。请按原方式停止、运行 --apply，再按原方式启动。");
  if (explicitUnit && !unitName(explicitUnit)) throw new Error("--service 需要用户级 systemd 服务名，例如 paseo.service");
  const group = await readGroup(state.pid).catch(() => "");
  const paths = group.trim().split(/\r?\n/).map(line => line.split(":").slice(2).join(":"));
  const candidates = explicitUnit ? [explicitUnit] : [...new Set(paths.flatMap(group =>
    group.includes("/user.slice/") ? group.split("/").filter(unitName).reverse() : []))];
  if (!explicitUnit) {
    // /proc may be restricted. Match MainPID from systemd instead of falling back to a new CLI launch.
    const list = await command("systemctl", ["--user", "list-units", "--type=service", "--state=running", "--no-legend", "--plain", "--no-pager"]).catch(() => "");
    for (const line of list.split(/\r?\n/)) {
      const unit = line.trim().split(/\s+/)[0];
      if (unitName(unit) && !candidates.includes(unit)) candidates.push(unit);
    }
  }
  for (const unit of candidates) {
    const inspect = async () => Object.fromEntries((await command("systemctl", ["--user", "show", unit,
      "--property=MainPID,ActiveState,ControlGroup,LoadState", "--no-pager"])).trim().split(/\r?\n/).map(line => {
      const index = line.indexOf("=");
      return [line.slice(0, index), line.slice(index + 1)];
    }));
    const service = await inspect().catch(() => null);
    const ownsGroup = service?.ControlGroup && paths.some(group =>
      group === service.ControlGroup || group.startsWith(service.ControlGroup + "/"));
    if (service?.LoadState === "loaded" && service.ActiveState === "active" &&
        (Number(service.MainPID) === state.pid || ownsGroup)) {
      return {
        unit, inspect,
        recoveryCommand: `systemctl --user start '${unit}'`,
        stop: async signal => {
          const latest = await inspect();
          if (latest.MainPID !== service.MainPID || latest.ControlGroup !== service.ControlGroup) {
            throw new Error("原服务在检查后发生变化，未停止 daemon");
          }
          return command("systemctl", ["--user", "stop", unit], { signal });
        },
        start: () => command("systemctl", ["--user", "start", unit]),
      };
    }
  }
  throw new Error("无法确认管理此 daemon 的用户级 systemd 服务，未停止 daemon。可用 --service paseo.service 指定原服务；其他启动方式请手动停止、用 --apply 迁移并按原方式启动。");
}

export async function confirmRestored(readState, original, inspectService, { timeoutMs = 90_000, intervalMs = 500 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = "daemon 尚未就绪";
  do {
    const service = await inspectService();
    if (["failed", "inactive"].includes(service.ActiveState)) throw new Error(`原服务处于 ${service.ActiveState} 状态`);
    let current;
    try { current = await readState(); }
    catch (error) { last = error.message; }
    if (service.ActiveState === "active" && current?.localDaemon === "running" && current.connectedDaemon === "reachable") {
      if (original.serverId && current.serverId !== original.serverId) throw new Error("恢复后的 daemon 标识发生变化");
      if (original.listen && current.listen !== original.listen) throw new Error(`恢复后的监听地址发生变化：${original.listen} → ${current.listen}`);
      return current;
    }
    if (current) last = `service=${service.ActiveState}, daemon=${current.localDaemon}, connection=${current.connectedDaemon}`;
    await delay(Math.min(intervalMs, Math.max(0, deadline - Date.now())));
  } while (Date.now() < deadline);
  throw new Error(`未确认 daemon 恢复连接：${last}`);
}

/** Restore the original service even when stop fails after taking it down or the user presses Ctrl+C. */
export async function withDaemonRecovery({ home, original, controller, readState, action, log = console.log }) {
  let outputClosed = false;
  const report = message => { if (!outputClosed) { try { log(message); } catch {} } };
  const recoveryFile = path.join(home, "kit-update-recovery.json");
  const record = { version: 1, unit: controller.unit, home, recoveryCommand: controller.recoveryCommand,
    createdAt: new Date().toISOString(), serverId: original.serverId, listen: original.listen, phase: "prepared", migrationApplied: false };
  const save = () => writeFile(recoveryFile, JSON.stringify(record, null, 2) + "\n", { mode: 0o600 });
  await save();
  const abort = new AbortController();
  const interrupt = signal => {
    if (!abort.signal.aborted) {
      report(`收到 ${signal}，正在恢复原服务，请稍候。`);
      process.exitCode = signal === "SIGINT" ? 130 : signal === "SIGHUP" ? 129 : 143;
      abort.abort(new Error(`迁移被 ${signal} 中断`));
    }
  };
  const onInt = () => interrupt("SIGINT"), onTerm = () => interrupt("SIGTERM"), onHup = () => interrupt("SIGHUP");
  const onOutputError = error => {
    outputClosed = true;
    if (error.code === "EPIPE") interrupt("SIGHUP");
    else { process.exitCode ||= 1; abort.abort(error); }
  };
  process.on("SIGINT", onInt);
  process.on("SIGTERM", onTerm);
  process.on("SIGHUP", onHup);
  process.stdout.on("error", onOutputError);
  process.stderr.on("error", onOutputError);
  let result, failure, recoveryFailure;
  const check = () => abort.signal.throwIfAborted();
  try {
    report(`原服务 ${controller.unit}；恢复命令 ${controller.recoveryCommand}`);
    report(`恢复记录 ${recoveryFile}`);
    record.phase = "stopping";
    await save();
    await controller.stop(abort.signal);
    check();
    record.phase = "migrating";
    await save();
    result = await action(check);
    record.migrationApplied = true;
  } catch (error) { failure = error; }
  finally {
    try {
      // Start the original service even if saving the current phase or stop itself failed.
      record.phase = "restoring";
      await save().catch(() => {});
      report(`正在恢复 ${controller.unit}…`);
      await controller.start();
      await confirmRestored(readState, original, controller.inspect);
      record.phase = "ready";
      await save().catch(error => report(`服务已恢复，未能更新恢复记录：${error.message}`));
      report("原服务已恢复，daemon 已确认可连接。");
    } catch (error) {
      recoveryFailure = error;
      record.phase = "restore_failed";
      record.error = error.message;
      await save().catch(() => {});
    } finally {
      process.off("SIGINT", onInt);
      process.off("SIGTERM", onTerm);
      process.off("SIGHUP", onHup);
      process.stdout.off("error", onOutputError);
      process.stderr.off("error", onOutputError);
    }
  }
  if (recoveryFailure) {
    throw new AggregateError([failure, recoveryFailure].filter(Boolean),
      `未确认服务恢复：${recoveryFailure.message}\n请执行 ${controller.recoveryCommand}\n查看原因：journalctl --user -u '${controller.unit}' -n 60 --no-pager\n恢复记录 ${recoveryFile}`);
  }
  if (failure) throw failure;
  check();
  return result;
}

async function main(args) {
  let home = process.env.PASEO_HOME || path.join(homedir(), ".paseo"), cli = "paseo";
  let apply = false, restart = false, service;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--home" && args[i + 1]) home = path.resolve(args[++i]);
    else if (args[i] === "--paseo" && args[i + 1]) cli = args[++i];
    else if (args[i] === "--service" && args[i + 1]) service = args[++i];
    else if (args[i] === "--apply") apply = true;
    else if (args[i] === "--restart") restart = true;
    else if (args[i] === "--help") {
      console.log("node migrate-kit-updates.mjs [--home <daemon目录>] [--paseo <CLI路径>] [--service <用户服务名>] [--apply] [--restart]\n默认预览。--restart 仅在确认原用户级 systemd 服务后停止并恢复服务，不会改用 CLI 重新启动 daemon。");
      return;
    } else throw new Error(`无法识别参数 ${args[i]}`);
  }
  const plan = await planMigration(home, detail, { fetch: apply });
  for (const entry of plan.entries) console.log(`${entry.id}  ${entry.current.slice(0, 7)} → ${entry.target.slice(0, 7)}  ${entry.unchanged ? "已安装相同代码" : "有独立版本待更新"}`);
  for (const { id, reason } of plan.skipped) console.log(`${id}  跳过：${reason}`);
  if (!apply) { console.log("预览完成。使用 --apply 写入，正在运行的 daemon 还需 --restart 重新加载来源。"); return; }
  const state = await status(cli, plan.home);
  if (!plan.entries.some(entry => entry.migrate || entry.align)) {
    console.log("已使用独立更新来源。");
    if (restart && state.localDaemon === "stopped") throw new Error("daemon 目前已停止，请先按原方式恢复服务。无需重复迁移。");
    return;
  }
  const running = state.localDaemon !== "stopped";
  if (running && !restart) throw new Error("daemon 正在运行，请加 --restart，或先停止 daemon 后迁移");
  if (running && (state.localDaemon !== "running" || state.connectedDaemon !== "reachable")) throw new Error("daemon 当前尚未确认可连接，未停止服务。请先恢复原服务。");
  if (running && /:0$/.test(state.configuredListen ?? "")) throw new Error("当前配置使用临时端口，未停止 daemon。请先配置固定监听地址，或手动迁移后按原方式启动。");
  const unlock = await lock(plan.home, ".kit-update-run.lock");
  try {
    if (running) {
      const latest = await status(cli, plan.home);
      if (latest.pid !== state.pid || latest.serverId !== state.serverId || latest.listen !== state.listen ||
          latest.localDaemon !== "running" || latest.connectedDaemon !== "reachable") {
        throw new Error("daemon 在检查期间发生变化，未停止服务，请重试");
      }
    }
    const controller = running ? await serviceController(state, service) : null;
    const action = async (check = () => {}) => applyMigration(plan, async () => {
      check();
      if ((await status(cli, plan.home)).localDaemon !== "stopped") throw new Error("daemon 尚未停止，请先停止其服务后重试");
    });
    const result = controller
      ? await withDaemonRecovery({ home: plan.home, original: state, controller, readState: () => status(cli, plan.home), action })
      : await action();
    console.log(`已迁移 ${result.changed} 个插件。备份 ${result.backup}`);
    if (!controller) console.log("daemon 原本已停止；请按原方式启动后重连 App。");
  } finally { await unlock(); }
  if (plan.skipped.length) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    const stderr = String(error.stderr ?? "").trim();
    if (stderr && !error.message.includes(stderr)) console.error(stderr);
    process.exitCode ||= 1;
  });
}
