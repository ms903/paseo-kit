import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { registerArtifacts } from "../plugins/antigravity-accounts/server/artifacts/register";
import { inheritArtifactPreference } from "../plugins/antigravity-accounts/server/artifacts/module";

test("artifact RPCs list only the current Antigravity session and verified child files on Linux", { skip: process.platform !== "linux" }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "paseo-artifacts-test-"));
  t.after(async () => rm(root, { force: true, recursive: true }));
  const brain = path.join(root, "brain");
  const ids = [0, 1, 2, 3, 4].map((n) => `cc68c2da-8dda-47b2-8c6b-07d543415ba${n}`);
  const [current, child, neighbor, otherWorkspace, worker] = ids;
  await Promise.all(ids.map((id) => mkdir(path.join(brain, id, "reports"), { recursive: true })));
  await Promise.all(ids.map((id) => writeFile(path.join(brain, id, "reports", "result.md"), `Report for ${id}`)));
  await writeFile(path.join(brain, current, "notes.txt"), "x".repeat(256 * 1024 - 1) + "汉字");
  const logs = path.join(brain, current, ".system_generated", "logs");
  await mkdir(logs, { recursive: true });
  await writeFile(path.join(logs, "transcript.jsonl"), [
    { type: "PLANNER_RESPONSE", tool_calls: [{ name: "swarm", args: { action: "add" } }, { name: "swarm", args: { action: "status" } }] },
    { type: "GENERIC", content: JSON.stringify({ added: [{ conversation_id: worker, name: "Fixture worker" }] }) },
    { type: "GENERIC", content: JSON.stringify({ members: [{ conversation_id: neighbor, name: "Unrelated" }] }) },
  ].map((row) => JSON.stringify(row)).join("\n"));
  await writeFile(path.join(brain, current, "plot.png"), Buffer.alloc(2 * 1024 * 1024 + 1));
  await writeFile(path.join(brain, current, "report.metadata.json"), "{}");
  await symlink(path.join(brain, neighbor, "reports", "result.md"), path.join(brain, current, "linked.md"));
  await symlink(path.join(brain, neighbor, "reports"), path.join(brain, current, "linked-reports"));
  await link(path.join(brain, otherWorkspace, "reports", "result.md"), path.join(brain, current, "hardlinked.md"));
  const agent = (id: string, conversationId: string, workspaceId: string, parent?: string) => ({
    id, provider: "antigravity", workspaceId, title: id,
    persistence: { provider: "antigravity", metadata: { pluginProviderPersistence: { version: 1, data: {
      sessionId: "not-a-conversation", conversationId,
    } } } },
    labels: parent ? { "paseo.parent-agent-id": parent } : {},
  });
  const agents = {
    main: agent("main", current, "workspace"),
    child: agent("child", child, "workspace", "main"),
    neighbor: agent("neighbor", neighbor, "workspace"),
    other: agent("other", otherWorkspace, "elsewhere", "main"),
  };
  const paseo = {
    agents: {
      ref: (id: keyof typeof agents) => ({ refresh: async () => ({ agent: agents[id] }) }),
      list: async () => ({ entries: Object.values(agents).map((agent) => ({ agent })), pageInfo: { hasMore: false } }),
    },
  } as unknown as PluginHandlerContext["paseo"];

  const handlers = new Map<string, (input: unknown, context: PluginHandlerContext) => Promise<unknown>>();
  const server = {
    handle: (contract: { name: string }, callback: (input: unknown, context: PluginHandlerContext) => Promise<unknown>) => handlers.set(contract.name, callback),
  } as unknown as PluginServerContext;
  let enabled = true;
  registerArtifacts(server, brain, async () => enabled);
  const scope = { agentId: "main", workspaceId: "workspace" };
  const list = (scope: { agentId: string; workspaceId: string }) => handlers.get("artifacts.list")!(scope, { paseo });
  const read = (ownerAgentId: string, conversationId: string, relative: string) => handlers.get("artifacts.read")!({
    ...scope, rootConversationId: current, artifact: { ownerAgentId, conversationId, path: relative },
  }, { paseo });
  const listing = await list(scope) as { status: string; items: { ownerAgentId: string; path: string }[] };
  assert.equal(listing.status, "ready");
  assert.deepEqual(listing.items.map(({ ownerAgentId, path }) => `${ownerAgentId}/${path}`).sort(), [
    "child/reports/result.md", "main/notes.txt", "main/plot.png", "main/reports/result.md", "main/reports/result.md",
  ]);
  assert.deepEqual(await list({ ...scope, workspaceId: "elsewhere" }), { status: "unavailable" });
  const preview = await read("child", child, "reports/result.md");
  assert.deepEqual(preview, { kind: "text", truncated: false, absolutePath: path.join(brain, child, "reports", "result.md"), text: `Report for ${child}` });
  assert.deepEqual(await read("main", worker, "reports/result.md"), {
    kind: "text", truncated: false, absolutePath: path.join(brain, worker, "reports", "result.md"), text: `Report for ${worker}`,
  });
  await assert.rejects(read("main", neighbor, "reports/result.md"), /outside/);
  assert.deepEqual(await read("main", current, "plot.png"), { kind: "tooLarge", absolutePath: path.join(brain, current, "plot.png") });
  const text = await read("main", current, "notes.txt") as { text: string; truncated: boolean };
  assert.equal(text.truncated, true);
  assert.equal(text.text, "x".repeat(256 * 1024 - 1));
  for (const relative of ["linked.md", "hardlinked.md", "linked-reports/result.md", "../result.md", "report.metadata.json"]) {
    await assert.rejects(read("main", current, relative), /Artifact is unavailable/);
  }
  await assert.rejects(read("neighbor", neighbor, "reports/result.md"), /outside/);
  await assert.rejects(read("other", otherWorkspace, "reports/result.md"), /outside/);
  assert.ok(agents.child.labels);
  agents.child.labels["paseo.parent-agent-id"] = "neighbor";
  await assert.rejects(read("child", child, "reports/result.md"), /outside/);
  enabled = false;
  assert.deepEqual(await list(scope), { status: "unavailable" });
  assert.deepEqual(await handlers.get("artifacts.search")!({ query: "" }, { paseo }), { items: [] });
  await assert.rejects(read("main", current, "notes.txt"), /disabled/);
});

test("Workbench preserves the old disabled setting and never overwrites later user choices", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "kit-workbench-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, "plugin-settings", "antigravity-accounts", "artifacts.json");
  await writeFile(path.join(root, "config.json"), JSON.stringify({ plugins: { "antigravity-artifacts": { enabled: false } } }));
  inheritArtifactPreference(root);
  assert.equal(JSON.parse(await readFile(file, "utf8")).values.enabled, false);
  await writeFile(file, JSON.stringify({ version: 1, values: { enabled: true } }));
  inheritArtifactPreference(root);
  assert.equal(JSON.parse(await readFile(file, "utf8")).values.enabled, true);
});

test("standalone artifacts plugin registers RPCs and rejects scopes outside the workspace", async t => {
  const { default: contribute } = await import("../plugins/antigravity-artifacts/index.server");
  const root = await mkdtemp(path.join(os.tmpdir(), "standalone-artifacts-"));
  const previous = process.env.GEMINI_DIR;
  process.env.GEMINI_DIR = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.GEMINI_DIR; else process.env.GEMINI_DIR = previous;
    await rm(root, { recursive: true, force: true });
  });
  const handlers = new Map<string, Function>();
  const stop = contribute({ handle: (contract: { name: string }, callback: Function) => handlers.set(contract.name, callback) } as unknown as PluginServerContext);
  assert.deepEqual([...handlers.keys()].sort(), ["artifacts.list", "artifacts.read", "artifacts.search"]);
  const paseo = { agents: { ref: () => ({ refresh: async () => null }), list: async () => ({ entries: [] }) } };
  assert.deepEqual(await handlers.get("artifacts.list")!({ agentId: "missing", workspaceId: "w" }, { paseo }),
    { status: process.platform === "linux" ? "unavailable" : "unsupported" });
  assert.deepEqual(await handlers.get("artifacts.search")!({ query: "x" }, { paseo }), { items: [] });
  await assert.rejects(handlers.get("artifacts.read")!({ agentId: "missing", workspaceId: "w", rootConversationId: "x", artifact: {} }, { paseo }));
  stop();
});
