import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { planMigration, applyMigration } from "../scripts/migrate-kit-updates.mjs";

const registry = "https://raw.githubusercontent.com/ms903/paseo-kit/plugin-registry";
const ids = ["antigravity-accounts", "ccusage-stats", "colab-status", "file-download", "heartbeat-status", "host-monitor", "media-studio", "paseo-latex-companion"];
const git = (directory: string, ...args: string[]) => execFileSync("git", args,
  { cwd: directory, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

async function fixture(t: { after(fn: () => Promise<unknown>): void }) {
  const root = await mkdtemp(path.join(os.tmpdir(), "kit-source-migration-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo"), home = path.join(root, "daemon");
  await mkdir(repo);
  git(repo, "init", "--quiet", "--initial-branch=main");
  git(repo, "config", "user.name", "Fixture");
  git(repo, "config", "user.email", "fixture@example.invalid");
  git(repo, "config", "commit.gpgsign", "false");
  for (const id of ids) {
    const directory = path.join(repo, "plugins", id);
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "code.js"), `export const id = ${JSON.stringify(id)};\n`);
  }
  const commit = (message: string) => { git(repo, "add", "."); git(repo, "commit", "--quiet", "-m", message); return git(repo, "rev-parse", "HEAD"); };
  const released = commit("Published plugin versions");
  await writeFile(path.join(repo, "plugins/file-download/code.js"), "export const fixed = true;\n");
  const installed = commit("Download hotfix");
  await writeFile(path.join(repo, "plugins/ccusage-stats/code.js"), "export const newUsage = true;\n");
  const usage = commit("Only token usage changed");
  const sources: Record<string, any> = { foreign: { kind: "git", remote: "https://github.com/example/foreign.git" } };
  const config: any = { version: 1, plugins: { foreign: { source: "directory", path: "/outside", enabled: false } } };
  const checkouts = new Map<string, string>();
  for (const id of ids) {
    const checkout = path.join(home, "plugins", id, randomUUID(), "checkout");
    await mkdir(path.dirname(checkout), { recursive: true });
    git(root, "clone", "--quiet", repo, checkout);
    git(checkout, "checkout", "--quiet", "--detach", installed);
    sources[id] = { kind: "git", remote: "https://github.com/ms903/paseo-kit.git" };
    config.plugins[id] = { source: "directory", path: path.join(checkout, "plugins", id), enabled: id !== "media-studio" };
    checkouts.set(id, checkout);
  }
  const configText = JSON.stringify(config), sourcesText = JSON.stringify(sources);
  await writeFile(path.join(home, "config.json"), configText);
  await writeFile(path.join(home, "plugins/sources.json"), sourcesText);
  await mkdir(path.join(home, "plugin-settings/antigravity-accounts"), { recursive: true });
  await writeFile(path.join(home, "plugin-settings/antigravity-accounts/prefs.json"), '{"defaultId":"account-two"}');
  await mkdir(path.join(home, "plugin-data/antigravity-accounts"), { recursive: true });
  await writeFile(path.join(home, "plugin-data/antigravity-accounts/accounts.json"), '{"fixture":"account-state"}');
  const targetFor = (id: string) => id === "ccusage-stats" ? usage : id === "file-download" ? installed : released;
  const detail = async (id: string) => ({ id: `ms903/${id}`, artifact: {
    kind: "git", remote: "https://github.com/ms903/paseo-kit.git", pluginPath: `plugins/${id}`, commit: targetFor(id),
  } });
  return { root, home, checkouts, configText, sourcesText, installed, usage, targetFor, detail };
}

test("migrates the screenshot's eight shared Git revisions so only Token Usage has an update", async (t) => {
  const f = await fixture(t);
  const plan = await planMigration(f.home, f.detail);
  assert.equal(plan.entries.length, 8);
  assert.equal(plan.entries.filter((entry: any) => entry.align).length, 6);
  assert.equal(await readFile(path.join(f.home, "plugins/sources.json"), "utf8"), f.sourcesText);
  const result = await applyMigration(plan, async () => {});
  assert.equal(result.changed, 8);
  const sources = JSON.parse(await readFile(path.join(f.home, "plugins/sources.json"), "utf8"));
  assert.deepEqual(sources.foreign, JSON.parse(f.sourcesText).foreign);
  for (const id of ids) assert.deepEqual(sources[id].registry, { url: registry, id: `ms903/${id}` });
  const pending = ids.filter(id => git(f.checkouts.get(id)!, "rev-parse", "HEAD") !== f.targetFor(id));
  assert.deepEqual(pending, ["ccusage-stats"]);
  for (const [id, checkout] of f.checkouts) {
    assert.equal(git(checkout, "status", "--porcelain"), "");
    assert.equal(await readFile(path.join(checkout, "plugins", id, "code.js"), "utf8"),
      id === "file-download" ? "export const fixed = true;\n" : `export const id = ${JSON.stringify(id)};\n`);
  }
  assert.equal(await readFile(path.join(f.home, "config.json"), "utf8"), f.configText);
  assert.equal(await readFile(path.join(f.home, "plugin-settings/antigravity-accounts/prefs.json"), "utf8"), '{"defaultId":"account-two"}');
  assert.equal(await readFile(path.join(f.home, "plugin-data/antigravity-accounts/accounts.json"), "utf8"), '{"fixture":"account-state"}');
  assert.equal(await readFile(path.join(result.backup, "sources.json"), "utf8"), f.sourcesText);
  assert.equal((await stat(path.join(result.backup, "sources.json"))).mode & 0o777, 0o600);
  assert.deepEqual(await applyMigration(await planMigration(f.home, f.detail), async () => {}), { changed: 0, backup: null });
});

test("rolls back equivalent checkouts if the daemon restarts or installation metadata changes", async (t) => {
  const f = await fixture(t);
  const plan = await planMigration(f.home, f.detail);
  let checks = 0;
  await assert.rejects(applyMigration(plan, async () => {
    if (++checks === 2) throw new Error("daemon restarted");
  }), /daemon restarted/);
  for (const checkout of f.checkouts.values()) assert.equal(git(checkout, "rev-parse", "HEAD"), f.installed);
  assert.equal(await readFile(path.join(f.home, "plugins/sources.json"), "utf8"), f.sourcesText);
  await writeFile(path.join(f.home, "config.json"), f.configText + "\n");
  await assert.rejects(applyMigration(plan, async () => {}), /发生了变化/);
  assert.equal(await readFile(path.join(f.home, "plugins/sources.json"), "utf8"), f.sourcesText);
});

test("keeps local edits, foreign registries and invalid published paths out of migration", async (t) => {
  const f = await fixture(t);
  await writeFile(path.join(f.checkouts.get("host-monitor")!, "plugins/host-monitor/code.js"), "local change\n");
  const sources = JSON.parse(f.sourcesText);
  sources["media-studio"].registry = { url: "https://example.invalid", id: "team/media" };
  await writeFile(path.join(f.home, "plugins/sources.json"), JSON.stringify(sources));
  const plan = await planMigration(f.home, f.detail);
  assert.deepEqual(plan.skipped.map((entry: any) => entry.id), ["host-monitor", "media-studio"]);
  await applyMigration(plan, async () => {});
  assert.equal(await readFile(path.join(f.checkouts.get("host-monitor")!, "plugins/host-monitor/code.js"), "utf8"), "local change\n");
  const changed = JSON.parse(await readFile(path.join(f.home, "plugins/sources.json"), "utf8"));
  assert.deepEqual(changed["host-monitor"], sources["host-monitor"]);
  assert.deepEqual(changed["media-studio"], sources["media-studio"]);
  await assert.rejects(planMigration(f.home, async (id: string) => {
    const item = await f.detail(id);
    item.artifact.pluginPath = "plugins/foreign";
    return item;
  }), /不匹配/);
});

test("preview skips unavailable release objects without fetching or touching FETCH_HEAD", async t => {
  const f = await fixture(t);
  const checkout = f.checkouts.get("ccusage-stats")!;
  const fetchHead = path.join(checkout, ".git", "FETCH_HEAD");
  await writeFile(fetchHead, "preview sentinel\n");
  const plan = await planMigration(f.home, async id => ({ ...await f.detail(id), artifact: {
    ...(await f.detail(id)).artifact, commit: "a".repeat(40),
  } }));
  assert.equal(plan.entries.length, 0);
  assert.equal(plan.skipped.length, ids.length);
  assert.equal(await readFile(fetchHead, "utf8"), "preview sentinel\n");
});

test("concurrent stale-lock reclamation cannot delete the winning migration lock", async t => {
  const f = await fixture(t), plan = await planMigration(f.home, f.detail);
  const file = path.join(f.home, "plugins", ".kit-update-migration.lock");
  await writeFile(file, JSON.stringify({ pid: 2147483647, nonce: "stale" }));
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const started = new Promise<void>(r => { entered = r; });
  const first = applyMigration(plan, async () => { entered(); await gate; });
  await started;
  const content = await readFile(file, "utf8");
  await assert.rejects(applyMigration(plan, async () => {}));
  assert.equal(await readFile(file, "utf8"), content);
  release(); await first;
});
