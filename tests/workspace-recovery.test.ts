import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { importHistory } from "../plugins/heartbeat-status/server/recovery/migration";
import { listClosedAgents, restoreClosedAgent } from "../plugins/heartbeat-status/server/recovery/agents";

test("Workspace Sessions imports the disabled state and history limit once on the owning host", async t => {
  const home = await mkdtemp(join(tmpdir(), "kit-history-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const legacy = join(home, "plugin-settings", "tab-recovery");
  const current = join(home, "plugin-settings", "heartbeat-status", "history.json");
  const original = JSON.stringify({ version: 1, values: { limit: "25" } });
  await mkdir(legacy, { recursive: true });
  await writeFile(join(legacy, "history.json"), original);
  await writeFile(join(home, "config.json"), JSON.stringify({ plugins: { "tab-recovery": { enabled: false } } }));
  importHistory(home);
  assert.deepEqual(JSON.parse(await readFile(current, "utf8")).values, { limit: "25", enabled: false });
  await writeFile(current, JSON.stringify({ version: 1, values: { limit: "10", enabled: true } }));
  importHistory(home);
  assert.deepEqual(JSON.parse(await readFile(current, "utf8")).values, { limit: "10", enabled: true });
  assert.equal(await readFile(join(legacy, "history.json"), "utf8"), original);
});

test("the merged panel restores only an archived top-level agent of the selected workspace", async () => {
  const agent = { id: "research", workspaceId: "w", archivedAt: new Date().toISOString() as string | null };
  let reloads = 0;
  const api = { agents: {
    list: async () => ({ entries: [{ agent }, { agent: { ...agent, id: "child", labels: { "paseo.parent-agent-id": agent.id } } }],
      pageInfo: { hasMore: false } }),
    ref: () => ({ refresh: async () => ({ agent }), reload: async () => { reloads++; agent.archivedAt = null; return { agent }; } }),
  } } as any;
  assert.deepEqual((await listClosedAgents(api, "w")).map(item => item.id), ["research"]);
  await assert.rejects(restoreClosedAgent(api, "another", "research"), /no longer closed/);
  await Promise.all([restoreClosedAgent(api, "w", "research"), restoreClosedAgent(api, "w", "research")]);
  assert.equal(reloads, 1);
  assert.deepEqual(await listClosedAgents(api, "w"), []);
});
