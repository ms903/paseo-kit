import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activitySnapshot } from "../plugins/heartbeat-status/server/activity";
import { runningAgyWorkers } from "../plugins/heartbeat-status/server/agy-workers";

const main = "10000000-0000-4000-8000-000000000001";
const child = "20000000-0000-4000-8000-000000000002";
function agent(id: string, parent?: string, provider = "codex", status = "idle", workspaceId = "analysis") {
  return { id, provider, status, workspaceId, labels: parent ? { "paseo.parent-agent-id": parent } : {}, persistence: { sessionId: id } };
}
function summary(rows: ReturnType<typeof agent>[], owners: string[], workers: Parameters<typeof activitySnapshot>[2] = new Map()) {
  return activitySnapshot(new Map(rows.map(row => [row.id, row])) as Parameters<typeof activitySnapshot>[0], new Set(owners), workers, "host").workspaces;
}
test("waiting heartbeats count their owner exactly once, across nested workspaces and provider mirrors", () => {
  const parent = agent(main, undefined, "antigravity");
  const delegate = agent(child, main, "antigravity", "running", "worker");
  const grand = agent("grand", child);
  const native = { provider: "antigravity", id: main + ":agy:" + child, status: "running" };
  assert.deepEqual(summary([agent("r", undefined, "codex", "running")], []), []);
  assert.deepEqual(summary([parent], [main]), [{ workspaceId: "analysis", count: 1, heartbeat: true }]);
  const background = Object.assign(agent("child", main), { backgroundWork: { count: 1 } });
  assert.deepEqual(summary([parent, background], []), [{ workspaceId: "analysis", count: 1, heartbeat: false }]);
  const result = summary([parent, delegate, grand], [child, "grand"], new Map([[main, { native: [native], agy: [child] }]]));
  assert.deepEqual(result.sort((a, b) => a.workspaceId.localeCompare(b.workspaceId)), [
    { workspaceId: "analysis", count: 2, heartbeat: true }, { workspaceId: "worker", count: 2, heartbeat: true },
  ]);
  assert.deepEqual(summary([parent], [], new Map([[main, { native: [{ ...native, status: "completed" }], agy: [child] }]])), []);
  assert.deepEqual(summary([parent], [], new Map([[main, { native: [
    { id: "c1", provider: "claude", status: "running" }, { id: "o1", provider: "opencode", status: "running" }
  ], agy: [child] }]])), [{ workspaceId: "analysis", count: 3, heartbeat: false }]);
});

test("AGY workers need live state and an owned relationship, and completed workers clear", { skip: process.platform !== "linux" }, async t => {
  const root = await mkdtemp(join(tmpdir(), "kit-workers-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const logs = (id: string) => join(root, id, ".system_generated", "logs");
  await mkdir(logs(main), { recursive: true }); await mkdir(logs(child), { recursive: true });
  const launch = [{ step_index: 1, type: "PLANNER_RESPONSE", tool_calls: [{ name: "invoke_subagent" }] },
    { step_index: 2, type: "GENERIC", status: "DONE", content: 'Created the following subagent: {"conversationId":"' + child + '"}' }];
  await writeFile(join(logs(main), "transcript.jsonl"), launch.map(x => JSON.stringify(x)).join("\n"));
  assert.equal((await runningAgyWorkers(main, root)).size, 0);
  const log = (state: string) => writeFile(join(logs(child), "transcript.jsonl"), JSON.stringify({ step_index: 0, type: "PLANNER_RESPONSE", status: state }));
  await log("RUNNING");
  assert.deepEqual([...(await runningAgyWorkers(main, root))], [child]);
  await log("DONE");
  assert.equal((await runningAgyWorkers(main, root)).size, 0);
  await rm(join(logs(main), "transcript.jsonl"));
  const swarm = join(root, main, ".system_generated", "swarm");
  await mkdir(swarm);
  await writeFile(join(swarm, "members.json"), JSON.stringify({ members: { a: { conversation_id: child, state: "working" } } }));
  await log("RUNNING");
  assert.deepEqual([...(await runningAgyWorkers(main, root))], [child]);
  await writeFile(join(swarm, "members.json"), JSON.stringify({ members: { a: { conversation_id: child, state: "waiting" } } }));
  assert.equal((await runningAgyWorkers(main, root)).size, 0);
  await symlink(logs(child), join(root, main, ".system_generated", "subagents"));
  assert.equal((await runningAgyWorkers(main, root)).size, 0);
});

test("the sidebar follows open turns across workspaces and hosts, independent of identical local IDs", async () => {
  const { liveAgent, projectActivity } = await import("../plugins/heartbeat-status/shared/live-activity");
  const parent = liveAgent(agent("root"));
  const work = { ...agent("child", "root", "codex", "idle", "verification"),
    labels: { "paseo.parent-agent-id": "root", "paseo.parent-server-id": "primary" } };
  const node = liveAgent({ ...work, activeTurn: { turnId: "validation" } });
  const stale = liveAgent({ ...agent("old", "root", "codex", "running"), activeTurn: null });
  const local = { agents: new Map([[parent.id, parent], [stale.id, stale]]), signals: [] };
  const remote = { agents: new Map([[node.id, node], ["root", { ...parent, workspaceId: "unrelated" }]]),
    signals: [{ owner: node.id, member: "agent:child", heartbeat: true }] };
  const sources = new Map([["primary", local], ["other", remote]]);
  const rows = projectActivity(sources);
  assert.deepEqual(rows.get("primary")?.get("analysis"), { workspaceId: "analysis", count: 1, heartbeat: true });
  assert.equal(rows.get("other")?.has("unrelated"), false);
  assert.equal(rows.get("other")?.get("verification")?.count, 1);
  remote.signals.length = 0;
  remote.agents.set(node.id, liveAgent({ ...work, activeTurn: null }));
  assert.equal(projectActivity(sources).size, 0);
});
