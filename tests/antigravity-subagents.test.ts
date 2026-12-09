import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { Profiles } from "../plugins/antigravity-accounts/server/profiles";
import { registerSubagents } from "../plugins/antigravity-accounts/server/subagents";
import type { listSubagents, readSubagent } from "../plugins/antigravity-accounts/shared/subagents";
import { compactTool } from "../plugins/antigravity-accounts/shared/tools";

type ListOut = RpcOutput<typeof listSubagents>;
type ReadIn = RpcInput<typeof readSubagent>;
type ReadOut = RpcOutput<typeof readSubagent>;

function uuidFor(index: number): string {
  return `aa112233-4455-4666-8777-${String(index).padStart(12, "0")}`;
}

async function writeJsonLines(filePath: string, rows: unknown[]) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, rows.map((row) => JSON.stringify(row)).join("\n") + "\n", "utf8");
}

async function writeSubagentMeta(
  brainDir: string,
  parentId: string,
  childId: string,
  meta: { role: string; typeName?: string; model?: string; state?: string; spawnStepIndex?: number },
) {
  const target = path.join(brainDir, parentId, ".system_generated", "subagents", `${childId}.json`);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(
    target,
    JSON.stringify({
      conversationId: childId,
      state: meta.state ?? "SUBAGENT_STATE_ALIVE",
      spawnStepIndex: meta.spawnStepIndex ?? 1,
      subagentDescriptor: {
        typeName: meta.typeName ?? "self",
        role: meta.role,
        model: meta.model ?? "gemini-4-neon",
      },
    }),
    "utf8",
  );
}

function createHarness(brainPath: string, dataDir: string, geminiDir: string, agentsMap: Record<string, unknown>) {
  const profiles = new Profiles(dataDir, geminiDir);
  const handlers = new Map<string, (input: unknown, context: PluginHandlerContext) => Promise<unknown>>();
  const server = {
    handle: (contract: { name: string }, callback: (input: unknown, context: PluginHandlerContext) => Promise<unknown>) => {
      handlers.set(contract.name, callback);
    },
  } as unknown as PluginServerContext;

  registerSubagents(server, brainPath, profiles);

  const paseo = {
    agents: {
      ref: (id: string) => ({
        refresh: async () => (agentsMap[id] ? { agent: agentsMap[id] } : null),
      }),
    },
  } as unknown as PluginHandlerContext["paseo"];

  return {
    list: (agentId: string) => handlers.get("subagents.list")!({ agentId }, { paseo }) as Promise<ListOut>,
    read: (input: ReadIn) => handlers.get("subagents.read")!(input, { paseo }) as Promise<ReadOut>,
  };
}

function mockAgent(id: string, conversationId: string | null, provider = "antigravity") {
  return {
    id,
    provider,
    workspaceId: "ws-1",
    internal: false,
    title: id,
    persistence: conversationId
      ? {
          provider,
          sessionId: conversationId,
          metadata: {
            pluginProviderPersistence: {
              version: 1,
              data: { conversationId },
            },
          },
        }
      : undefined,
    labels: {},
  };
}

test(
  "distinguishes running, completed, killed/stopped, failed, and stale subagents from parallel invoke_subagent calls even when subagents/*.json stays SUBAGENT_STATE_ALIVE",
  { skip: process.platform !== "linux" },
  async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "paseo-agy-subagents-"));
    t.after(() => rm(root, { recursive: true, force: true }));

    // Simulate isolated profile where top-level `brain` is a symlink to shared physical brain
    const sharedBrain = path.join(root, "shared-brain");
    await mkdir(sharedBrain, { recursive: true });
    const profileGemini = path.join(root, "profile-gemini");
    await mkdir(path.join(profileGemini, "antigravity-cli"), { recursive: true });
    const symlinkedBrain = path.join(profileGemini, "antigravity-cli", "brain");
    await symlink(sharedBrain, symlinkedBrain);

    const rootConv = uuidFor(1);
    const childRunning = uuidFor(2);
    const childCompleted = uuidFor(3);
    const childKilled = uuidFor(4);
    const childFailed = uuidFor(5);
    const childStale = uuidFor(6);

    // Parent transcript: single PLANNER_RESPONSE with [update_steps, invoke_subagent x 5] and double-quoted JSON args,
    // followed by 6 paired GENERIC lines, plus a later manage_subagents(kill) on childKilled.
    await writeJsonLines(path.join(sharedBrain, rootConv, ".system_generated", "logs", "transcript.jsonl"), [
      {
        type: "PLANNER_RESPONSE",
        step_index: 10,
        status: "DONE",
        created_at: "2026-12-10T00:10:00Z",
        model: "gemini-4-carbon-high",
        thinking: "Dispatching parallel subagents.",
        tool_calls: [
          {
            name: "update_steps",
            args: {
              steps: JSON.stringify([{ title: "Fan out subagents", status: "in_progress" }]),
            },
          },
          {
            name: "invoke_subagent",
            args: {
              Role: '"Mode A Click-Build Author"',
              TypeName: '"self"',
              Model: '"inherit"',
              Prompt: '"Implement Mode A click-to-build flow and run tests."',
            },
          },
          {
            name: "invoke_subagent",
            args: {
              Role: '"Mode B Formula Verifier"',
              TypeName: '"research"',
              Model: '"gemini-4-neon"',
              Prompt: '"Audit KaTeX formula edge cases and summarize findings."',
            },
          },
          {
            name: "invoke_subagent",
            args: {
              Role: '"Mode C Scratch Runner"',
              TypeName: '"self"',
              Prompt: '"Temporary spike to cancel once Mode B finishes."',
            },
          },
          {
            name: "invoke_subagent",
            args: {
              Role: '"Mode D Broken Worker"',
              TypeName: '"self"',
              Prompt: '"Run broken migration."',
            },
          },
          {
            name: "invoke_subagent",
            args: {
              Role: '"Mode E Crashed Zombie"',
              TypeName: '"self"',
              Prompt: '"Old crashed run from 30 minutes ago."',
            },
          },
        ],
      },
      { type: "GENERIC", content: "Created At: 2026-12-10T00:10:00Z\nCompleted At: 2026-12-10T00:10:00Z\nOK" },
      {
        type: "GENERIC",
        content: `Created At: 2026-12-10T00:10:01Z\nCompleted At: 2026-12-10T00:10:01Z\nCreated the following subagent:\n{\n  "conversationId": "${childRunning}"\n}`,
      },
      {
        type: "GENERIC",
        content: `Created the following subagent:\n{\n  "conversationId": "${childCompleted}"\n}`,
      },
      {
        type: "GENERIC",
        content: `Created the following subagent:\n{\n  "conversationId": "${childKilled}"\n}`,
      },
      {
        type: "GENERIC",
        content: `Created the following subagent:\n{\n  "conversationId": "${childFailed}"\n}`,
      },
      {
        type: "GENERIC",
        content: `Created the following subagent:\n{\n  "conversationId": "${childStale}"\n}`,
      },
      {
        type: "PLANNER_RESPONSE",
        step_index: 18,
        status: "DONE",
        created_at: "2026-12-10T00:12:00Z",
        tool_calls: [
          {
            name: "manage_subagents",
            args: {
              Action: '"kill"',
              ConversationIds: JSON.stringify([childKilled]),
            },
          },
        ],
      },
      {
        type: "GENERIC",
        content: `Terminated subagent ${childKilled}`,
      },
    ]);

    // All subagents/*.json keep SUBAGENT_STATE_ALIVE on disk (real-device AGY quirk C!)
    for (const [id, role] of [
      [childRunning, "Mode A Click-Build Author"],
      [childCompleted, "Mode B Formula Verifier"],
      [childKilled, "Mode C Scratch Runner"],
      [childFailed, "Mode D Broken Worker"],
      [childStale, "Mode E Crashed Zombie"],
    ] as const) {
      await writeSubagentMeta(sharedBrain, rootConv, id, {
        role,
        state: "SUBAGENT_STATE_ALIVE",
      });
    }

    // 1. childRunning: tool call declared, GENERIC not yet closed into a final PLANNER_RESPONSE
    await writeJsonLines(path.join(sharedBrain, childRunning, ".system_generated", "logs", "transcript.jsonl"), [
      {
        type: "USER_REQUEST",
        step_index: 0,
        created_at: "2026-12-10T00:10:02Z",
        content: "<USER_REQUEST>\nImplement Mode A click-to-build flow and run tests.\n</USER_REQUEST>",
      },
      {
        type: "PLANNER_RESPONSE",
        step_index: 1,
        status: "DONE",
        created_at: "2026-12-10T00:10:05Z",
        model: "gemini-4-carbon-high",
        output_tokens: 180,
        thinking: "Checking existing click-build module first.",
        tool_calls: [
          {
            name: "run_command",
            args: {
              CommandLine: '"npm test"',
              toolSummary: '"Run click-build unit tests"',
            },
          },
        ],
      },
    ]);

    // 2. childCompleted: finished tool call + closing PLANNER_RESPONSE (status DONE, no tool_calls)
    await writeJsonLines(path.join(sharedBrain, childCompleted, ".system_generated", "logs", "transcript.jsonl"), [
      {
        type: "SYSTEM_MESSAGE",
        step_index: 0,
        created_at: "2026-12-10T00:10:02Z",
        content: "<USER_REQUEST>\nAudit KaTeX formula edge cases and summarize findings.\n<paseo-message kind=\"agent-message\"/>\n</USER_REQUEST>",
      },
      {
        type: "PLANNER_RESPONSE",
        step_index: 1,
        status: "DONE",
        created_at: "2026-12-10T00:10:04Z",
        model: "gemini-4-neon-xhigh",
        output_tokens: 140,
        thinking: "Reading the formula parser source.",
        tool_calls: [
          {
            name: "read_file",
            args: {
              Path: '"/workspace/src/math.ts"',
              StartLine: 1,
              EndLine: 80,
            },
          },
        ],
      },
      {
        type: "GENERIC",
        step_index: 2,
        created_at: "2026-12-10T00:10:05Z",
        content: "Created At: 2026-12-10T00:10:04Z\nCompleted At: 2026-12-10T00:10:05Z\nShowing lines 1-80\nexport function parseMath() {}",
      },
      {
        type: "SYSTEM_MESSAGE",
        step_index: 3,
        created_at: "2026-12-10T00:10:08Z",
        content: "<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-10T00:10:08Z sender=parent priority=HIGH content=Also verify aligned environments.\n</SYSTEM_MESSAGE>",
      },
      {
        type: "PLANNER_RESPONSE",
        step_index: 4,
        status: "DONE",
        created_at: "2026-12-10T00:10:12Z",
        model: "gemini-4-neon-xhigh",
        output_tokens: 310,
        thinking: "Verified aligned environments as well.",
        tool_calls: [],
        content: "### Audit Complete\nAll 14 KaTeX delimiter and `aligned` cases pass.",
      },
    ]);

    // 3. childKilled: had an active step when killed by parent manage_subagents
    await writeJsonLines(path.join(sharedBrain, childKilled, ".system_generated", "logs", "transcript.jsonl"), [
      {
        type: "USER_REQUEST",
        content: "<USER_REQUEST>Temporary spike to cancel once Mode B finishes.</USER_REQUEST>",
      },
      {
        type: "PLANNER_RESPONSE",
        step_index: 1,
        status: "IN_PROGRESS",
        model: "gemini-4-neon",
        thinking: "Exploring options...",
      },
    ]);

    // 4. childFailed: ends with FAILED status
    await writeJsonLines(path.join(sharedBrain, childFailed, ".system_generated", "logs", "transcript.jsonl"), [
      {
        type: "USER_REQUEST",
        content: "<USER_REQUEST>Run broken migration.</USER_REQUEST>",
      },
      {
        type: "PLANNER_RESPONSE",
        step_index: 1,
        status: "FAILED",
        model: "gemini-4-neon",
        content: "Migration aborted due to missing schema.",
      },
    ]);

    // 5. childStale: unfinished step whose mtime is 30 minutes old (> 15 min zombie threshold)
    const staleLog = path.join(sharedBrain, childStale, ".system_generated", "logs", "transcript.jsonl");
    await writeJsonLines(staleLog, [
      {
        type: "USER_REQUEST",
        content: "<USER_REQUEST>Old crashed run from 30 minutes ago.</USER_REQUEST>",
      },
      {
        type: "PLANNER_RESPONSE",
        step_index: 1,
        status: "RUNNING",
        model: "gemini-4-neon",
        thinking: "Still thinking before crash...",
      },
    ]);
    const thirtyMinutesAgo = new Date(Date.now() - 30 * 60 * 1000);
    await utimes(staleLog, thirtyMinutesAgo, thirtyMinutesAgo);

    const harness = createHarness(symlinkedBrain, path.join(root, "data"), profileGemini, {
      main: mockAgent("main", rootConv),
      waitingAgent: mockAgent("waitingAgent", null),
      codexAgent: mockAgent("codexAgent", uuidFor(99), "codex"),
    });

    // Waiting session without conversationId yet
    assert.deepEqual(await harness.list("waitingAgent"), {
      status: "waiting",
      rootConversationId: null,
      items: [],
    });

    // Non-AGY session rejected
    await assert.rejects(harness.list("codexAgent"), /unavailable/i);

    const listing = await harness.list("main");
    assert.equal(listing.status, "ready");
    assert.equal(listing.rootConversationId, rootConv);
    assert.equal(listing.items.length, 5);

    const [itemA, itemB, itemC, itemD, itemE] = listing.items;

    assert.equal(itemA.conversationId, childRunning);
    assert.equal(itemA.role, "Mode A Click-Build Author");
    assert.equal(itemA.typeName, "self");
    assert.equal(itemA.model, "gemini-4-carbon-high");
    assert.equal(itemA.status, "running");
    assert.equal(itemA.stepCount, 1);
    assert.equal(itemA.toolCallCount, 1);
    assert.match(itemA.latestActivity ?? "", /run_command: Run click-build unit tests/);

    assert.equal(itemB.conversationId, childCompleted);
    assert.equal(itemB.role, "Mode B Formula Verifier");
    assert.equal(itemB.typeName, "research");
    assert.equal(itemB.model, "gemini-4-neon-xhigh");
    assert.equal(itemB.status, "completed");
    assert.equal(itemB.stepCount, 2);
    assert.equal(itemB.toolCallCount, 1);
    assert.equal(itemB.outputTokens, 450);
    assert.match(itemB.latestActivity ?? "", /Audit Complete/);

    assert.equal(itemC.conversationId, childKilled);
    assert.equal(itemC.status, "stopped");

    assert.equal(itemD.conversationId, childFailed);
    assert.equal(itemD.status, "failed");

    assert.equal(itemE.conversationId, childStale);
    assert.equal(itemE.status, "stopped");

    // Verify readSubagent structured detail on childCompleted
    const detailB = await harness.read({ agentId: "main", childConversationId: childCompleted });
    assert.equal(detailB.prompt, "Audit KaTeX formula edge cases and summarize findings.");
    assert.equal(detailB.finalReply, "### Audit Complete\nAll 14 KaTeX delimiter and `aligned` cases pass.");
    assert.equal(detailB.truncated, false);
    assert.deepEqual(
      detailB.entries.map((entry) => entry.kind),
      ["message", "thinking", "tool_call", "message", "thinking", "reply"],
    );
    const toolEntry = detailB.entries[2];
    assert.equal(toolEntry?.kind, "tool_call");
    if (toolEntry?.kind === "tool_call") {
      assert.equal(toolEntry.name, "read_file");
      assert.equal(toolEntry.summary, "/workspace/src/math.ts (L1-80)");
      assert.equal(toolEntry.status, "completed");
      assert.equal(toolEntry.output, "Showing lines 1-80\nexport function parseMath() {}");
    }
    const followUp = detailB.entries[3];
    assert.equal(followUp?.kind, "message");
    if (followUp?.kind === "message") {
      assert.equal(followUp.text, "Also verify aligned environments.");
    }
  },
);

test(
  "discovers swarm workers and nested depth-2 subagents, enforces cross-session ownership, and blocks O_NOFOLLOW symlinks and hardlinks",
  { skip: process.platform !== "linux" },
  async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "paseo-agy-security-"));
    t.after(() => rm(root, { recursive: true, force: true }));

    const gemini = path.join(root, "gemini");
    const brain = path.join(gemini, "antigravity-cli", "brain");
    await mkdir(brain, { recursive: true });

    const rootConv = uuidFor(10);
    const swarmWorker1 = uuidFor(11);
    const swarmWorker2 = uuidFor(12);
    const nestedGrandchild = uuidFor(13);
    const symlinkDirChild = uuidFor(14);
    const symlinkFileChild = uuidFor(15);
    const hardlinkFileChild = uuidFor(16);
    const unauthorizedNeighbor = uuidFor(90);

    // Unauthorized neighbor conversation belonging to another session
    const neighborLog = path.join(brain, unauthorizedNeighbor, ".system_generated", "logs", "transcript.jsonl");
    await writeJsonLines(neighborLog, [
      { type: "USER_REQUEST", content: "<USER_REQUEST>TOP SECRET OTHER SESSION</USER_REQUEST>" },
      { type: "PLANNER_RESPONSE", step_index: 1, status: "DONE", content: "CONFIDENTIAL NEIGHBOR OUTPUT" },
    ]);

    // Root conversation spawns 2 swarm workers + 3 children whose directories/files will be tampered with symlinks/hardlinks
    await writeJsonLines(path.join(brain, rootConv, ".system_generated", "logs", "transcript.jsonl"), [
      {
        type: "PLANNER_RESPONSE",
        step_index: 1,
        status: "DONE",
        tool_calls: [
          {
            name: "swarm",
            args: {
              action: '"add"',
              name: '"reviewer"',
              brief: '"Review module slices"',
              tasks: JSON.stringify(["Slice alpha", "Slice beta"]),
            },
          },
          {
            name: "swarm",
            args: {
              action: '"kill"',
              name: '"reviewer-2"',
            },
          },
          { name: "invoke_subagent", args: { Role: '"SymlinkDirChild"', TypeName: '"self"', Prompt: '"P1"' } },
          { name: "invoke_subagent", args: { Role: '"SymlinkFileChild"', TypeName: '"self"', Prompt: '"P2"' } },
          { name: "invoke_subagent", args: { Role: '"HardlinkFileChild"', TypeName: '"self"', Prompt: '"P3"' } },
        ],
      },
      {
        type: "GENERIC",
        content: JSON.stringify({
          added: [
            { conversationId: swarmWorker1, name: "reviewer-1", model: "gemini-4-neon" },
            { conversation_id: swarmWorker2, name: "reviewer-2", model: "gemini-4-neon" },
          ],
        }),
      },
      { type: "GENERIC", content: "Killed reviewer-2" },
      { type: "GENERIC", content: `Created the following subagent:\n{\n  "conversationId": "${symlinkDirChild}"\n}` },
      { type: "GENERIC", content: `Created the following subagent:\n{\n  "conversationId": "${symlinkFileChild}"\n}` },
      { type: "GENERIC", content: `Created the following subagent:\n{\n  "conversationId": "${hardlinkFileChild}"\n}` },
    ]);

    // swarmWorker1 spawns a nested depth-2 subagent and finishes
    await writeJsonLines(path.join(brain, swarmWorker1, ".system_generated", "logs", "transcript.jsonl"), [
      { type: "USER_REQUEST", content: "<USER_REQUEST>Review Slice alpha</USER_REQUEST>" },
      {
        type: "PLANNER_RESPONSE",
        step_index: 1,
        status: "DONE",
        model: "gemini-4-neon",
        tool_calls: [
          {
            name: "invoke_subagent",
            args: {
              Role: '"Nested Deep Helper"',
              TypeName: '"research"',
              Prompt: '"Inspect alpha AST"',
            },
          },
        ],
      },
      {
        type: "GENERIC",
        content: `Created the following subagent:\n{\n  "conversationId": "${nestedGrandchild}"\n}`,
      },
      {
        type: "PLANNER_RESPONSE",
        step_index: 2,
        status: "DONE",
        model: "gemini-4-neon",
        tool_calls: [],
        content: "Slice alpha looks clean.",
      },
    ]);

    await writeJsonLines(path.join(brain, nestedGrandchild, ".system_generated", "logs", "transcript.jsonl"), [
      { type: "USER_REQUEST", content: "<USER_REQUEST>Inspect alpha AST</USER_REQUEST>" },
      {
        type: "PLANNER_RESPONSE",
        step_index: 1,
        status: "DONE",
        model: "gemini-4-hydrogen",
        tool_calls: [],
        content: "AST verified with zero issues.",
      },
    ]);

    // Plant subdirectory symlink, file symlink, and file hardlink pointing to unauthorizedNeighbor
    await mkdir(path.join(brain, symlinkDirChild), { recursive: true });
    await symlink(
      path.join(brain, unauthorizedNeighbor, ".system_generated"),
      path.join(brain, symlinkDirChild, ".system_generated"),
    );

    await mkdir(path.join(brain, symlinkFileChild, ".system_generated", "logs"), { recursive: true });
    await symlink(
      neighborLog,
      path.join(brain, symlinkFileChild, ".system_generated", "logs", "transcript.jsonl"),
    );

    await mkdir(path.join(brain, hardlinkFileChild, ".system_generated", "logs"), { recursive: true });
    await link(
      neighborLog,
      path.join(brain, hardlinkFileChild, ".system_generated", "logs", "transcript.jsonl"),
    );

    const harness = createHarness(brain, path.join(root, "data"), gemini, {
      main: mockAgent("main", rootConv),
      other: mockAgent("other", unauthorizedNeighbor),
    });

    const listing = await harness.list("main");
    assert.equal(listing.status, "ready");

    const byId = new Map(listing.items.map((item) => [item.conversationId, item]));
    assert.equal(byId.get(swarmWorker1)?.kind, "swarm");
    assert.equal(byId.get(swarmWorker1)?.status, "completed");
    assert.equal(byId.get(swarmWorker1)?.depth, 1);

    assert.equal(byId.get(swarmWorker2)?.kind, "swarm");
    assert.equal(byId.get(swarmWorker2)?.status, "stopped");

    assert.equal(byId.get(nestedGrandchild)?.depth, 2);
    assert.equal(byId.get(nestedGrandchild)?.parentConversationId, swarmWorker1);
    assert.equal(byId.get(nestedGrandchild)?.role, "Nested Deep Helper");
    assert.equal(byId.get(nestedGrandchild)?.status, "completed");

    // Ensure none of the tampered children leaked confidential content in listSubagents
    for (const tamperedId of [symlinkDirChild, symlinkFileChild, hardlinkFileChild]) {
      const item = byId.get(tamperedId);
      assert.ok(item);
      assert.equal(item.status, "stopped");
      assert.ok(!item.latestActivity?.includes("CONFIDENTIAL"));
      assert.ok(!item.promptPreview?.includes("TOP SECRET"));
    }

    // Cross-session unauthorized UUID & rootConversationId itself MUST be rejected
    await assert.rejects(
      harness.read({ agentId: "main", childConversationId: unauthorizedNeighbor }),
      /outside the current conversation/i,
    );
    await assert.rejects(
      harness.read({ agentId: "main", childConversationId: rootConv }),
      /outside the current conversation/i,
    );

    // Subdirectory symlink, transcript file symlink, and hardlinked transcript MUST be blocked by O_NOFOLLOW / nlink===1
    await assert.rejects(
      harness.read({ agentId: "main", childConversationId: symlinkDirChild }),
      /Symbolic links are not allowed/i,
    );
    await assert.rejects(
      harness.read({ agentId: "main", childConversationId: symlinkFileChild }),
      /Symbolic links are not allowed/i,
    );
    await assert.rejects(
      harness.read({ agentId: "main", childConversationId: hardlinkFileChild }),
      /single-linked regular file/i,
    );

    // Valid nested grandchild reads cleanly
    const grandchildDetail = await harness.read({ agentId: "main", childConversationId: nestedGrandchild });
    assert.equal(grandchildDetail.finalReply, "AST verified with zero issues.");
  },
);

test("compactTool parses invoke_subagent, swarm, manage_subagents, and update_steps with double-quoted AGY args", () => {
  const id1 = uuidFor(21);
  const id2 = uuidFor(22);

  const invoked = compactTool({
    name: "invoke_subagent",
    callId: "call-1",
    status: "completed",
    detail: {
      type: "unknown",
      input: {
        Role: '"Mode A Click-Build Author"',
        TypeName: '"self"',
        Model: '"gemini-4-neon"',
        Prompt: '"Build the interactive preview card"',
      },
      output: `Created At: 2026-12-10T00:00:00Z\nCompleted At: 2026-12-10T00:00:01Z\nCreated the following subagent:\n{\n  "conversationId": "${id1}"\n}`,
    },
  });
  assert.ok(invoked?.subagent);
  assert.equal(invoked.subagent.kind, "invoke");
  assert.equal(invoked.subagent.role, "Mode A Click-Build Author");
  assert.equal(invoked.subagent.typeName, "self");
  assert.equal(invoked.subagent.model, "gemini-4-neon");
  assert.equal(invoked.subagent.prompt, "Build the interactive preview card");
  assert.deepEqual(invoked.subagent.childConversationIds, [id1]);

  const swarmed = compactTool({
    name: "swarm",
    callId: "call-2",
    status: "completed",
    detail: {
      type: "unknown",
      input: {
        action: '"add"',
        name: '"auditor"',
        brief: '"Audit shards"',
        tasks: JSON.stringify(["Shard 1", "Shard 2"]),
      },
      output: JSON.stringify({
        added: [
          { conversationId: id1, name: "auditor-1" },
          { conversation_id: id2, name: "auditor-2" },
        ],
      }),
    },
  });
  assert.ok(swarmed?.subagent);
  assert.equal(swarmed.subagent.kind, "swarm");
  assert.equal(swarmed.subagent.action, "add");
  assert.equal(swarmed.subagent.role, "auditor");
  assert.deepEqual(swarmed.subagent.tasks, ["Shard 1", "Shard 2"]);
  assert.deepEqual(swarmed.subagent.childConversationIds, [id1, id2]);

  const managed = compactTool({
    name: "manage_subagents",
    callId: "call-3",
    status: "completed",
    detail: {
      type: "unknown",
      input: {
        Action: '"kill"',
        ConversationIds: JSON.stringify([id1]),
      },
      output: "Stopped 1 subagent",
    },
  });
  assert.ok(managed?.subagent);
  assert.equal(managed.subagent.kind, "manage");
  assert.equal(managed.subagent.action, "kill");
  assert.deepEqual(managed.subagent.childConversationIds, [id1]);

  const stepsCard = compactTool({
    name: "update_steps",
    callId: "call-4",
    status: "completed",
    detail: {
      type: "unknown",
      input: {
        steps: JSON.stringify([
          { title: "Parse transcript", status: "done" },
          { title: "Render modal", status: "in_progress" },
        ]),
      },
      output: "OK",
    },
  });
  assert.deepEqual(stepsCard?.steps, [
    { title: "Parse transcript", status: "done" },
    { title: "Render modal", status: "in_progress" },
  ]);
});

test(
  "handles N-of-N completed GENERICs awaiting closing PLANNER_RESPONSE, >512 KiB tail truncation preserving head prompt, depth<=4 cap, and index.server registration",
  { skip: process.platform !== "linux" },
  async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "paseo-agy-limits-"));
    t.after(() => rm(root, { recursive: true, force: true }));

    const gemini = path.join(root, "gemini");
    const brain = path.join(gemini, "antigravity-cli", "brain");
    await mkdir(brain, { recursive: true });

    const rootConv = uuidFor(30);
    const awaitingCloseChild = uuidFor(31);
    const hugeTranscriptChild = uuidFor(32);
    const d2 = uuidFor(33);
    const d3 = uuidFor(34);
    const d4 = uuidFor(35);
    const d5BeyondCap = uuidFor(36);

    await writeJsonLines(path.join(brain, rootConv, ".system_generated", "logs", "transcript.jsonl"), [
      {
        type: "PLANNER_RESPONSE",
        step_index: 1,
        status: "DONE",
        tool_calls: [
          { name: "invoke_subagent", args: { Role: '"AwaitingClosingPlanner"', TypeName: '"self"', Prompt: '"Run two tools"' } },
          { name: "invoke_subagent", args: { Role: '"HugeTranscriptWorker"', TypeName: '"self"', Prompt: '"Fallback prompt"' } },
        ],
      },
      { type: "GENERIC", content: `Created the following subagent:\n{\n  "conversationId": "${awaitingCloseChild}"\n}` },
      { type: "GENERIC", content: `Created the following subagent:\n{\n  "conversationId": "${hugeTranscriptChild}"\n}` },
    ]);

    // awaitingCloseChild: 2 tool_calls AND both 2 GENERICs already returned (1 failed exit code, 1 ok), still awaiting closing PLANNER_RESPONSE -> "running", and spawns d2
    await writeJsonLines(path.join(brain, awaitingCloseChild, ".system_generated", "logs", "transcript.jsonl"), [
      { type: "USER_REQUEST", content: "<USER_REQUEST>Run two tools</USER_REQUEST>" },
      {
        type: "PLANNER_RESPONSE",
        step_index: 1,
        status: "DONE",
        model: "gemini-4-neon",
        tool_calls: [
          { name: "run_command", args: { CommandLine: '"false"', toolSummary: '"Failing check"' } },
          { name: "invoke_subagent", args: { Role: '"Depth2"', TypeName: '"self"', Prompt: '"Go deeper"' } },
        ],
      },
      { type: "GENERIC", content: "Command exited with code 1.\nCheck failed" },
      { type: "GENERIC", content: `Created the following subagent:\n{\n  "conversationId": "${d2}"\n}` },
    ]);

    // Chain d2 -> d3 -> d4 -> d5BeyondCap (d5 is depth 5, must be capped at depth <= 4)
    for (const [parent, child, label] of [
      [d2, d3, "Depth3"],
      [d3, d4, "Depth4"],
      [d4, d5BeyondCap, "Depth5TooDeep"],
    ] as const) {
      await writeJsonLines(path.join(brain, parent, ".system_generated", "logs", "transcript.jsonl"), [
        { type: "USER_REQUEST", content: `<USER_REQUEST>${label}</USER_REQUEST>` },
        {
          type: "PLANNER_RESPONSE",
          step_index: 1,
          status: "DONE",
          tool_calls: [{ name: "invoke_subagent", args: { Role: `"${label}"`, TypeName: '"self"', Prompt: '"Next"' } }],
        },
        { type: "GENERIC", content: `Created the following subagent:\n{\n  "conversationId": "${child}"\n}` },
        { type: "PLANNER_RESPONSE", step_index: 2, status: "DONE", tool_calls: [], content: `${label} done.` },
      ]);
    }
    await writeJsonLines(path.join(brain, d5BeyondCap, ".system_generated", "logs", "transcript.jsonl"), [
      { type: "PLANNER_RESPONSE", step_index: 1, status: "DONE", tool_calls: [], content: "Should not be visited" },
    ]);

    // hugeTranscriptChild: > 512 KiB and > 120 entries, with head prompt on line 1
    const hugeRows: unknown[] = [
      { type: "USER_REQUEST", step_index: 0, content: "<USER_REQUEST>Preserved head prompt across 600 KiB log</USER_REQUEST>" },
    ];
    const padding = "x".repeat(4200);
    for (let i = 1; i <= 145; i++) {
      hugeRows.push({
        type: "PLANNER_RESPONSE",
        step_index: i * 2 - 1,
        status: "DONE",
        model: "gemini-4-neon",
        thinking: `Step ${i} ${padding}`,
        tool_calls: [{ name: "read_file", args: { Path: `"/tmp/file-${i}.ts"` } }],
      });
      hugeRows.push({
        type: "GENERIC",
        step_index: i * 2,
        content: `Contents of file ${i}`,
      });
    }
    hugeRows.push({
      type: "PLANNER_RESPONSE",
      step_index: 300,
      status: "DONE",
      model: "gemini-4-neon",
      tool_calls: [],
      content: "Final answer after 600 KiB transcript.",
    });
    await writeJsonLines(path.join(brain, hugeTranscriptChild, ".system_generated", "logs", "transcript.jsonl"), hugeRows);

    const harness = createHarness(brain, path.join(root, "data"), gemini, {
      main: mockAgent("main", rootConv),
    });

    const listing = await harness.list("main");
    const byId = new Map(listing.items.map((item) => [item.conversationId, item]));

    // Both GENERICs completed, still awaiting closing PLANNER_RESPONSE -> "running"
    assert.equal(byId.get(awaitingCloseChild)?.status, "running");
    const awaitingDetail = await harness.read({ agentId: "main", childConversationId: awaitingCloseChild });
    const failedTool = awaitingDetail.entries.find((e) => e.kind === "tool_call" && e.name === "run_command");
    assert.equal(failedTool?.kind, "tool_call");
    if (failedTool?.kind === "tool_call") {
      assert.equal(failedTool.status, "failed");
    }

    // Depth cap <= 4 verified
    assert.equal(byId.get(d2)?.depth, 2);
    assert.equal(byId.get(d3)?.depth, 3);
    assert.equal(byId.get(d4)?.depth, 4);
    assert.equal(byId.has(d5BeyondCap), false);

    // > 512 KiB transcript preserves line-1 prompt, marks truncated: true, and caps entries at 120
    const hugeDetail = await harness.read({ agentId: "main", childConversationId: hugeTranscriptChild });
    assert.equal(hugeDetail.summary.status, "completed");
    assert.equal(hugeDetail.truncated, true);
    assert.equal(hugeDetail.prompt, "Preserved head prompt across 600 KiB log");
    assert.equal(hugeDetail.finalReply, "Final answer after 600 KiB transcript.");
    assert.equal(hugeDetail.entries.length, 120);

    // Verify index.server.ts registers subagents.list and subagents.read in an isolated PASEO_HOME
    const prevPaseoHome = process.env.PASEO_HOME;
    const prevGeminiDir = process.env.GEMINI_DIR;
    process.env.PASEO_HOME = path.join(root, "paseo-home");
    process.env.GEMINI_DIR = gemini;
    try {
      const { default: contributeServer } = await import("../plugins/antigravity-accounts/index.server");
      const registered = new Set<string>();
      const stop = contributeServer({
        registerSettings: () => ({ read: async () => ({ status: "ready", values: { enabled: true } }) }),
        registerUsageSource: () => () => {},
        handle: (contract: { name: string }) => registered.add(contract.name),
        addHook: () => () => {},
        on: () => () => {},
      } as unknown as PluginServerContext);
      stop();
      assert.ok(registered.has("subagents.list"));
      assert.ok(registered.has("subagents.read"));
    } finally {
      if (prevPaseoHome === undefined) delete process.env.PASEO_HOME;
      else process.env.PASEO_HOME = prevPaseoHome;
      if (prevGeminiDir === undefined) delete process.env.GEMINI_DIR;
      else process.env.GEMINI_DIR = prevGeminiDir;
    }
  },
);

test(
  "recovers >32 KiB Chinese head prompt in >512 KiB log, classifies SUBAGENT_STATE_* terminated states as stopped, and orders out-of-order steps without drifting unnumbered GENERIC outputs",
  { skip: process.platform !== "linux" },
  async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "paseo-agy-r1-fixes-"));
    t.after(() => rm(root, { recursive: true, force: true }));

    const gemini = path.join(root, "gemini");
    const brain = path.join(gemini, "antigravity-cli", "brain");
    await mkdir(brain, { recursive: true });

    const rootConv = uuidFor(60);
    const longChineseHeadChild = uuidFor(61);
    const multiChunkHeadChild = uuidFor(63);
    const outOfOrderChild = uuidFor(62);
    const stoppedStates = [
      "STOPPED",
      "SUBAGENT_STATE_STOPPED",
      "SUBAGENT_STATE_TERMINATED",
      "SUBAGENT_STATE_DEAD",
      "SUBAGENT_STATE_KILLED",
      "SUBAGENT_STATE_CANCELED",
      "SUBAGENT_STATE_CANCELLED",
    ] as const;
    const stateChildren = stoppedStates.map((_, idx) => uuidFor(70 + idx));

    // R1-B1: >512 KiB transcript whose line 1 Chinese task brief exceeds 32 KiB UTF-8 (>64 KiB boundary also tested via repeat)
    await writeSubagentMeta(brain, rootConv, longChineseHeadChild, { role: "ChineseHeadWorker" });
    const chineseBrief = "中文首条任务简报：" + "独立核验".repeat(3000);
    assert.ok(Buffer.byteLength(chineseBrief, "utf8") > 32 * 1024);
    const longRows: unknown[] = [
      { type: "USER_REQUEST", step_index: 0, content: `<USER_REQUEST>${chineseBrief}</USER_REQUEST>` },
      ...Array.from({ length: 1500 }, (_, i) => ({
        type: "GENERIC",
        step_index: i + 1,
        content: `tail-padding-${i} ${".".repeat(400)}`,
      })),
      { type: "PLANNER_RESPONSE", step_index: 1600, status: "DONE", tool_calls: [], content: "finished" },
    ];
    await writeJsonLines(path.join(brain, longChineseHeadChild, ".system_generated", "logs", "transcript.jsonl"), longRows);

    // R1-B1 (multi-chunk): >512 KiB transcript whose line 1 exceeds 64 KiB chunk size (~75 KiB UTF-8)
    await writeSubagentMeta(brain, rootConv, multiChunkHeadChild, { role: "MultiChunkHeadWorker" });
    const multiChunkBrief = "多块首条任务简报：" + "测".repeat(25_000);
    assert.ok(Buffer.byteLength(multiChunkBrief, "utf8") > 64 * 1024);
    await writeJsonLines(path.join(brain, multiChunkHeadChild, ".system_generated", "logs", "transcript.jsonl"), [
      { type: "USER_REQUEST", step_index: 0, content: `<USER_REQUEST>${multiChunkBrief}</USER_REQUEST>` },
      ...Array.from({ length: 1400 }, (_, i) => ({
        type: "GENERIC",
        step_index: i + 1,
        content: `multi-padding-${i} ${".".repeat(400)}`,
      })),
      { type: "PLANNER_RESPONSE", step_index: 1500, status: "DONE", tool_calls: [], content: "multi-chunk ok" },
    ]);

    // R1-B2: prefixed SUBAGENT_STATE_* termination states override fresh IN_PROGRESS child transcripts
    for (const [idx, state] of stoppedStates.entries()) {
      const childId = stateChildren[idx]!;
      await writeSubagentMeta(brain, rootConv, childId, { role: `State-${state}`, state });
      await writeJsonLines(path.join(brain, childId, ".system_generated", "logs", "transcript.jsonl"), [
        { type: "PLANNER_RESPONSE", step_index: 1, status: "IN_PROGRESS", content: "working", tool_calls: [] },
      ]);
    }

    // R1-B3: out-of-order step_index records (0, 20 + unnumbered GENERIC, 10 + unnumbered GENERIC, 30)
    await writeSubagentMeta(brain, rootConv, outOfOrderChild, { role: "OutOfOrderWorker" });
    await writeJsonLines(path.join(brain, outOfOrderChild, ".system_generated", "logs", "transcript.jsonl"), [
      { type: "USER_REQUEST", step_index: 0, content: "<USER_REQUEST>Ordered steps task</USER_REQUEST>" },
      {
        type: "PLANNER_RESPONSE",
        step_index: 20,
        status: "DONE",
        thinking: "step twenty",
        content: "",
        tool_calls: [{ name: "read_file", args: { Path: '"/tmp/step20.ts"' } }],
      },
      { type: "GENERIC", content: "OUTPUT_FOR_STEP_20" },
      {
        type: "PLANNER_RESPONSE",
        step_index: 10,
        status: "DONE",
        thinking: "step ten",
        content: "",
        tool_calls: [{ name: "read_file", args: { Path: '"/tmp/step10.ts"' } }],
      },
      { type: "GENERIC", content: "OUTPUT_FOR_STEP_10" },
      { type: "PLANNER_RESPONSE", step_index: 30, status: "DONE", tool_calls: [], content: "final ordered reply" },
    ]);

    const harness = createHarness(brain, path.join(root, "data"), gemini, {
      main: mockAgent("main", rootConv),
    });

    const listing = await harness.list("main");
    const byId = new Map(listing.items.map((item) => [item.conversationId, item]));

    // Verify R1-B2
    for (const [idx, state] of stoppedStates.entries()) {
      const childId = stateChildren[idx]!;
      assert.equal(byId.get(childId)?.status, "stopped", `expected ${state} to map to stopped`);
    }

    // Verify R1-B1
    const chineseDetail = await harness.read({ agentId: "main", childConversationId: longChineseHeadChild });
    assert.equal(chineseDetail.truncated, true);
    assert.ok(chineseDetail.prompt?.startsWith("中文首条任务简报："));
    assert.ok(Buffer.byteLength(chineseDetail.prompt ?? "", "utf8") <= 16_384);
    assert.equal(chineseDetail.finalReply, "finished");

    const multiChunkDetail = await harness.read({ agentId: "main", childConversationId: multiChunkHeadChild });
    assert.equal(multiChunkDetail.truncated, true);
    assert.ok(multiChunkDetail.prompt?.startsWith("多块首条任务简报："));
    assert.ok(Buffer.byteLength(multiChunkDetail.prompt ?? "", "utf8") <= 16_384);
    assert.equal(multiChunkDetail.finalReply, "multi-chunk ok");

    // Verify R1-B3: entries sorted by step_index AND unnumbered GENERICs stayed paired with their preceding PLANNER_RESPONSE
    const orderedDetail = await harness.read({ agentId: "main", childConversationId: outOfOrderChild });
    assert.deepEqual(
      orderedDetail.entries.map((entry) => [entry.kind, entry.stepIndex]),
      [
        ["message", 0],
        ["thinking", 10],
        ["tool_call", 10],
        ["thinking", 20],
        ["tool_call", 20],
        ["reply", 30],
      ],
    );
    const tools = orderedDetail.entries.filter((e): e is Extract<typeof e, { kind: "tool_call" }> => e.kind === "tool_call");
    assert.equal(tools.length, 2);
    assert.equal(tools[0]!.summary, "/tmp/step10.ts");
    assert.equal(tools[0]!.output, "OUTPUT_FOR_STEP_10");
    assert.equal(tools[0]!.status, "completed");
    assert.equal(tools[1]!.summary, "/tmp/step20.ts");
    assert.equal(tools[1]!.output, "OUTPUT_FOR_STEP_20");
    assert.equal(tools[1]!.status, "completed");
    assert.equal(orderedDetail.summary.status, "completed");
    assert.equal(orderedDetail.finalReply, "final ordered reply");
  },
);
