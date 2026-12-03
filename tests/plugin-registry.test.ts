import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/build-plugin-registry.mjs", import.meta.url));

test("registry advances one published plugin while preserving the other plugin's exact pin", async (t) => {
  const fixture = await mkdtemp(join(tmpdir(), "paseo-registry-"));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const repo = join(fixture, "repo");
  await mkdir(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.name", "Paseo Kit test");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("config", "tag.gpgSign", "false");
  await writeFile(join(repo, "package.json"), JSON.stringify({ repository: { url: "git+https://github.com/ms903/paseo-kit.git" } }));

  async function plugin(id: string, version: string) {
    const directory = join(repo, "plugins", id);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "package.json"), JSON.stringify({ version }));
    await writeFile(join(directory, "paseo-plugin.json"), JSON.stringify({ id, name: id, description: `View ${id}` }));
  }
  function release(id: string, version: string) {
    const tagName = `${id}-v${version}`;
    git("tag", tagName);
    return { tagName, publishedAt: "2026-11-28T00:00:00Z", isDraft: false, isPrerelease: false };
  }
  function commit(message: string) {
    git("add", ".");
    git("commit", "--quiet", "-m", message);
    return git("rev-parse", "HEAD");
  }
  function build(name: string, releases: Array<ReturnType<typeof release>>) {
    const directory = join(fixture, name);
    execFileSync(process.execPath, [script, directory], {
      cwd: repo, input: releases.map((release) => JSON.stringify(release)).join("\n"), encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });
    return directory;
  }

  await plugin("usage", "0.1.9");
  await plugin("tabs", "0.5.0");
  const initial = commit("Initial versions");
  const oldUsage = release("usage", "0.1.9");
  const tabs = release("tabs", "0.5.0");
  await plugin("usage", "0.1.10");
  const next = commit("Usage release only");
  // Annotated release tags resolve to the commit just like lightweight tags.
  git("tag", "-a", "usage-v0.1.10", "-m", "Reviewed usage release");
  const usage = { ...oldUsage, tagName: "usage-v0.1.10", publishedAt: "2026-11-29T00:00:00Z" };
  await plugin("tabs", "0.6.0");
  commit("Unreleased tabs work");
  const draft = { ...release("tabs", "0.6.0"), isDraft: true };
  const prerelease = { ...release("tabs", "1.0.0"), isPrerelease: true };

  const before = build("before", [oldUsage, tabs]);
  const after = build("after", [usage, draft, tabs, oldUsage, prerelease]);
  const detail = (directory: string, id: string) => readFile(join(directory, "plugins", "ms903", `${id}.json`), "utf8");
  assert.equal(await detail(before, "tabs"), await detail(after, "tabs"));
  assert.equal(JSON.parse(await detail(before, "usage")).artifact.commit, initial);
  assert.equal(JSON.parse(await detail(after, "usage")).artifact.commit, next);
  const index = JSON.parse(await readFile(join(after, "index.json"), "utf8"));
  assert.deepEqual(index.plugins.map(({ id }: { id: string }) => id), ["ms903/tabs", "ms903/usage"]);

  await t.test("publishing uses exact release tags when the collection is stale", async () => {
    git("tag", "usage-v0.1.11"); // A bare Git tag without a release.
    const api = join(fixture, "github.cjs");
    await writeFile(api, `
      const records = JSON.parse(process.env.FIXTURE_RELEASES);
      const collection = "https://api.github.com/repos/ms903/kit/releases";
      globalThis.fetch = async (url) => {
        if (url === collection) return Response.json([records["usage-v0.1.9"], records["tabs-v0.5.0"]]);
        if (!url.startsWith(collection + "/tags/")) throw Error("Unexpected GitHub endpoint");
        const record = records[url.slice((collection + "/tags/").length)];
        return typeof record === "object" ? Response.json(record) : new Response(null, {status: record ?? 404});
      };
    `);
    const records = Object.fromEntries([oldUsage, usage, tabs, draft, prerelease].map((entry) => [
      entry.tagName, { tag_name: entry.tagName, published_at: entry.publishedAt, draft: entry.isDraft, prerelease: entry.isPrerelease },
    ]));
    const buildFromTags = (name: string, overrides: Record<string, number> = {}) => {
      const directory = join(fixture, name);
      execFileSync(process.execPath, ["--require", api, script, directory, "--github"], {
        cwd: repo, encoding: "utf8", stdio: "pipe",
        env: { ...process.env, GITHUB_REPOSITORY: "ms903/kit", GH_TOKEN: "fixture", FIXTURE_RELEASES: JSON.stringify({ ...records, ...overrides }) },
      });
      return directory;
    };
    const discovered = buildFromTags("tag-discovery");
    assert.equal(await detail(discovered, "usage"), await detail(after, "usage"));
    assert.equal(await detail(discovered, "tabs"), await detail(before, "tabs"));
    const withdrawn = buildFromTags("withdrawn", { [usage.tagName]: 404 });
    assert.equal(await detail(withdrawn, "usage"), await detail(before, "usage"));
    for (const status of [403, 503]) {
      assert.throws(() => buildFromTags("unavailable", { [usage.tagName]: status }), new RegExp("HTTP " + status));
    }
  });

  await plugin("heartbeat-status", "0.2.0");
  await plugin("tab-recovery", "0.1.1");
  await plugin("antigravity-accounts", "0.5.2");
  await plugin("antigravity-artifacts", "0.2.1");
  commit("Standalone panels");
  const sources = [release("heartbeat-status", "0.2.0"), release("tab-recovery", "0.1.1"),
    release("antigravity-accounts", "0.5.2"), release("antigravity-artifacts", "0.2.1"), tabs];
  const visible = async (dir: string) => JSON.parse(await readFile(join(dir, "index.json"), "utf8")).plugins.map((row: { id: string }) => row.id);
  const start = build("standalone", sources);
  await plugin("heartbeat-status", "0.3.0");
  commit("Merge session recovery");
  sources.push(release("heartbeat-status", "0.3.0"));
  const sessions = build("sessions", sources);
  assert.ok((await visible(start)).includes("ms903/tab-recovery"));
  assert.ok(!(await visible(sessions)).includes("ms903/tab-recovery"));
  assert.ok((await visible(sessions)).includes("ms903/antigravity-artifacts"));
  await plugin("antigravity-accounts", "0.6.0");
  commit("Merge Workbench");
  const workbench = build("workbench", [...sources, release("antigravity-accounts", "0.6.0")]);
  assert.deepEqual(await visible(workbench), ["ms903/antigravity-accounts", "ms903/heartbeat-status", "ms903/tabs"]);
  for (const id of ["tabs", "antigravity-artifacts", "tab-recovery"]) {
    assert.equal(await detail(start, id), await detail(workbench, id));
  }
  assert.deepEqual(JSON.parse(await detail(workbench, "heartbeat-status")).categories, ["sessions"]);

  assert.throws(() => build("mismatch", [{ ...prerelease, isPrerelease: false }]), /does not match its plugin ID and version/);
});
