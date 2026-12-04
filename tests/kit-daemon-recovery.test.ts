import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { confirmRestored, serviceController, withDaemonRecovery } from "../scripts/migrate-kit-updates.mjs";

const original = { pid: 42, serverId: "srv_recovery", listen: "192.0.2.108:6767", localDaemon: "running", connectedDaemon: "reachable" };
async function fixture(t: { after(fn: () => Promise<unknown>): void }) {
  const home = await mkdtemp(path.join(os.tmpdir(), "kit-daemon-recovery-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const events: string[] = [];
  let running = true;
  const controller = {
    unit: "paseo.service", recoveryCommand: "systemctl --user start 'paseo.service'",
    stop: async () => { events.push("stop"); running = false; },
    start: async () => { events.push("start"); running = true; },
    inspect: async () => ({ ActiveState: running ? "active" : "inactive" }),
  };
  const options = { home, original, controller, readState: async () => ({ ...original, localDaemon: running ? "running" : "stopped" }),
    log: (line: string) => events.push(line), action: async () => ({ changed: 8, backup: "backup" }) };
  return { options, events, running: () => running, record: async () => JSON.parse(await readFile(path.join(home, "kit-update-recovery.json"), "utf8")) };
}

test("restores the service when stop reports an error after taking the daemon down", async (t) => {
  const f = await fixture(t);
  const stop = f.options.controller.stop;
  f.options.controller.stop = async () => { await stop(); throw new Error("ExecStop failed"); };
  let applied = false;
  f.options.action = async () => { applied = true; return { changed: 8, backup: "backup" }; };
  await assert.rejects(withDaemonRecovery(f.options), /ExecStop failed/);
  assert.equal(applied, false);
  assert.equal(f.running(), true);
  assert.deepEqual(f.events.filter(x => ["stop", "start"].includes(x)), ["stop", "start"]);
  assert.equal((await f.record()).phase, "ready");
  assert.equal((await f.record()).migrationApplied, false);
  assert.equal((await stat(path.join(f.options.home, "kit-update-recovery.json"))).mode & 0o777, 0o600);
});

test("restores the service after a migration failure and reports success only after connection checks", async (t) => {
  const f = await fixture(t);
  f.options.action = async () => { throw new Error("installation changed"); };
  await assert.rejects(withDaemonRecovery(f.options), /installation changed/);
  assert.equal(f.running(), true);
  const success = await fixture(t);
  let checks = 0;
  success.options.readState = async () => {
    checks++;
    return { ...original, localDaemon: checks === 1 ? "not_ready" : "running" };
  };
  assert.deepEqual(await withDaemonRecovery(success.options), { changed: 8, backup: "backup" });
  assert.ok(checks >= 2);
  assert.equal((await success.record()).migrationApplied, true);
});

test("a failed service restart prints the original recovery command and does not report a healthy daemon", async (t) => {
  const f = await fixture(t);
  f.options.controller.inspect = async () => ({ ActiveState: "failed" });
  await assert.rejects(withDaemonRecovery(f.options), error => {
    assert.match((error as Error).message, /systemctl --user start 'paseo.service'/);
    assert.match((error as Error).message, /journalctl --user/);
    return true;
  });
  assert.equal((await f.record()).phase, "restore_failed");
  assert.equal((await f.record()).migrationApplied, true);
  assert.equal(f.events.some(x => x.includes("daemon 已确认可连接")), false);
});

test("readiness refuses changed identities and listen addresses, inactive services and persistent not-ready states", async () => {
  const active = async () => ({ ActiveState: "active" });
  await assert.rejects(confirmRestored(async () => ({ ...original, serverId: "different" }), original, active), /标识发生变化/);
  await assert.rejects(confirmRestored(async () => ({ ...original, listen: "127.0.0.1:9999" }), original, active), /监听地址发生变化/);
  await assert.rejects(confirmRestored(async () => original, original, async () => ({ ActiveState: "inactive" })), /inactive/);
  let serviceChecks = 0;
  await assert.rejects(confirmRestored(async () => original, original,
    async () => ({ ActiveState: serviceChecks++ === 0 ? "deactivating" : "inactive" }), { timeoutMs: 100, intervalMs: 1 }), /inactive/);
  await assert.rejects(confirmRestored(async () => ({ localDaemon: "not_ready" }), original, active, { timeoutMs: 25, intervalMs: 1 }), /未确认 daemon 恢复连接/);
});

test("service discovery matches the daemon PID when proc is unavailable and never falls back to a CLI launch", async () => {
  const commands: string[][] = [];
  const run = async (command: string, args: string[]) => {
    commands.push([command, ...args]);
    if (args.includes("list-units")) return "paseo.service loaded active running Paseo daemon\ntraining.service loaded active running training /home/example/.paseo\n";
    if (args.includes("show")) return `LoadState=loaded\nActiveState=active\nMainPID=${args.includes("paseo.service") ? 42 : 999}\nControlGroup=/unrelated\n`;
    return "";
  };
  const controller = await serviceController(original, undefined, run, async () => { throw new Error("EACCES"); });
  assert.equal(controller.unit, "paseo.service");
  await controller.stop();
  await controller.start();
  assert.deepEqual(commands.slice(-2), [["systemctl", "--user", "stop", "paseo.service"], ["systemctl", "--user", "start", "paseo.service"]]);
  commands.length = 0;
  await assert.rejects(serviceController({ ...original, pid: 777 }, undefined, run, async () => ""), /未停止 daemon/);
  assert.equal(commands.some(args => args.includes("start") || args.includes("stop")), false);
  await assert.rejects(serviceController(original, "training.service", run, async () => ""), /未停止 daemon/);

  let currentPid = 42;
  const mutations: string[] = [];
  const replacingService = async (_: string, args: string[]) => {
    if (args.includes("show")) return `LoadState=loaded\nActiveState=active\nMainPID=${currentPid}\nControlGroup=/paseo\n`;
    mutations.push(args.join(" "));
    return "";
  };
  const guarded = await serviceController(original, "paseo.service", replacingService, async () => "");
  currentPid = 777;
  await assert.rejects(guarded.stop(), /原服务在检查后发生变化/);
  assert.deepEqual(mutations, []);
});

test("cgroup discovery parses v1 and v2 lines separately and verifies a wrapper service owns the daemon", async () => {
  const group = "/user.slice/user-1000.slice/user@1000.service/app.slice/paseo.service";
  const command = async (_: string, args: string[]) => args.includes("show")
    ? `LoadState=loaded\nActiveState=active\nMainPID=999\nControlGroup=${group}\n` : "";
  const controller = await serviceController(original, undefined, command, async () => `12:pids:${group}\n0::${group}/worker\n`);
  assert.equal(controller.unit, "paseo.service");
});

test("Ctrl+C, termination and SSH hangup restore the service before the migration process exits", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "kit-daemon-signal-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const childFile = path.join(home, "interrupted.mjs");
  await writeFile(childFile, `
import { withDaemonRecovery } from ${JSON.stringify(new URL("../scripts/migrate-kit-updates.mjs", import.meta.url).href)};
import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
let running = true;
const home = process.argv[2], mode = process.argv[3];
const original = ${JSON.stringify(original)};
const controller = {
  unit: 'paseo.service', recoveryCommand: "systemctl --user start 'paseo.service'",
  stop: async signal => {
    running = false;
    if (mode === 'stop') {
      console.log('interrupt-here');
      await delay(30_000, undefined, {signal});
    }
  },
  start: async () => { running = true; await writeFile(home + '/restored.json', JSON.stringify({running})); },
  inspect: async () => ({ActiveState: running ? 'active' : 'inactive'}),
};
try {
  await withDaemonRecovery({home, original, controller,
    readState: async () => ({...original, localDaemon: running ? 'running' : 'stopped'}),
    action: async check => { console.log('interrupt-here'); for (;;) {await delay(5);check();} },
  });
} catch(error) {console.error(error.message);process.exitCode ||= 1;}
`);
  for (const [signal, mode, code] of [["SIGINT", "stop", 130], ["SIGTERM", "migration", 143], ["SIGHUP", "migration", 129]] as const) {
    const directory = await mkdtemp(path.join(home, signal));
    const child = spawn(process.execPath, [childFile, directory, mode], { stdio: ["ignore", "pipe", "pipe"] });
    t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); });
    let output = "", signaled = false;
    child.stdout.on("data", chunk => {
      output += chunk;
      if (!signaled && output.includes("interrupt-here")) {
        signaled = true;
        if (signal === "SIGHUP") child.stdout.destroy();
        child.kill(signal);
      }
    });
    child.stderr.on("data", chunk => { output += chunk; });
    const exit = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`recovery timed out: ${output}`)); }, 10_000);
      child.once("error", reject);
      child.once("close", value => { clearTimeout(timer); resolve(value); });
    });
    assert.equal(exit, code, output);
    assert.equal(JSON.parse(await readFile(path.join(directory, "restored.json"), "utf8")).running, true);
    assert.equal(JSON.parse(await readFile(path.join(directory, "kit-update-recovery.json"), "utf8")).phase, "ready");
  }
});
