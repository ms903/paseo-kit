import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { transform } from "esbuild";
import { Profiles } from "../plugins/antigravity-accounts/server/profiles";
import {
  cleanMessageText,
  enforceEntriesTextBudget,
  MAX_ENTRIES_TEXT_BYTES,
  registerSubagents,
} from "../plugins/antigravity-accounts/server/subagents";
import {
  DEFAULT_SUBAGENT_TAIL_BYTES,
  DEFAULT_TOOL_OUTPUT_CHARS,
  extractSwarmWorkers,
  listSubagents,
  MAX_SUBAGENT_DEPTH,
  MAX_SUBAGENT_ENTRIES,
  MAX_SUBAGENT_FULL_ENTRIES,
  MAX_SUBAGENT_READ_BYTES,
  MAX_SUBAGENTS,
  MAX_TOOL_OUTPUT_CHARS,
  readSubagent,
  sliceCodeUnitsSafe,
  subagentDetail,
  type SubagentDetail,
  type SubagentEntry,
} from "../plugins/antigravity-accounts/shared/subagents";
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

    // Non-AGY, missing, and internal sessions return structured status: "unavailable" (no handler_error exception)
    assert.deepEqual(await harness.list("codexAgent"), {
      status: "unavailable",
      rootConversationId: null,
      items: [],
    });
    assert.deepEqual(await harness.list("nonExistentAgent"), {
      status: "unavailable",
      rootConversationId: null,
      items: [],
    });
    // readSubagent still enforces explicit session availability errors
    await assert.rejects(
      harness.read({ agentId: "codexAgent", childConversationId: childRunning }),
      /unavailable/i,
    );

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
    const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  try {
      const { default: contributeServer } = await import("../plugins/antigravity-accounts/index.server");
      const registered = new Set<string>();
      const hookNames = new Set<string>();
      const stop = contributeServer({
        registerSettings: () => ({ read: async () => ({ status: "ready", values: { enabled: true } }) }),
        registerUsageSource: () => () => {},
        handle: (contract: { name: string }) => registered.add(contract.name),
        addHook: (name: string) => {
          hookNames.add(name);
          return () => {};
        },
        on: (name: string) => {
          throw new Error(`Deprecated server.on(${name}) must not be called`);
        },
      } as unknown as PluginServerContext);
      stop();
      assert.ok(registered.has("subagents.list"));
      assert.ok(registered.has("subagents.read"));
      assert.ok(hookNames.has("agent.create.after"));
      assert.ok(hookNames.has("agent.turn.before"));
      assert.ok(hookNames.has("agent.turn.after"));
      assert.ok(hookNames.has("agent.close.after"));
      assert.ok(hookNames.has("agent.archive.after"));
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

test(
  "strips real AGY <SYSTEM_MESSAGE> preamble + [Message] envelope, recognizes USER_INPUT with <ADDITIONAL_METADATA>, and preserves realistic worktree fixture",
  { skip: process.platform !== "linux" },
  async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "paseo-agy-envelopes-"));
    t.after(() => rm(root, { recursive: true, force: true }));

    const gemini = path.join(root, "gemini");
    const brain = path.join(gemini, "antigravity-cli", "brain");
    await mkdir(brain, { recursive: true });

    const rootConv = uuidFor(80);
    const slideWorker = uuidFor(81);
    const userInputWrappedChild = uuidFor(82);
    const userInputPlainChild = uuidFor(83);
    const nestedMentionChild = uuidFor(84);

    // Exact real-device AGY SYSTEM_MESSAGE row whose English preamble itself contains literal "<SYSTEM_MESSAGE>"
    const realSystemMessageRow = {
      step_index: 0,
      source: "SYSTEM",
      type: "SYSTEM_MESSAGE",
      status: "DONE",
      content:
        "The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-09T18:32:48Z sender=15342652-e051-4d9b-af8b-17ac7a9c237e priority=MESSAGE_PRIORITY_HIGH content=You are building **Slide 8 Option B** as a standalone figure...\n</SYSTEM_MESSAGE>",
    };

    assert.equal(
      cleanMessageText(realSystemMessageRow.content),
      "You are building **Slide 8 Option B** as a standalone figure...",
    );

    await writeJsonLines(path.join(brain, rootConv, ".system_generated", "logs", "transcript.jsonl"), [
      {
        type: "PLANNER_RESPONSE",
        step_index: 1,
        status: "DONE",
        created_at: "2026-12-09T18:32:48Z",
        tool_calls: [
          {
            name: "invoke_subagent",
            args: {
              Role: '"Slide 8 Option B Builder"',
              TypeName: '"self"',
              Model: '"gemini-4-neon"',
              Prompt: '"Fallback seed prompt"',
            },
          },
          {
            name: "invoke_subagent",
            args: {
              Role: '"UserInput Wrapped Worker"',
              TypeName: '"self"',
              Prompt: '"Seed prompt 2"',
            },
          },
          {
            name: "invoke_subagent",
            args: {
              Role: '"UserInput Plain Worker"',
              TypeName: '"self"',
              Prompt: '"Seed prompt 3"',
            },
          },
          {
            name: "invoke_subagent",
            args: {
              Role: '"Nested Tag Mention Worker"',
              TypeName: '"self"',
              Prompt: '"Seed prompt 4"',
            },
          },
        ],
      },
      { type: "GENERIC", content: `Created the following subagent:\n{\n  "conversationId": "${slideWorker}"\n}` },
      { type: "GENERIC", content: `Created the following subagent:\n{\n  "conversationId": "${userInputWrappedChild}"\n}` },
      { type: "GENERIC", content: `Created the following subagent:\n{\n  "conversationId": "${userInputPlainChild}"\n}` },
      { type: "GENERIC", content: `Created the following subagent:\n{\n  "conversationId": "${nestedMentionChild}"\n}` },
    ]);

    for (const [id, role] of [
      [slideWorker, "Slide 8 Option B Builder"],
      [userInputWrappedChild, "UserInput Wrapped Worker"],
      [userInputPlainChild, "UserInput Plain Worker"],
      [nestedMentionChild, "Nested Tag Mention Worker"],
    ] as const) {
      await writeSubagentMeta(brain, rootConv, id, { role, state: "SUBAGENT_STATE_ALIVE" });
    }

    // 1. Real-device worktree session fixture with SYSTEM_MESSAGE preamble + deep worktree file read/edit
    await writeJsonLines(path.join(brain, slideWorker, ".system_generated", "logs", "transcript.jsonl"), [
      realSystemMessageRow,
      {
        type: "PLANNER_RESPONSE",
        step_index: 1,
        status: "DONE",
        created_at: "2026-12-09T18:32:55Z",
        model: "gemini-4-neon-xhigh",
        output_tokens: 420,
        thinking: "Inspecting existing slide figure generator script.",
        tool_calls: [
          {
            name: "read_file",
            args: {
              Path: '"/home/ms903/.paseo/worktrees/2stmmade/bhi-slides-opus/slides/scripts/make_figures.py"',
              StartLine: 1,
              EndLine: 320,
            },
          },
          {
            name: "edit_file",
            args: {
              Path: '"/home/ms903/.paseo/worktrees/2stmmade/bhi-slides-opus/slides/scripts/make_figures.py"',
            },
          },
        ],
      },
      {
        type: "GENERIC",
        step_index: 2,
        content: "Created At: 2026-12-09T18:32:55Z\nCompleted At: 2026-12-09T18:32:56Z\nShowing lines 1-320\nimport matplotlib.pyplot as plt",
      },
      {
        type: "GENERIC",
        step_index: 3,
        content: "Created At: 2026-12-09T18:32:57Z\nCompleted At: 2026-12-09T18:32:58Z\nApplied 1 edit.",
      },
      {
        type: "PLANNER_RESPONSE",
        step_index: 4,
        status: "DONE",
        created_at: "2026-12-09T18:33:10Z",
        model: "gemini-4-neon-xhigh",
        output_tokens: 280,
        tool_calls: [],
        content: "Rendered Slide 8 Option B figure cleanly.",
      },
    ]);

    // 2. USER_INPUT with <USER_REQUEST>, <paseo-message .../>, and trailing <ADDITIONAL_METADATA>
    await writeJsonLines(path.join(brain, userInputWrappedChild, ".system_generated", "logs", "transcript.jsonl"), [
      {
        step_index: 0,
        type: "USER_INPUT",
        status: "DONE",
        content:
          "<USER_REQUEST>\nVerify responsive panel layout and check mobile safety.\n<paseo-message kind=\"agent-message\" message-id=\"71c5fd36\"/>\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-10T03:20:26+08:00.\n</ADDITIONAL_METADATA>",
      },
      {
        type: "PLANNER_RESPONSE",
        step_index: 1,
        status: "DONE",
        model: "gemini-4-neon",
        tool_calls: [],
        content: "Panel layout verified.",
      },
    ]);

    // 3. Plain USER_INPUT without <USER_REQUEST>, with trailing <ADDITIONAL_METADATA>
    await writeJsonLines(path.join(brain, userInputPlainChild, ".system_generated", "logs", "transcript.jsonl"), [
      {
        step_index: 0,
        type: "USER_INPUT",
        status: "DONE",
        content:
          "Audit all flexDirection rows for minWidth: 0.\n\n<ADDITIONAL_METADATA>\nHost timezone: Asia/Shanghai\n</ADDITIONAL_METADATA>",
      },
      {
        type: "PLANNER_RESPONSE",
        step_index: 1,
        status: "DONE",
        model: "gemini-4-neon",
        tool_calls: [],
        content: "All row containers audited.",
      },
    ]);

    // 4. Multiline SYSTEM_MESSAGE body that itself discusses literal <SYSTEM_MESSAGE> tags
    await writeJsonLines(path.join(brain, nestedMentionChild, ".system_generated", "logs", "transcript.jsonl"), [
      {
        step_index: 0,
        type: "SYSTEM_MESSAGE",
        status: "DONE",
        content:
          "The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-10T01:00:00Z sender=parent priority=MESSAGE_PRIORITY_HIGH content=Fix stripping of:\n<SYSTEM_MESSAGE>\nexample\n</SYSTEM_MESSAGE>\nin server/subagents.ts\n</SYSTEM_MESSAGE>\n<ADDITIONAL_METADATA>\nlocal time: 2026-12-10\n</ADDITIONAL_METADATA>",
      },
      {
        type: "PLANNER_RESPONSE",
        step_index: 1,
        status: "DONE",
        model: "gemini-4-neon",
        tool_calls: [],
        content: "Fixed envelope parser.",
      },
    ]);

    const harness = createHarness(brain, path.join(root, "data"), gemini, {
      main: mockAgent("main", rootConv),
    });

    const listing = await harness.list("main");
    assert.equal(listing.status, "ready");
    assert.equal(listing.items.length, 4);

    const slideDetail = await harness.read({ agentId: "main", childConversationId: slideWorker });
    assert.equal(slideDetail.summary.status, "completed");
    assert.ok(slideDetail.prompt?.startsWith("You are building **Slide 8 Option B**"));
    assert.equal(slideDetail.prompt, "You are building **Slide 8 Option B** as a standalone figure...");
    assert.ok(!slideDetail.prompt.includes("<SYSTEM_MESSAGE>"));
    assert.ok(!slideDetail.prompt.includes("[Message] timestamp="));
    assert.ok(slideDetail.summary.promptPreview?.startsWith("You are building **Slide 8 Option B**"));
    const readEntry = slideDetail.entries.find((e) => e.kind === "tool_call" && e.name === "read_file");
    assert.equal(readEntry?.kind, "tool_call");
    if (readEntry?.kind === "tool_call") {
      assert.equal(
        readEntry.summary,
        "/home/ms903/.paseo/worktrees/2stmmade/bhi-slides-opus/slides/scripts/make_figures.py (L1-320)",
      );
      assert.equal(readEntry.status, "completed");
    }

    const wrappedDetail = await harness.read({ agentId: "main", childConversationId: userInputWrappedChild });
    assert.equal(wrappedDetail.prompt, "Verify responsive panel layout and check mobile safety.");
    assert.ok(!wrappedDetail.prompt.includes("<ADDITIONAL_METADATA>"));
    assert.ok(!wrappedDetail.prompt.includes("<USER_REQUEST>"));
    assert.ok(!wrappedDetail.prompt.includes("<paseo-message"));

    const plainDetail = await harness.read({ agentId: "main", childConversationId: userInputPlainChild });
    assert.equal(plainDetail.prompt, "Audit all flexDirection rows for minWidth: 0.");
    assert.ok(!plainDetail.prompt.includes("<ADDITIONAL_METADATA>"));

    const nestedDetail = await harness.read({ agentId: "main", childConversationId: nestedMentionChild });
    assert.equal(
      nestedDetail.prompt,
      "Fix stripping of:\n<SYSTEM_MESSAGE>\nexample\n</SYSTEM_MESSAGE>\nin server/subagents.ts",
    );
    assert.ok(!nestedDetail.prompt.includes("The following is a <SYSTEM_MESSAGE>"));
    assert.ok(!nestedDetail.prompt.includes("<ADDITIONAL_METADATA>"));
  },
);

test("compactToolSummary, workspaceLayout beside split, dynamic tab.setTitle, closed-session polling stop, and zero deprecated openPanel/global target maps", async () => {
  const clientFile = path.join(process.cwd(), "plugins/antigravity-accounts/client/subagents.tsx");
  const toolsFile = path.join(process.cwd(), "plugins/antigravity-accounts/client/tools.tsx");
  const indexClientFile = path.join(process.cwd(), "plugins/antigravity-accounts/index.client.tsx");
  const artifactsModuleFile = path.join(process.cwd(), "plugins/antigravity-accounts/client/artifacts/module.tsx");
  const legacyArtifactsClientFile = path.join(process.cwd(), "plugins/antigravity-artifacts/index.client.tsx");

  const [source, toolsSource, indexClientSource, artifactsModuleSource, legacyArtifactsSource] = await Promise.all([
    readFile(clientFile, "utf8"),
    readFile(toolsFile, "utf8"),
    readFile(indexClientFile, "utf8"),
    readFile(artifactsModuleFile, "utf8"),
    readFile(legacyArtifactsClientFile, "utf8"),
  ]);

  // Regression guards: no deprecated openPanel, no global target maps, no desktopMinWidth, no Modal in SubagentPillIcon
  for (const [label, text] of [
    ["client/subagents.tsx", source],
    ["client/tools.tsx", toolsSource],
    ["index.client.tsx", indexClientSource],
    ["client/artifacts/module.tsx", artifactsModuleSource],
    ["antigravity-artifacts/index.client.tsx", legacyArtifactsSource],
  ] as const) {
    assert.ok(!/\bopenPanel\b/.test(text), `${label} must not call deprecated openPanel`);
  }
  assert.ok(!source.includes("desktopMinWidth"));
  assert.ok(!source.includes("targetStates"));
  assert.ok(!source.includes("targetListeners"));
  assert.ok(!source.includes("setSubagentTarget"));
  assert.ok(!source.includes("getSubagentTarget"));
  assert.ok(indexClientSource.includes("minWidth: 380"));
  assert.ok(indexClientSource.includes("params: subagentPanelParams"));
  assert.ok(indexClientSource.includes("workspaceLayout.open"));
  assert.ok(source.includes('{ type: "beside" }'));
  assert.ok(source.includes('{ type: "focused" }'));
  assert.ok(source.includes('{ type: "explorer" }'));
  assert.ok(toolsSource.includes('{ type: "beside" }'));

  const pillSection = source.slice(
    source.indexOf("export function SubagentComposerPill"),
    source.indexOf("export type SubagentPopoverProps"),
  );
  assert.ok(pillSection.length > 0);
  assert.ok(!pillSection.includes("SubagentInspectorModal"));
  assert.ok(!pillSection.includes("<Modal"));

  const { code } = await transform(source, {
    loader: "tsx",
    jsx: "automatic",
    format: "cjs",
    target: "es2022",
  });
  const sharedAccounts = await import("../plugins/antigravity-accounts/shared/accounts");
  const mod = { exports: {} as Record<string, unknown> };
    const noop = () => null;
    const MockEmptyState = Object.assign(() => null, { displayName: "EmptyState" });
    const MockNotice = Object.assign(() => null, { displayName: "Notice" });
    const MockButton = Object.assign(() => null, { displayName: "Button" });
    const MockComposerPill = Object.assign(() => null, { displayName: "ComposerPill" });
    let mockQueryState: {
      data: { status: "ready" | "waiting" | "unavailable" | "unsupported"; rootConversationId: string | null; items: Array<{ conversationId: string; role: string; status: string; depth: number; stepCount: number; toolCallCount: number; outputTokens: number; kind: string; typeName: string; model: string | null; promptPreview: string | null; latestActivity: string | null; parentConversationId: string | null }> } | undefined;
      isPending: boolean;
      isFetching: boolean;
      error: Error | null;
    } = {
      data: { status: "ready", rootConversationId: "root", items: [] },
      isPending: false,
      isFetching: false,
      error: null,
    };
    const { createRequire } = await import("node:module");
    const realZod = createRequire(path.join(process.cwd(), "plugins/antigravity-accounts/package.json"))("zod");
    runInNewContext(
      code,
      {
        module: mod,
        exports: mod.exports,
        Set,
        require(id: string) {
          if (id === "zod") {
            return realZod;
          }
          if (id === "react" || id === "react/jsx-runtime") {
            return {
              jsx: (type: unknown, props: unknown) => ({ type, props }),
              jsxs: (type: unknown, props: unknown) => ({ type, props }),
              Fragment: "Fragment",
              useCallback: (fn: unknown) => fn,
              useEffect: (fn: () => void) => {
                fn();
              },
              useRef: (v: unknown) => ({ current: v }),
              useState: (v: unknown) => [typeof v === "function" ? (v as () => unknown)() : v, noop],
            };
          }
          if (id === "react-native") {
            return {
              Pressable: "Pressable",
              ScrollView: "ScrollView",
              Text: "Text",
              View: "View",
              useWindowDimensions: () => ({ width: 520, height: 800 }),
            };
          }
          if (id === "@tanstack/react-query") {
            return {
              useQuery: () => ({
                ...mockQueryState,
                refetch: async () => ({}),
              }),
            };
          }
          if (id === "@getpaseo/plugin/client") {
            return {
              useAgent: () => "idle",
              useRpc: () => async () => ({}),
              useTabState: (_tab: unknown, _schema: unknown, def: unknown) => [def, noop],
              useTranslation: () => ({ t: (k: string) => k }),
            };
          }
          if (id === "@getpaseo/plugin/client/ui") {
            return {
              ComposerPill: MockComposerPill,
              copyText: async () => {},
              Icon: "Icon",
              Markdown: "Markdown",
              Modal: Object.assign(() => null, { Content: () => null }),
              Select: "Select",
              useToast: () => ({ show: noop, error: noop }),
            };
          }
          if (id === "../shared/accounts") return sharedAccounts;
          if (id === "../shared/subagents") return {};
          if (id === "./messages") return { messages: {} };
          if (id === "./quotas") return { useAccounts: () => ({ data: undefined, error: null, isError: false }) };
          if (id === "./ui-kit") {
            return {
              Badge: noop,
              Button: MockButton,
              Card: noop,
              Divider: noop,
              Dot: noop,
              EmptyState: MockEmptyState,
              HostBadge: noop,
              IconButton: noop,
              Notice: MockNotice,
              POPOVER: {},
              PanelHeader: noop,
              PopoverShell: noop,
              SectionTitle: noop,
              Skeleton: noop,
              font: {},
              kit: () => ({ c: {}, tone: () => ({}) }),
              mono: () => ({}),
              motion: () => ({}),
              radius: {},
              space: {},
              tabular: {},
            };
          }
          throw new Error(`Unexpected import: ${id}`);
        },
      },
      { filename: clientFile, timeout: 2_000 },
    );

    const exports = mod.exports as {
      subagentPanelParams: { safeParse: (value: unknown) => { success: boolean; data?: { childId?: string } } };
      formatRpcError: (error: unknown, fallback?: string) => string;
      compactToolSummary: (summary: string | null | undefined, maxPathChars?: number) => string;
      openSubagentInspector: (options: {
        client?: {
          workspaceLayout: (workspaceId: string) => {
            open: (target: { panelId: string; params?: Record<string, unknown> }, opts?: { placement?: Record<string, unknown> }) => void;
          };
        } | null;
        agentId: string;
        workspaceId?: string | null;
        childConversationId?: string | null;
        placement?: { type: "beside" } | { type: "focused" } | { type: "explorer" };
      }) => boolean;
      subagentListRefetchInterval: (options: {
        agentStatus: string | null | undefined;
        interactive: boolean;
        hasData: boolean;
        anyRunning: boolean;
        dataStatus?: "ready" | "waiting" | "unavailable" | "unsupported" | null;
        hasError?: boolean;
        itemCount?: number | null;
      }) => number | false;
      subagentDetailRefetchInterval: (options: {
        agentStatus: string | null | undefined;
        subagentStatus: "running" | "completed" | "failed" | "stopped";
        hasData: boolean;
      }) => number | false;
      SubagentsPanel: (props: Record<string, unknown>) => { type: (props: Record<string, unknown>) => unknown; props: Record<string, unknown> };
      SubagentPopover: (props: Record<string, unknown>) => { type: (props: Record<string, unknown>) => unknown; props: Record<string, unknown> } | null;
    };

  // Validate subagentPanelParams Zod schema
  assert.equal(exports.subagentPanelParams.safeParse({}).success, true);
  assert.deepEqual(exports.subagentPanelParams.safeParse({ childId: "abc" }).data, { childId: "abc" });
  assert.equal(exports.subagentPanelParams.safeParse({ childId: 123 }).success, false);

  // Long Unix worktree path with line range retains trailing dirs + filename + line range
  assert.equal(
    exports.compactToolSummary(
      "/home/ms903/.paseo/worktrees/2stmmade/bhi-slides-opus/slides/scripts/make_figures.py (L1-320)",
    ),
    "…/slides/scripts/make_figures.py (L1-320)",
  );

  // Very long grandparent directory gracefully falls back to parent/filename + line range
  assert.equal(
    exports.compactToolSummary(
      "/home/ms903/.paseo/worktrees/2stmmade/super-long-intermediate-directory-name/scripts/make_figures.py (L1-320)",
    ),
    "…/scripts/make_figures.py (L1-320)",
  );

  // Short path remains untouched
  assert.equal(exports.compactToolSummary("/workspace/src/math.ts (L1-80)"), "/workspace/src/math.ts (L1-80)");

  // Embedded long path inside command summary is shortened while command text & URLs remain intact
  assert.equal(
    exports.compactToolSummary(
      "Build figure — python3 /home/ms903/.paseo/worktrees/2stmmade/bhi-slides-opus/slides/scripts/make_figures.py --slide 8",
    ),
    "Build figure — python3 …/slides/scripts/make_figures.py --slide 8",
  );
  assert.equal(
    exports.compactToolSummary("Fetch https://github.com/getpaseo/paseo/releases/tag/v0.21.3"),
    "Fetch https://github.com/getpaseo/paseo/releases/tag/v0.21.3",
  );

  // Windows path with line range
  assert.equal(
    exports.compactToolSummary(
      "C:\\Users\\alice\\projects\\paseo-kit\\plugins\\antigravity-accounts\\client\\subagents.tsx (L10-90)",
    ),
    "…\\antigravity-accounts\\client\\subagents.tsx (L10-90)",
  );
  assert.equal(exports.compactToolSummary(null), "");
  assert.equal(exports.compactToolSummary("   "), "");

  // openSubagentInspector routes via workspaceLayout(workspaceId).open with placement & params
  const openedCalls: Array<{ workspaceId: string; target: unknown; opts: unknown }> = [];
  const mockClient = {
    workspaceLayout(workspaceId: string) {
      return {
        open(target: { panelId: string; params?: Record<string, unknown> }, opts?: { placement?: Record<string, unknown> }) {
          openedCalls.push(JSON.parse(JSON.stringify({ workspaceId, target, opts })));
        },
      };
    },
  };
  const child1 = uuidFor(91);
  const child2 = uuidFor(92);

  // Default placement is beside split and forwards childId in params
  assert.equal(
    exports.openSubagentInspector({
      client: mockClient,
      agentId: "agent-1",
      workspaceId: "ws-1",
      childConversationId: child1,
    }),
    true,
  );
  assert.deepEqual(openedCalls, [
    {
      workspaceId: "ws-1",
      target: { panelId: "subagents", params: { agentId: "agent-1", childId: child1 } },
      opts: { placement: { type: "beside" } },
    },
  ]);

  // Explicit explorer / focused placements and omitted childId when null
  openedCalls.length = 0;
  assert.equal(
    exports.openSubagentInspector({
      client: mockClient,
      agentId: "agent-1",
      workspaceId: "ws-1",
      childConversationId: null,
      placement: { type: "focused" },
    }),
    true,
  );
  assert.equal(
    exports.openSubagentInspector({
      client: mockClient,
      agentId: "agent-1",
      workspaceId: "ws-1",
      childConversationId: child2,
      placement: { type: "explorer" },
    }),
    true,
  );
  assert.deepEqual(openedCalls, [
    {
      workspaceId: "ws-1",
      target: { panelId: "subagents", params: { agentId: "agent-1" } },
      opts: { placement: { type: "focused" } },
    },
    {
      workspaceId: "ws-1",
      target: { panelId: "subagents", params: { agentId: "agent-1", childId: child2 } },
      opts: { placement: { type: "explorer" } },
    },
  ]);

  // Missing workspaceId or throwing workspaceLayout falls back cleanly (returns false)
  assert.equal(
    exports.openSubagentInspector({
      client: mockClient,
      agentId: "agent-1",
      workspaceId: null,
      childConversationId: child2,
    }),
    false,
  );
  assert.equal(
    exports.openSubagentInspector({
      client: {
        workspaceLayout() {
          throw new Error("Workspace unavailable");
        },
      },
      agentId: "agent-1",
      workspaceId: "ws-1",
      childConversationId: child1,
    }),
    false,
  );

  // Closed-session polling stops immediately even when interactive === true
  assert.equal(
    exports.subagentListRefetchInterval({ agentStatus: "closed", interactive: true, hasData: true, anyRunning: false }),
    false,
  );
  assert.equal(
    exports.subagentListRefetchInterval({ agentStatus: "closed", interactive: false, hasData: true, anyRunning: false }),
    false,
  );
  assert.equal(
    exports.subagentListRefetchInterval({ agentStatus: "closed", interactive: true, hasData: true, anyRunning: true }),
    3_000,
  );
  assert.equal(
    exports.subagentListRefetchInterval({ agentStatus: "closed", interactive: true, hasData: false, anyRunning: false }),
    3_000,
  );
  assert.equal(
    exports.subagentListRefetchInterval({ agentStatus: "idle", interactive: true, hasData: true, anyRunning: false }),
    3_000,
  );
  assert.equal(
    exports.subagentListRefetchInterval({ agentStatus: "idle", interactive: false, hasData: true, anyRunning: false }),
    false,
  );
  assert.equal(
    exports.subagentListRefetchInterval({ agentStatus: "running", interactive: false, hasData: true, anyRunning: false }),
    3_000,
  );

  // SubagentDetailPane polling stops for non-running or closed sessions with data
  assert.equal(
    exports.subagentDetailRefetchInterval({ agentStatus: "idle", subagentStatus: "completed", hasData: true }),
    false,
  );
  assert.equal(
    exports.subagentDetailRefetchInterval({ agentStatus: "closed", subagentStatus: "running", hasData: true }),
    false,
  );
  assert.equal(
    exports.subagentDetailRefetchInterval({ agentStatus: "running", subagentStatus: "running", hasData: true }),
    3_000,
  );
  assert.equal(
    exports.subagentDetailRefetchInterval({ agentStatus: "closed", subagentStatus: "running", hasData: false }),
    3_000,
  );

  // Polling stops immediately for unavailable/unsupported sessions and backs off on initial errors
  assert.equal(
    exports.subagentListRefetchInterval({
      agentStatus: "running",
      interactive: true,
      hasData: true,
      anyRunning: false,
      dataStatus: "unavailable",
    }),
    false,
  );
  assert.equal(
    exports.subagentListRefetchInterval({
      agentStatus: "idle",
      interactive: true,
      hasData: true,
      anyRunning: false,
      dataStatus: "unsupported",
    }),
    false,
  );
  assert.equal(
    exports.subagentListRefetchInterval({
      agentStatus: "running",
      interactive: true,
      hasData: false,
      anyRunning: false,
      hasError: true,
    }),
    15_000,
  );
  assert.equal(
    exports.subagentListRefetchInterval({
      agentStatus: "running",
      interactive: false,
      hasData: false,
      anyRunning: false,
      hasError: true,
    }),
    30_000,
  );

  // Non-interactive non-running sessions with no running subagents stop polling completely (false), regardless of itemCount or pending state
  assert.equal(
    exports.subagentListRefetchInterval({
      agentStatus: "idle",
      interactive: false,
      hasData: true,
      anyRunning: false,
      itemCount: 0,
    }),
    false,
  );
  assert.equal(
    exports.subagentListRefetchInterval({
      agentStatus: "error",
      interactive: false,
      hasData: true,
      anyRunning: false,
      itemCount: 0,
    }),
    false,
  );
  assert.equal(
    exports.subagentListRefetchInterval({
      agentStatus: "running",
      interactive: false,
      hasData: true,
      anyRunning: false,
      itemCount: 0,
    }),
    3_000,
  );
  assert.equal(
    exports.subagentListRefetchInterval({
      agentStatus: "idle",
      interactive: true,
      hasData: true,
      anyRunning: false,
      itemCount: 0,
    }),
    3_000,
  );
  for (const status of ["idle", "closed", "error", "initializing"] as const) {
    assert.equal(
      exports.subagentListRefetchInterval({
        agentStatus: status,
        interactive: false,
        hasData: true,
        anyRunning: false,
        itemCount: 2,
      }),
      false,
    );
    assert.equal(
      exports.subagentListRefetchInterval({
        agentStatus: status,
        interactive: false,
        hasData: false,
        hasError: false,
        anyRunning: false,
      }),
      false,
    );
  }
  assert.equal(
    exports.subagentListRefetchInterval({
      agentStatus: "idle",
      interactive: false,
      hasData: true,
      anyRunning: true,
      itemCount: 2,
    }),
    3_000,
  );
  assert.equal(
    exports.subagentListRefetchInterval({
      agentStatus: "idle",
      interactive: false,
      hasData: false,
      hasError: true,
      anyRunning: false,
    }),
    30_000,
  );
  assert.equal(
    exports.subagentListRefetchInterval({
      agentStatus: "idle",
      interactive: true,
      hasData: false,
      hasError: true,
      anyRunning: false,
    }),
    15_000,
  );

  // formatRpcError strips transport wrapper prefixes and trailing protocol metadata
  assert.equal(
    exports.formatRpcError(
      new Error("Request failed: This Antigravity session is unavailable. requestType=plugin.rpc.invoke.request code=handler_error"),
    ),
    "This Antigravity session is unavailable.",
  );
  assert.equal(
    exports.formatRpcError("Request failed: Daemon unreachable requestType=plugin.rpc.invoke.request"),
    "Daemon unreachable",
  );
  assert.equal(
    exports.formatRpcError("Network timeout code=timeout"),
    "Network timeout",
  );
  assert.equal(
    exports.formatRpcError("Request failed: requestType=plugin.rpc.invoke.request code=handler_error", "Could not load subagents"),
    "Could not load subagents",
  );

  // SubagentPopover tree assertions: zero dual-state overlap, hidden open actions on error/unavailable, cleaned RPC error
  function collectElements(node: unknown, out: Array<{ type: unknown; props: Record<string, unknown> }> = []) {
    if (!node) return out;
    if (Array.isArray(node)) {
      for (const child of node) collectElements(child, out);
      return out;
    }
    if (typeof node === "object" && "type" in node && "props" in node) {
      const el = node as { type: unknown; props: Record<string, unknown> };
      out.push(el);
      collectElements(el.props.children, out);
      if (el.props.action) collectElements(el.props.action, out);
    }
    return out;
  }

  const popoverBaseProps = {
    context: "agent",
    agentId: "agent-1",
    workspaceId: "ws-1",
    theme: { colors: { surface0: "#fff" } },
    host: { id: "host-1", label: "Host" },
    layout: { compact: false, platform: "web" },
    client: mockClient,
    close: noop,
    report: noop,
  };

  // Error state with no data: Notice only (with cleaned message + Retry), ZERO EmptyState, ZERO open-panel buttons
  mockQueryState = {
    data: undefined,
    isPending: false,
    isFetching: false,
    error: new Error("Request failed: Daemon offline. requestType=plugin.rpc.invoke.request code=handler_error"),
  };
  const errPopover = exports.SubagentPopover(popoverBaseProps)!;
  const errNodes = collectElements(errPopover.type(errPopover.props));
  const errNotices = errNodes.filter((n) => n.type === MockNotice);
  const errEmpties = errNodes.filter((n) => n.type === MockEmptyState);
  const errButtons = errNodes.filter((n) => n.type === MockButton);
  assert.equal(errNotices.length, 1);
  assert.equal(errNotices[0]!.props.body, "Daemon offline.");
  assert.equal(errEmpties.length, 0);
  assert.deepEqual(
    errButtons.map((b) => b.props.label),
    ["subagentRetry"],
  );

  // Unavailable state: EmptyState with subagentUnavailable, ZERO Notice, ZERO open-panel buttons
  mockQueryState = {
    data: { status: "unavailable", rootConversationId: null, items: [] },
    isPending: false,
    isFetching: false,
    error: null,
  };
  const unavailPopover = exports.SubagentPopover(popoverBaseProps)!;
  const unavailNodes = collectElements(unavailPopover.type(unavailPopover.props));
  assert.equal(unavailNodes.filter((n) => n.type === MockNotice).length, 0);
  assert.deepEqual(
    unavailNodes.filter((n) => n.type === MockEmptyState).map((e) => e.props.title),
    ["subagentUnavailable"],
  );
  assert.equal(unavailNodes.filter((n) => n.type === MockButton).length, 0);

  // Ready empty state: shows open-panel buttons and subagentNoItems EmptyState
  mockQueryState = {
    data: { status: "ready", rootConversationId: "root", items: [] },
    isPending: false,
    isFetching: false,
    error: null,
  };
  const readyEmptyPopover = exports.SubagentPopover(popoverBaseProps)!;
  const readyEmptyNodes = collectElements(readyEmptyPopover.type(readyEmptyPopover.props));
  assert.deepEqual(
    readyEmptyNodes.filter((n) => n.type === MockEmptyState).map((e) => e.props.title),
    ["subagentNoItems"],
  );
  assert.deepEqual(
    readyEmptyNodes.filter((n) => n.type === MockButton).map((b) => b.props.label),
    ["subagentOpenBeside", "subagentOpenTab", "subagentOpenDrawer"],
  );

  // Dynamic tab.setTitle sets "${t('subagents')} · ${activeItem.role}" and resets to null when empty
  const titles: Array<string | null> = [];
  const basePanelProps = {
    theme: { colors: { surface0: "#000" } },
    host: { id: "host-1", label: "Host" },
    layout: { compact: false, platform: "web" },
    workspaceId: "ws-1",
    revision: 1,
    tab: {
      id: "tab-1",
      state: undefined,
      setState: noop,
      setModified: noop,
      setTitle(next: string | null) {
        titles.push(next);
      },
    },
    openScreen: noop,
  };
  mockQueryState = {
    data: {
      status: "ready",
      rootConversationId: "root",
      items: [
        {
          conversationId: child1,
          parentConversationId: "root",
          depth: 1,
          kind: "invoke",
          typeName: "self",
          role: "Mode A Click-Build Author",
          model: "gemini-4-neon",
          status: "completed",
          stepCount: 3,
          toolCallCount: 2,
          outputTokens: 200,
          promptPreview: "Build",
          latestActivity: "Done",
        },
      ],
    },
    isPending: false,
    isFetching: false,
    error: null,
  };
  const elWithItem = exports.SubagentsPanel({ ...basePanelProps, params: { agentId: "agent-1", childId: child1 } });
  elWithItem.type(elWithItem.props);
  assert.deepEqual(titles, ["subagents · Mode A Click-Build Author"]);

  titles.length = 0;
  mockQueryState = {
    data: { status: "ready", rootConversationId: "root", items: [] },
    isPending: false,
    isFetching: false,
    error: null,
  };
  const elEmpty = exports.SubagentsPanel({ ...basePanelProps, params: { agentId: "agent-1" } });
  elEmpty.type(elEmpty.props);
  assert.deepEqual(titles, [null]);
});

test(
  "recognizes Antigravity sessions via persistence.provider or runtimeInfo.provider and returns unavailable on mid-flight session loss",
  { skip: process.platform !== "linux" },
  async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "paseo-agy-provider-fallback-"));
    t.after(() => rm(root, { recursive: true, force: true }));

    const gemini = path.join(root, "gemini");
    const brain = path.join(gemini, "antigravity-cli", "brain");
    await mkdir(brain, { recursive: true });

    const convPersist = uuidFor(101);
    const convRuntime = uuidFor(102);
    const convVanish = uuidFor(103);
    const childVanish = uuidFor(104);

    await writeJsonLines(path.join(brain, convVanish, ".system_generated", "logs", "transcript.jsonl"), [
      {
        type: "PLANNER_RESPONSE",
        step_index: 1,
        status: "DONE",
        tool_calls: [{ name: "invoke_subagent", args: { Role: '"TransientChild"', TypeName: '"self"', Prompt: '"Go"' } }],
      },
      { type: "GENERIC", content: `Created the following subagent:\n{\n  "conversationId": "${childVanish}"\n}` },
    ]);
    await writeJsonLines(path.join(brain, childVanish, ".system_generated", "logs", "transcript.jsonl"), [
      { type: "PLANNER_RESPONSE", step_index: 1, status: "DONE", tool_calls: [], content: "Done." },
    ]);

    let vanishCalls = 0;
    const profiles = new Profiles(path.join(root, "data"), gemini);
    const handlers = new Map<string, (input: unknown, context: PluginHandlerContext) => Promise<unknown>>();
    const server = {
      handle: (contract: { name: string }, callback: (input: unknown, context: PluginHandlerContext) => Promise<unknown>) => {
        handlers.set(contract.name, callback);
      },
    } as unknown as PluginServerContext;
    registerSubagents(server, brain, profiles);

    const snapshots: Record<string, () => unknown> = {
      viaPersistence: () => ({
        id: "viaPersistence",
        provider: "unconfigured-alias",
        workspaceId: "ws-1",
        internal: false,
        title: "viaPersistence",
        persistence: { provider: "antigravity", sessionId: convPersist },
        labels: {},
      }),
      viaRuntime: () => ({
        id: "viaRuntime",
        provider: "unconfigured-alias-2",
        workspaceId: "ws-1",
        internal: false,
        title: "viaRuntime",
        persistence: { provider: "unconfigured-alias-2", sessionId: convRuntime },
        runtimeInfo: { provider: "antigravity", sessionId: convRuntime },
        labels: {},
      }),
      internalAgy: () => ({
        id: "internalAgy",
        provider: "antigravity",
        workspaceId: "ws-1",
        internal: true,
        title: "internalAgy",
        persistence: { provider: "antigravity", sessionId: convPersist },
        labels: {},
      }),
      vanishing: () => {
        vanishCalls++;
        if (vanishCalls === 1) return mockAgent("vanishing", convVanish);
        return null;
      },
    };
    const paseo = {
      agents: {
        ref: (id: string) => ({
          refresh: async () => {
            const snap = snapshots[id]?.();
            return snap ? { agent: snap } : null;
          },
        }),
      },
    } as unknown as PluginHandlerContext["paseo"];

    const list = (agentId: string) => handlers.get("subagents.list")!({ agentId }, { paseo }) as Promise<ListOut>;

    assert.deepEqual(await list("viaPersistence"), { status: "ready", rootConversationId: convPersist, items: [] });
    assert.deepEqual(await list("viaRuntime"), { status: "ready", rootConversationId: convRuntime, items: [] });
    assert.deepEqual(await list("internalAgy"), { status: "unavailable", rootConversationId: null, items: [] });
    assert.deepEqual(await list("vanishing"), { status: "unavailable", rootConversationId: null, items: [] });
  },
);

test("DraftAccount clears stale antigravity-accounts.account when draft switches to a non-AGY provider", async () => {
  const accountsFile = path.join(process.cwd(), "plugins/antigravity-accounts/client/accounts.tsx");
  const source = await readFile(accountsFile, "utf8");
  const { code } = await transform(source, { loader: "tsx", jsx: "automatic", format: "cjs", target: "es2022" });

  let composerMock = {
    context: "draft" as "draft" | "agent" | "new-workspace",
    agent: { provider: "codex" as string | null, model: "gpt-5", metadata: { "antigravity-accounts.account": "default" } as Record<string, unknown> },
    setMetadata: async (_patch: Record<string, unknown>) => {},
  };
  let accountsData: { defaultId: string; providers: string[]; entries: Array<{ id: string; label: string; note: string; availability: string; quota: null }> } | undefined = {
    defaultId: "default",
    providers: ["agy-acp"],
    entries: [{ id: "default", label: "System", note: "", availability: "system", quota: null }],
  };
  const sharedAccounts = await import("../plugins/antigravity-accounts/shared/accounts");
  const mod = { exports: {} as Record<string, unknown> };
  const noop = () => null;
  runInNewContext(
    code,
    {
      module: mod,
      exports: mod.exports,
      require(id: string) {
        if (id === "react" || id === "react/jsx-runtime") {
          return {
            jsx: (type: unknown, props: unknown) => ({ type, props }),
            jsxs: (type: unknown, props: unknown) => ({ type, props }),
            Fragment: "Fragment",
            useEffect: (fn: () => void) => {
              fn();
            },
            useRef: (v: unknown) => ({ current: v }),
            useState: (v: unknown) => [v, noop],
          };
        }
        if (id === "react-native") {
          return { Linking: {}, Pressable: "Pressable", Text: "Text", View: "View", useWindowDimensions: () => ({ width: 800, height: 600 }) };
        }
        if (id === "@tanstack/react-query") {
          return { useMutation: () => ({}), useQuery: () => ({}), useQueryClient: () => ({}) };
        }
        if (id === "@getpaseo/plugin/client") {
          return {
            useComposer: () => composerMock,
            useRpc: () => async () => ({}),
            useSettings: () => ({ status: "ready", values: { showQuotaShortcut: false } }),
            useTranslation: () => ({ t: (k: string) => k, locale: "en" }),
          };
        }
        if (id === "@getpaseo/plugin/client/ui") {
          return {
            copyText: async () => {},
            Icon: "Icon",
            ScrollView: "ScrollView",
            Select: "Select",
            SettingsAction: "SettingsAction",
            SettingsCard: "SettingsCard",
            SettingsSection: "SettingsSection",
            SettingsSelect: "SettingsSelect",
            SettingsSwitch: "SettingsSwitch",
            TextInput: "TextInput",
            useToast: () => ({ show: noop, error: noop }),
          };
        }
        if (id === "../shared/accounts") return sharedAccounts;
        if (id === "./quota-windows") return { quotaChoiceLabel: () => "" };
        if (id === "../shared/models") return { supportsVariant: () => true };
        if (id === "./messages") return { messages: {} };
        if (id === "./quotas") {
          return {
            AccountHeader: noop,
            Quotas: noop,
            RefreshButton: noop,
            quotaColor: () => "#000",
            queryKey: () => ["q"],
            selectable: () => true,
            useAccounts: () => ({ data: accountsData }),
            useQuotaPanel: () => ({}),
          };
        }
        if (id === "./ui-kit") {
          return {
            Button: noop,
            Card: noop,
            EmptyState: noop,
            FOOTER: {},
            FooterItem: noop,
            font: {},
            HostBadge: noop,
            IconButton: noop,
            IconTile: noop,
            kit: () => ({ c: {}, tone: () => ({}) }),
            Meter: noop,
            mix: () => "#000",
            mono: () => ({}),
            motion: () => ({}),
            Notice: noop,
            POPOVER: {},
            PanelHeader: noop,
            PopoverShell: noop,
            radius: {},
            Skeleton: noop,
            space: {},
            tabular: {},
          };
        }
        throw new Error(`Unexpected import: ${id}`);
      },
    },
    { filename: accountsFile, timeout: 2_000 },
  );

  const DraftAccount = mod.exports.DraftAccount as (props: { host: { id: string; label: string } }) => unknown;
  const patches: Array<Record<string, unknown>> = [];
  composerMock.setMetadata = async (patch) => {
    patches.push(patch);
  };

  // Switching to codex while draft still holds antigravity-accounts.account clears it
  assert.equal(DraftAccount({ host: { id: "h1", label: "H1" } }), null);
  assert.deepEqual(JSON.parse(JSON.stringify(patches)), [{ "antigravity-accounts.account": null }]);

  // Custom AGY alias preserves metadata and renders Select
  patches.length = 0;
  composerMock = {
    context: "draft",
    agent: { provider: "agy-acp", model: "gemini-4-neon", metadata: { "antigravity-accounts.account": "default" } },
    setMetadata: async (patch) => {
      patches.push(patch);
    },
  };
  const rendered = DraftAccount({ host: { id: "h1", label: "H1" } }) as { type: unknown } | null;
  assert.equal(rendered?.type, "Select");
  assert.deepEqual(patches, []);

  // Before accounts state resolves, do not clear metadata prematurely
  patches.length = 0;
  accountsData = undefined;
  composerMock = {
    context: "draft",
    agent: { provider: "agy-acp", model: "gemini-4-neon", metadata: { "antigravity-accounts.account": "default" } },
    setMetadata: async (patch) => {
      patches.push(patch);
    },
  };
  assert.equal(DraftAccount({ host: { id: "h1", label: "H1" } }), null);
  assert.deepEqual(patches, []);
});

test("index.client excludes non-AGY providers with stale metadata, registers only agy-account via addComposerPill and agy-tasks/agy-subagents via addComposerPillItem, reconciles after alias load, handles workspaceId changes, and guards open-subagents", async () => {
  const indexClientFile = path.join(process.cwd(), "plugins/antigravity-accounts/index.client.tsx");
  const subagentsFile = path.join(process.cwd(), "plugins/antigravity-accounts/client/subagents.tsx");
  const [source, subagentsSource] = await Promise.all([
    readFile(indexClientFile, "utf8"),
    readFile(subagentsFile, "utf8"),
  ]);
  const [{ code }, { code: subagentsCode }] = await Promise.all([
    transform(source, { loader: "tsx", jsx: "automatic", format: "cjs", target: "es2022" }),
    transform(subagentsSource, { loader: "tsx", jsx: "automatic", format: "cjs", target: "es2022" }),
  ]);
  const sharedAccounts = await import("../plugins/antigravity-accounts/shared/accounts");
  const { createRequire } = await import("node:module");
  const realZod = createRequire(path.join(process.cwd(), "plugins/antigravity-accounts/package.json"))("zod");

  const noop = () => null;
  const subMod = { exports: {} as Record<string, unknown> };
  runInNewContext(
    subagentsCode,
    {
      module: subMod,
      exports: subMod.exports,
      Set,
      require(id: string) {
        if (id === "zod") return realZod;
        if (id === "react" || id === "react/jsx-runtime") {
          return {
            jsx: (type: unknown, props: unknown) => ({ type, props }),
            jsxs: (type: unknown, props: unknown) => ({ type, props }),
            Fragment: "Fragment",
            useCallback: (fn: unknown) => fn,
            useEffect: noop,
            useRef: (v: unknown) => ({ current: v }),
            useState: (v: unknown) => [v, noop],
          };
        }
        if (id === "react-native") {
          return { Pressable: "Pressable", ScrollView: "ScrollView", Text: "Text", View: "View", useWindowDimensions: () => ({ width: 800, height: 600 }) };
        }
        if (id === "@tanstack/react-query") return { useQuery: () => ({ data: undefined, refetch: async () => ({}) }) };
        if (id === "@getpaseo/plugin/client") {
          return { useAgent: () => null, useRpc: () => async () => ({}), useTabState: (_t: unknown, _s: unknown, d: unknown) => [d, noop], useTranslation: () => ({ t: (k: string) => k }) };
        }
        if (id === "@getpaseo/plugin/client/ui") {
          return { ComposerPill: "ComposerPill", copyText: async () => {}, Icon: "Icon", Markdown: "Markdown", Modal: Object.assign(() => null, { Content: () => null }), Select: "Select", useToast: () => ({ show: noop, error: noop }) };
        }
        if (id === "../shared/accounts") return sharedAccounts;
        if (id === "../shared/subagents") return {};
        if (id === "./messages") return { messages: {} };
        if (id === "./quotas") return { useAccounts: () => ({ data: undefined }) };
        if (id === "./ui-kit") {
          return { Badge: noop, Button: noop, Card: noop, Divider: noop, Dot: noop, EmptyState: noop, IconButton: noop, Notice: noop, PanelHeader: noop, PopoverShell: noop, SectionTitle: noop, Skeleton: noop, font: {}, kit: () => ({ c: {}, tone: () => ({}) }), mono: () => ({}), motion: () => ({}), radius: {}, space: {}, tabular: {} };
        }
        throw new Error(`Unexpected subagents import: ${id}`);
      },
    },
    { filename: subagentsFile, timeout: 2_000 },
  );

  const MockSubagentComposerPill = Object.assign(() => null, { displayName: "SubagentComposerPill" });
  const MockTaskComposerPill = Object.assign(() => null, { displayName: "TaskComposerPill" });
  const mod = { exports: {} as Record<string, unknown> };
  runInNewContext(
    code,
    {
      module: mod,
      exports: mod.exports,
      AbortController,
      Promise,
      Set,
      Map,
      setTimeout,
      clearTimeout,
      console,
      require(id: string) {
        if (id === "react/jsx-runtime") {
          return { jsx: (type: unknown, props: unknown) => ({ type, props }), jsxs: (type: unknown, props: unknown) => ({ type, props }) };
        }
        if (id === "./client/artifacts/module") return { contributeArtifacts: () => () => {} };
        if (id === "./client/accounts") {
          return { AccountPopover: noop, AccountsScreen: noop, AccountsSettingsScreen: noop, DraftAccount: noop, QuotaShortcut: noop };
        }
        if (id === "./client/subagents") {
          return {
            isManagedAgyAgent: subMod.exports.isManagedAgyAgent,
            notifyAccountsAliasesRecovered: subMod.exports.notifyAccountsAliasesRecovered,
            SubagentComposerPill: MockSubagentComposerPill,
            subagentPanelParams: {},
            SubagentsPanel: noop,
          };
        }
        if (id === "./client/tools") return { contributeTools: () => () => {}, TaskComposerPill: MockTaskComposerPill };
        if (id === "./client/messages") return { messages: { message: (k: string) => k } };
        if (id === "./shared/accounts") return sharedAccounts;
        throw new Error(`Unexpected import: ${id}`);
      },
    },
    { filename: indexClientFile, timeout: 2_000 },
  );

  const contributeClient = mod.exports.default as (client: Record<string, unknown>) => () => void;

  const activePills = new Map<string, { id: string; agentId: string; workspaceId: string }>();
  const pillIdsEverAdded = new Set<string>();
  const declarativePills = new Map<string, { id: string; title: unknown; Component: (props: Record<string, unknown>) => unknown }>();
  const removedDeclarativePills = new Set<string>();
  const commands = new Map<string, { onSelect: (ctx: Record<string, unknown>) => Promise<void> | void }>();
  let subscriber: {
    snapshot: (payload: { entries: Array<{ agent: Record<string, unknown> }>; pageInfo: { nextCursor: string | null } }) => void;
    update: (message: { type: string; payload: Record<string, unknown> }) => void;
  } | null = null;
  let listCalls = 0;
  let failFirstList = true;

  const clientMock = {
    i18n: { locale: "zh-CN", t: (_bundle: unknown, key: string) => `t:${key}` },
    paseo: {
      agents: {
        list: async () => ({
          subscription: {
            subscribe(hooks: NonNullable<typeof subscriber>) {
              subscriber = hooks;
              return () => {};
            },
            release: async () => {},
          },
        }),
      },
    },
    rpc: async (contract: { name: string }) => {
      if (contract.name === "accounts.list") {
        listCalls++;
        if (failFirstList && listCalls === 1) {
          throw new Error("Temporary RPC failure");
        }
        return { providers: ["agy-acp"], entries: [], defaultId: "default", canPrepareLogin: true };
      }
      return {};
    },
    addComposerPill(spec: { id: string; agentId: string; workspaceId: string }) {
      pillIdsEverAdded.add(spec.id);
      const key = `${spec.agentId}:${spec.id}:${spec.workspaceId}`;
      activePills.set(key, { id: spec.id, agentId: spec.agentId, workspaceId: spec.workspaceId });
      return {
        update() {},
        remove() {
          activePills.delete(key);
        },
      };
    },
    addComposerPillItem(spec: { id: string; title: unknown; Component: (props: Record<string, unknown>) => unknown }) {
      declarativePills.set(spec.id, spec);
      return () => {
        removedDeclarativePills.add(spec.id);
      };
    },
    addAgentPanel: () => () => {},
    addCommandCenterItem(item: { id: string; onSelect: (ctx: Record<string, unknown>) => Promise<void> | void }) {
      commands.set(item.id, item);
      return () => {};
    },
    addSettingsScreen: () => () => {},
    addScreen: () => () => {},
    addComposerItem: () => () => {},
    addSidebarFooterItem: () => () => {},
    addSlashCommand: () => () => {},
    openScreen: noop,
  };

  const stop = contributeClient(clientMock);
  const recoveryPulses: number[] = [];
  const unsubscribeRecovery = (
    subMod.exports.subscribeAccountsAliasesRecovered as (fn: (gen: number) => void) => () => void
  )((gen) => recoveryPulses.push(gen));
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  try {
    // Declarative composer pill items register agy-tasks and agy-subagents
    assert.deepEqual([...declarativePills.keys()].sort(), ["agy-subagents", "agy-tasks"]);
    assert.equal(declarativePills.get("agy-tasks")?.Component, MockTaskComposerPill);
    const subagentWrapperEl = declarativePills.get("agy-subagents")?.Component({
      agentId: "a-agy",
      workspaceId: "ws-1",
    }) as { type: unknown; props: Record<string, unknown> };
    assert.equal(subagentWrapperEl.type, MockSubagentComposerPill);
    assert.equal(subagentWrapperEl.props.client, clientMock);

    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(subscriber);

    const pollutedMeta = { "antigravity-accounts.account": "default", "antigravity-accounts.initialRoute": "default" };
    // Degraded startup (accounts.list failed once): codex/grok/claude must STILL be excluded even with stale metadata
    subscriber!.snapshot({
      entries: [
        { agent: { id: "a-agy", provider: "antigravity", workspaceId: "ws-1", metadata: pollutedMeta } },
        { agent: { id: "a-codex", provider: "codex/gpt-5", workspaceId: "ws-1", metadata: pollutedMeta } },
        { agent: { id: "a-grok", provider: "grok", workspaceId: "ws-1", metadata: pollutedMeta } },
        { agent: { id: "a-claude", provider: "claude", workspaceId: "ws-1", metadata: pollutedMeta } },
        { agent: { id: "a-alias", provider: "agy-acp", workspaceId: "ws-1", metadata: {} } },
        { agent: { id: "a-other-custom", provider: "other-acp", workspaceId: "ws-1", metadata: pollutedMeta } },
      ],
      pageInfo: { nextCursor: null },
    });

    const mountedAgents = () => new Set([...activePills.values()].map((p) => p.agentId));
    // Imperative addComposerPill is used ONLY for agy-account (never agy-tasks or agy-subagents)
    assert.deepEqual(pillIdsEverAdded, new Set(["agy-account"]));
    // During degraded startup (before accounts.list retry resolves), only built-in antigravity is mounted;
    // known non-AGY providers and unknown custom providers with stale metadata are strictly excluded
    assert.equal(mountedAgents().has("a-agy"), true);
    assert.equal(mountedAgents().has("a-codex"), false);
    assert.equal(mountedAgents().has("a-grok"), false);
    assert.equal(mountedAgents().has("a-claude"), false);
    assert.equal(mountedAgents().has("a-alias"), false);
    assert.equal(mountedAgents().has("a-other-custom"), false);

    // Wait for snapshot's retry of accounts.list to resolve and reconcileAll() to run
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.deepEqual(mountedAgents(), new Set(["a-agy", "a-alias"]));
    assert.deepEqual(pillIdsEverAdded, new Set(["agy-account"]));
    assert.deepEqual(recoveryPulses, [1]);

    // Changing workspaceId on an existing AGY agent recreates its pills under the new workspaceId
    subscriber!.update({
      type: "agent_update",
      payload: {
        kind: "upsert",
        agent: { id: "a-agy", provider: "antigravity", workspaceId: "ws-2", metadata: {} },
      },
    });
    const agyWorkspaces = new Set([...activePills.values()].filter((p) => p.agentId === "a-agy").map((p) => p.workspaceId));
    assert.deepEqual(agyWorkspaces, new Set(["ws-2"]));
    assert.deepEqual(pillIdsEverAdded, new Set(["agy-account"]));

    // open-subagents blocks non-AGY sessions with localized subagentUnavailable message and opens for AGY aliases
    const openSubagents = commands.get("open-subagents");
    assert.ok(openSubagents);
    const openedPanels: unknown[] = [];
    const workspaceLayout = {
      open(target: unknown, opts: unknown) {
        openedPanels.push({ target, opts });
      },
    };
    await assert.rejects(
      () => Promise.resolve(openSubagents!.onSelect({ agent: { id: "a-codex", provider: "codex" }, workspaceLayout })),
      /t:subagentUnavailable/,
    );
    assert.equal(openedPanels.length, 0);

    await openSubagents!.onSelect({ agent: { id: "a-alias", provider: "agy-acp" }, workspaceLayout });
    assert.deepEqual(JSON.parse(JSON.stringify(openedPanels)), [
      { target: { panelId: "subagents", params: { agentId: "a-alias" } }, opts: { placement: { type: "beside" } } },
    ]);
  } finally {
    unsubscribeRecovery();
    stop();
  }
  assert.deepEqual(removedDeclarativePills, new Set(["agy-tasks", "agy-subagents"]));
});

test("on-demand TaskComposerPill and SubagentComposerPill enforce AGY gating, hide at 0 items with idle polling stop, sync ToolCard updates, and render popovers for PluginComposerPillPopoverProps without context", async () => {
  const subagentsFile = path.join(process.cwd(), "plugins/antigravity-accounts/client/subagents.tsx");
  const toolsFile = path.join(process.cwd(), "plugins/antigravity-accounts/client/tools.tsx");
  const [subagentsSource, toolsSource] = await Promise.all([
    readFile(subagentsFile, "utf8"),
    readFile(toolsFile, "utf8"),
  ]);
  const [{ code: subagentsCode }, { code: toolsCode }] = await Promise.all([
    transform(subagentsSource, { loader: "tsx", jsx: "automatic", format: "cjs", target: "es2022" }),
    transform(toolsSource, { loader: "tsx", jsx: "automatic", format: "cjs", target: "es2022" }),
  ]);

  const sharedAccounts = await import("../plugins/antigravity-accounts/shared/accounts");
  const sharedTools = await import("../plugins/antigravity-accounts/shared/tools");
  const { createRequire } = await import("node:module");
  const realZod = createRequire(path.join(process.cwd(), "plugins/antigravity-accounts/package.json"))("zod");

  const noop = () => null;
  const MockComposerPill = Object.assign(() => null, { displayName: "ComposerPill" });
  const MockIcon = Object.assign(() => null, { displayName: "Icon" });
  const MockButton = Object.assign(() => null, { displayName: "Button" });
  const MockEmptyState = Object.assign(() => null, { displayName: "EmptyState" });
  const MockNotice = Object.assign(() => null, { displayName: "Notice" });
  const MockPopoverShell = Object.assign(() => null, { displayName: "PopoverShell" });
  const MockMeter = Object.assign(() => null, { displayName: "Meter" });

  type AgentStub = {
    id: string;
    provider: string;
    status: "initializing" | "idle" | "running" | "error" | "closed";
    workspaceId: string;
    archivedAt?: string | null;
    metadata: Record<string, unknown>;
  };

  let agentsById: Record<string, AgentStub | null> = {};
  let accountsQueryResult: { data?: { providers?: string[] }; error?: Error | null; isError?: boolean } = {
    data: { providers: ["agy-acp"] },
    error: null,
    isError: false,
  };
  let accountsCalls: Array<{ hostId: string; enabled: boolean }> = [];

  type CapturedQueryCall = {
    queryKey: readonly unknown[];
    enabled: boolean;
    refetchInterval?: (query: { state: { data?: unknown; status?: string; error?: unknown } }) => number | false;
  };
  let queryCalls: CapturedQueryCall[] = [];
  let queryRefetchCounts = new Map<string, number>();
  let queryDataByKey = new Map<string, { data?: unknown; isPending?: boolean; isFetching?: boolean; error?: Error | null }>();
  let invalidatedKeys: Array<readonly unknown[]> = [];
  let setDataCalls: Array<{ key: readonly unknown[]; value: unknown }> = [];

  // Stateful ref bucket per test instance so useEffect running -> idle transitions can be tested across renders
  let refCursor = 0;
  let refStore: Array<{ current: unknown }> = [];
  function resetRenderHooks() {
    refCursor = 0;
    refStore = [];
  }
  function beginRender() {
    refCursor = 0;
  }

  const queryClientMock = {
    getQueryData(key: readonly unknown[]) {
      return queryDataByKey.get(JSON.stringify(key))?.data;
    },
    setQueryData(key: readonly unknown[], value: unknown) {
      setDataCalls.push({ key: [...key], value });
      const prev = queryDataByKey.get(JSON.stringify(key)) ?? {};
      queryDataByKey.set(JSON.stringify(key), { ...prev, data: value, isPending: false, error: null });
    },
    async invalidateQueries(opts: { queryKey: readonly unknown[] }) {
      invalidatedKeys.push([...opts.queryKey]);
    },
  };

  const reactMock = {
    jsx: (type: unknown, props: unknown) => ({ type, props }),
    jsxs: (type: unknown, props: unknown) => ({ type, props }),
    Fragment: "Fragment",
    useCallback: (fn: unknown) => fn,
    useEffect: (fn: () => void) => {
      fn();
    },
    useRef: (initial: unknown) => {
      const idx = refCursor++;
      if (!refStore[idx]) refStore[idx] = { current: initial };
      return refStore[idx];
    },
    useState: (v: unknown) => [typeof v === "function" ? (v as () => unknown)() : v, noop],
  };

  function makeT() {
    return (key: string, params?: Record<string, unknown>) => {
      if (!params) return key;
      return `${key}(${Object.entries(params).map(([k, v]) => `${k}=${v}`).join(",")})`;
    };
  }

  function sharedRequire(id: string): unknown {
    if (id === "zod") return realZod;
    if (id === "react" || id === "react/jsx-runtime") return reactMock;
    if (id === "react-native") {
      return {
        Pressable: "Pressable",
        ScrollView: "ScrollView",
        Text: "Text",
        View: "View",
        useWindowDimensions: () => ({ width: 800, height: 600 }),
      };
    }
    if (id === "@tanstack/react-query") {
      return {
        useQueryClient: () => queryClientMock,
        useQuery: (opts: {
          queryKey: readonly unknown[];
          enabled?: boolean;
          refetchInterval?: CapturedQueryCall["refetchInterval"];
        }) => {
          const enabled = opts.enabled ?? true;
          const keyStr = JSON.stringify(opts.queryKey);
          queryCalls.push({ queryKey: [...opts.queryKey], enabled, refetchInterval: opts.refetchInterval });
          const state = enabled ? (queryDataByKey.get(keyStr) ?? { data: undefined, isPending: true, isFetching: false, error: null }) : { data: undefined, isPending: false, isFetching: false, error: null };
          return {
            data: state.data,
            isPending: state.isPending ?? false,
            isFetching: state.isFetching ?? false,
            error: state.error ?? null,
            refetch: async () => {
              queryRefetchCounts.set(keyStr, (queryRefetchCounts.get(keyStr) ?? 0) + 1);
              return {};
            },
          };
        },
      };
    }
    if (id === "@getpaseo/plugin/client") {
      return {
        useAgent: (agentId: string, selector?: (agent: AgentStub) => unknown) => {
          const entry = agentsById[agentId] ?? null;
          if (!entry) return null;
          return selector ? selector(entry) : entry;
        },
        useRpc: () => async () => ({}),
        useTabState: (_t: unknown, _s: unknown, def: unknown) => [def, noop],
        useTranslation: () => ({ t: makeT() }),
      };
    }
    if (id === "@getpaseo/plugin/client/ui") {
      return {
        ComposerPill: MockComposerPill,
        copyText: async () => {},
        Icon: MockIcon,
        Markdown: "Markdown",
        Modal: Object.assign(() => null, { Content: () => null }),
        Select: "Select",
        useToast: () => ({ show: noop, error: noop }),
      };
    }
    if (id === "../shared/accounts") return sharedAccounts;
    if (id === "../shared/subagents") return {};
    if (id === "../shared/tools") return sharedTools;
    if (id === "../shared/routing") return { routingNote: {}, routingNoteKind: "kit-agy-routing" };
    if (id === "./messages") return { messages: {} };
    if (id === "./quotas") {
      return {
        useAccounts: (hostId: string, enabled = true) => {
          accountsCalls.push({ hostId, enabled });
          return accountsQueryResult;
        },
      };
    }
    if (id === "./ui-kit") {
      return {
        Badge: noop,
        Button: MockButton,
        Card: noop,
        Divider: noop,
        Dot: noop,
        EmptyState: MockEmptyState,
        IconButton: noop,
        Meter: MockMeter,
        Notice: MockNotice,
        PanelHeader: noop,
        PopoverShell: MockPopoverShell,
        SectionTitle: noop,
        Skeleton: noop,
        font: {},
        kit: () => ({ c: { fg: "#111", muted: "#666", faint: "#999", accent: "#06f", lineSoft: "#ddd", raised: "#fff", inset: "#f5f5f5", well: "#eee", bg: "#fff", hover: "#eee", press: "#ddd" }, tone: () => ({ fg: "#06f", soft: "#eef", line: "#06f" }) }),
        mono: () => ({}),
        motion: () => ({}),
        radius: { xs: 4, sm: 6, md: 8 },
        space: { xs: 4, sm: 8, md: 12, lg: 16, xl: 20 },
        tabular: {},
      };
    }
    return undefined;
  }

  const subMod = { exports: {} as Record<string, unknown> };
  runInNewContext(
    subagentsCode,
    {
      module: subMod,
      exports: subMod.exports,
      Set,
      Map,
      Date,
      Math,
      require(id: string) {
        const resolved = sharedRequire(id);
        if (resolved !== undefined) return resolved;
        throw new Error(`Unexpected subagents import: ${id}`);
      },
    },
    { filename: subagentsFile, timeout: 2_000 },
  );

  const toolsMod = { exports: {} as Record<string, unknown> };
  runInNewContext(
    toolsCode,
    {
      module: toolsMod,
      exports: toolsMod.exports,
      Set,
      Map,
      Date,
      Math,
      require(id: string) {
        if (id === "./subagents") return subMod.exports;
        const resolved = sharedRequire(id);
        if (resolved !== undefined) return resolved;
        throw new Error(`Unexpected tools import: ${id}`);
      },
    },
    { filename: toolsFile, timeout: 2_000 },
  );

  const subExports = subMod.exports as {
    subagentsQueryKey: (hostId: string, agentId: string) => readonly unknown[];
    SubagentComposerPill: (props: Record<string, unknown>) => { type: unknown; props: Record<string, unknown> } | null;
    SubagentPopover: (props: Record<string, unknown>) => { type: (p: Record<string, unknown>) => unknown; props: Record<string, unknown> } | null;
  };
  const toolsExports = toolsMod.exports as {
    tasksQueryKey: (hostId: string, agentId: string) => readonly unknown[];
    taskListRefetchInterval: (opts: { agentStatus: string | null | undefined; hasData: boolean; hasError?: boolean }) => number | false;
    TaskComposerPill: (props: Record<string, unknown>) => { type: unknown; props: Record<string, unknown> } | null;
    TaskPopover: (props: Record<string, unknown>) => { type: (p: Record<string, unknown>) => unknown; props: Record<string, unknown> } | null;
    contributeTools: (client: Record<string, unknown>) => () => void;
  };

  function collectTree(node: unknown, out: Array<{ type: unknown; props: Record<string, unknown> }> = []) {
    if (!node) return out;
    if (Array.isArray(node)) {
      for (const child of node) collectTree(child, out);
      return out;
    }
    if (typeof node === "object" && "type" in node && "props" in node) {
      const el = node as { type: unknown; props: Record<string, unknown> };
      out.push(el);
      if (typeof el.type === "function" && el.type !== MockButton && el.type !== MockEmptyState && el.type !== MockNotice && el.type !== MockPopoverShell && el.type !== MockMeter && el.type !== MockComposerPill && el.type !== MockIcon) {
        collectTree((el.type as (p: Record<string, unknown>) => unknown)(el.props), out);
      }
      collectTree(el.props.children, out);
      if (el.props.action) collectTree(el.props.action, out);
    }
    return out;
  }

  const theme = {
    colors: {
      surface0: "#fff",
      foreground: "#111",
      foregroundMuted: "#666",
      accent: "#3b82f6",
      statusSuccess: "#16a34a",
      statusDanger: "#dc2626",
    },
  };
  const host = { id: "host-1", label: "Host" };
  const layout = { compact: false, platform: "web" as const };
  const workspaceClient = {
    workspaceLayout: () => ({ open: noop }),
  };
  const pollutedMeta = { "antigravity-accounts.account": "default", "antigravity-accounts.initialRoute": "default" };

  const sampleSteps = [
    { title: "Read specs", status: "done" as const },
    { title: "Build pills", status: "done" as const },
    { title: "Run tests", status: "in_progress" as const },
  ];
  const sampleSubagentsRunning = [
    {
      conversationId: uuidFor(201),
      parentConversationId: uuidFor(200),
      depth: 1,
      kind: "invoke" as const,
      typeName: "self",
      role: "Codebase Researcher",
      model: "gemini-4-neon",
      status: "running" as const,
      stepCount: 2,
      toolCallCount: 1,
      outputTokens: 120,
      promptPreview: "Inspect code",
      latestActivity: "Reading files",
    },
    {
      conversationId: uuidFor(202),
      parentConversationId: uuidFor(200),
      depth: 1,
      kind: "invoke" as const,
      typeName: "research",
      role: "Spec Auditor",
      model: "gemini-4-neon",
      status: "completed" as const,
      stepCount: 3,
      toolCallCount: 2,
      outputTokens: 250,
      promptPreview: "Audit specs",
      latestActivity: "Looks good",
    },
  ];
  const sampleSubagentsDone = sampleSubagentsRunning.map((entry) => ({ ...entry, status: "completed" as const }));

  agentsById = {
    "a-agy": { id: "a-agy", provider: "antigravity", status: "idle", workspaceId: "ws-1", metadata: {} },
    "a-alias": { id: "a-alias", provider: "agy-acp", status: "idle", workspaceId: "ws-1", metadata: {} },
    "a-codex": { id: "a-codex", provider: "codex/gpt-5", status: "running", workspaceId: "ws-1", metadata: pollutedMeta },
    "a-claude": { id: "a-claude", provider: "claude", status: "idle", workspaceId: "ws-1", metadata: pollutedMeta },
    "a-grok": { id: "a-grok", provider: "grok", status: "idle", workspaceId: "ws-1", metadata: pollutedMeta },
    "a-other": { id: "a-other", provider: "other-acp", status: "idle", workspaceId: "ws-1", metadata: pollutedMeta },
    "a-archived": {
      id: "a-archived",
      provider: "antigravity",
      status: "closed",
      workspaceId: "ws-1",
      archivedAt: "2026-12-17T00:00:00Z",
      metadata: pollutedMeta,
    },
  };

  // 1. Non-AGY, missing, archived, and unknown non-AGY providers return null and keep queries disabled (enabled: false)
  for (const agentId of ["a-codex", "a-claude", "a-grok", "a-other", "a-archived", "a-missing"]) {
    queryDataByKey.set(JSON.stringify(toolsExports.tasksQueryKey(host.id, agentId)), { data: { steps: sampleSteps } });
    queryDataByKey.set(JSON.stringify(subExports.subagentsQueryKey(host.id, agentId)), {
      data: { status: "ready", rootConversationId: "root", items: sampleSubagentsRunning },
    });
    queryCalls = [];
    accountsCalls = [];
    resetRenderHooks();
    const taskEl = toolsExports.TaskComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId, openScreen: noop, openPopover: noop });
    assert.equal(taskEl, null, `TaskComposerPill must hide for ${agentId}`);
    assert.equal(queryCalls[0]?.enabled, false, `TaskComposerPill query must be disabled for ${agentId}`);

    queryCalls = [];
    resetRenderHooks();
    const subEl = subExports.SubagentComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId, openScreen: noop, openPopover: noop, client: workspaceClient });
    assert.equal(subEl, null, `SubagentComposerPill must hide for ${agentId}`);
    assert.equal(queryCalls[0]?.enabled, false, `SubagentComposerPill query must be disabled for ${agentId}`);

    if (agentId === "a-codex" || agentId === "a-claude" || agentId === "a-grok" || agentId === "a-archived" || agentId === "a-missing") {
      assert.equal(accountsCalls.every((c) => c.enabled === false), true, `Known non-AGY/missing/archived ${agentId} should not trigger accounts.list RPC`);
    }
  }

  // While accounts.list is still loading (data undefined, no error), unknown custom provider with polluted metadata stays disabled
  accountsQueryResult = { data: undefined, error: null, isError: false };
  queryCalls = [];
  resetRenderHooks();
  assert.equal(
    toolsExports.TaskComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId: "a-other", openScreen: noop, openPopover: noop }),
    null,
  );
  assert.equal(queryCalls[0]?.enabled, false);

  // F2: When accounts.list fails and exhausts retries, unknown third-party provider with stale metadata MUST remain
  // disabled (0 tasks RPC, 0 subagents RPC), while built-in antigravity remains immediately enabled
  accountsQueryResult = { data: undefined, error: new Error("accounts.list temporarily unavailable"), isError: true };
  queryCalls = [];
  resetRenderHooks();
  assert.equal(
    toolsExports.TaskComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId: "a-other", openScreen: noop, openPopover: noop }),
    null,
  );
  assert.equal(queryCalls[0]?.enabled, false, "unknown non-AGY provider must issue zero tasks RPC on accounts.list failure");
  queryCalls = [];
  resetRenderHooks();
  assert.equal(
    subExports.SubagentComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId: "a-other", openScreen: noop, openPopover: noop, client: workspaceClient }),
    null,
  );
  assert.equal(queryCalls[0]?.enabled, false, "unknown non-AGY provider must issue zero subagents RPC on accounts.list failure");

  // Custom alias stays disabled until accounts.list recovers, while built-in antigravity works immediately
  queryCalls = [];
  resetRenderHooks();
  assert.equal(
    toolsExports.TaskComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId: "a-alias", openScreen: noop, openPopover: noop }),
    null,
  );
  assert.equal(queryCalls[0]?.enabled, false);
  queryCalls = [];
  resetRenderHooks();
  toolsExports.TaskComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId: "a-agy", openScreen: noop, openPopover: noop });
  assert.equal(queryCalls[0]?.enabled, true, "built-in antigravity must remain available when accounts.list fails");
  accountsQueryResult = { data: { providers: ["agy-acp"] }, error: null, isError: false };

  // 2. Managed AGY session (both direct antigravity and custom alias agy-acp): hides on loading, error without data, unavailable/unsupported, and 0 items; stops idle polling
  for (const agentId of ["a-agy", "a-alias"]) {
    // Loading (no data)
    queryDataByKey.set(JSON.stringify(toolsExports.tasksQueryKey(host.id, agentId)), { data: undefined, isPending: true, error: null });
    queryDataByKey.set(JSON.stringify(subExports.subagentsQueryKey(host.id, agentId)), { data: undefined, isPending: true, error: null });
    queryCalls = [];
    resetRenderHooks();
    assert.equal(toolsExports.TaskComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId, openScreen: noop, openPopover: noop }), null);
    assert.equal(queryCalls[0]?.enabled, true);

    queryCalls = [];
    resetRenderHooks();
    assert.equal(subExports.SubagentComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId, openScreen: noop, openPopover: noop, client: workspaceClient }), null);
    assert.equal(queryCalls[0]?.enabled, true);

    // Error without data
    queryDataByKey.set(JSON.stringify(toolsExports.tasksQueryKey(host.id, agentId)), { data: undefined, isPending: false, error: new Error("offline") });
    queryDataByKey.set(JSON.stringify(subExports.subagentsQueryKey(host.id, agentId)), { data: undefined, isPending: false, error: new Error("offline") });
    resetRenderHooks();
    assert.equal(toolsExports.TaskComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId, openScreen: noop, openPopover: noop }), null);
    resetRenderHooks();
    assert.equal(subExports.SubagentComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId, openScreen: noop, openPopover: noop, client: workspaceClient }), null);

    // 0 tasks & 0 subagents: both return null AND both stop polling (refetchInterval === false) when idle
    queryDataByKey.set(JSON.stringify(toolsExports.tasksQueryKey(host.id, agentId)), { data: { steps: [] }, isPending: false, error: null });
    queryDataByKey.set(JSON.stringify(subExports.subagentsQueryKey(host.id, agentId)), {
      data: { status: "ready", rootConversationId: "root", items: [] },
      isPending: false,
      error: null,
    });
    queryCalls = [];
    resetRenderHooks();
    assert.equal(toolsExports.TaskComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId, openScreen: noop, openPopover: noop }), null);
    assert.equal(queryCalls[0]?.refetchInterval?.({ state: { data: { steps: [] }, status: "success", error: null } }), false);

    queryCalls = [];
    resetRenderHooks();
    assert.equal(subExports.SubagentComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId, openScreen: noop, openPopover: noop, client: workspaceClient }), null);
    assert.equal(
      queryCalls[0]?.refetchInterval?.({
        state: { data: { status: "ready", rootConversationId: "root", items: [] }, status: "success", error: null },
      }),
      false,
    );

    // Unavailable / unsupported status hides subagent pill
    for (const status of ["unavailable", "unsupported"] as const) {
      queryDataByKey.set(JSON.stringify(subExports.subagentsQueryKey(host.id, agentId)), {
        data: { status, rootConversationId: null, items: sampleSubagentsRunning },
        isPending: false,
        error: null,
      });
      resetRenderHooks();
      assert.equal(
        subExports.SubagentComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId, openScreen: noop, openPopover: noop, client: workspaceClient }),
        null,
      );
    }
  }

  // Verify taskListRefetchInterval branches directly
  assert.equal(toolsExports.taskListRefetchInterval({ agentStatus: "running", hasData: true, hasError: false }), 4_000);
  assert.equal(toolsExports.taskListRefetchInterval({ agentStatus: "running", hasData: false, hasError: true }), 15_000);
  assert.equal(toolsExports.taskListRefetchInterval({ agentStatus: "idle", hasData: true, hasError: false }), false);
  assert.equal(toolsExports.taskListRefetchInterval({ agentStatus: "closed", hasData: true, hasError: false }), false);

  // 3. running -> idle transition triggers one catch-up refetch for both tasks and subagents, without false refetch on agentId switch
  queryRefetchCounts.clear();
  queryDataByKey.set(JSON.stringify(toolsExports.tasksQueryKey(host.id, "a-agy")), { data: { steps: [] } });
  queryDataByKey.set(JSON.stringify(subExports.subagentsQueryKey(host.id, "a-agy")), {
    data: { status: "ready", rootConversationId: "root", items: [] },
  });
  agentsById["a-agy"]!.status = "running";
  resetRenderHooks();
  beginRender();
  toolsExports.TaskComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId: "a-agy", openScreen: noop, openPopover: noop });
  assert.equal(queryRefetchCounts.get(JSON.stringify(toolsExports.tasksQueryKey(host.id, "a-agy"))) ?? 0, 0);
  agentsById["a-agy"]!.status = "idle";
  beginRender();
  toolsExports.TaskComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId: "a-agy", openScreen: noop, openPopover: noop });
  assert.equal(queryRefetchCounts.get(JSON.stringify(toolsExports.tasksQueryKey(host.id, "a-agy"))), 1);

  queryRefetchCounts.clear();
  agentsById["a-agy"]!.status = "running";
  resetRenderHooks();
  beginRender();
  subExports.SubagentComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId: "a-agy", openScreen: noop, openPopover: noop, client: workspaceClient });
  assert.equal(queryRefetchCounts.get(JSON.stringify(subExports.subagentsQueryKey(host.id, "a-agy"))) ?? 0, 0);
  agentsById["a-agy"]!.status = "idle";
  beginRender();
  subExports.SubagentComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId: "a-agy", openScreen: noop, openPopover: noop, client: workspaceClient });
  assert.equal(queryRefetchCounts.get(JSON.stringify(subExports.subagentsQueryKey(host.id, "a-agy"))), 1);

  // Switching from running a-agy to idle a-alias must NOT spuriously trigger transition refetch on a-alias
  queryRefetchCounts.clear();
  agentsById["a-agy"]!.status = "running";
  agentsById["a-alias"]!.status = "idle";
  resetRenderHooks();
  beginRender();
  subExports.SubagentComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId: "a-agy", openScreen: noop, openPopover: noop, client: workspaceClient });
  beginRender();
  subExports.SubagentComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId: "a-alias", openScreen: noop, openPopover: noop, client: workspaceClient });
  assert.equal(queryRefetchCounts.get(JSON.stringify(subExports.subagentsQueryKey(host.id, "a-alias"))) ?? 0, 0);
  agentsById["a-agy"]!.status = "idle";

  // 4. Non-empty tasks & subagents render ComposerPill and openPopover works with context-free PluginComposerPillPopoverProps
  queryDataByKey.set(JSON.stringify(toolsExports.tasksQueryKey(host.id, "a-agy")), { data: { steps: sampleSteps }, isPending: false, error: null });
  let capturedTaskPopover: ((props: Record<string, unknown>) => unknown) | null = null;
  resetRenderHooks();
  const renderedTaskPill = toolsExports.TaskComposerPill({
    theme,
    host,
    layout,
    workspaceId: "ws-1",
    agentId: "a-agy",
    openScreen: noop,
    openPopover: (Content: (props: Record<string, unknown>) => unknown) => {
      capturedTaskPopover = Content;
    },
  });
  assert.ok(renderedTaskPill);
  assert.equal(renderedTaskPill.type, MockComposerPill);
  assert.equal(renderedTaskPill.props.icon, "ListChecks");
  assert.equal(renderedTaskPill.props.label, "taskCount(done=2,total=3)");
  (renderedTaskPill.props.onPress as () => void)();
  assert.ok(capturedTaskPopover);

  // Paseo 0.21 PluginComposerPillPopoverProps: NO context field, NO report callback
  const pillPopoverProps = {
    theme,
    host,
    layout,
    close: noop,
    openScreen: noop,
    workspaceId: "ws-1",
    agentId: "a-agy",
  };
  resetRenderHooks();
  const taskPopoverEl = capturedTaskPopover!(pillPopoverProps);
  assert.notEqual(taskPopoverEl, null, "TaskPopover must render for PluginComposerPillPopoverProps without context");
  const taskPopoverNodes = collectTree(taskPopoverEl);
  assert.ok(taskPopoverNodes.some((n) => n.type === MockPopoverShell));
  assert.ok(taskPopoverNodes.some((n) => n.type === MockMeter), "TaskPopover must render StepList progress meter");
  assert.equal(
    toolsExports.TaskPopover({ context: "workspace", workspaceId: "ws-1", theme, host, layout, close: noop }),
    null,
    "TaskPopover must still return null for explicit non-agent context",
  );
  let reportedTasks: [number, number] | null = null;
  resetRenderHooks();
  const legacyTaskPopoverEl = toolsExports.TaskPopover({
    context: "agent",
    workspaceId: "ws-1",
    agentId: "a-agy",
    theme,
    host,
    layout,
    close: noop,
    report: (done: number, total: number) => {
      reportedTasks = [done, total];
    },
  });
  assert.notEqual(legacyTaskPopoverEl, null);
  collectTree(legacyTaskPopoverEl);
  assert.deepEqual(reportedTasks, [2, 3]);

  // SubagentComposerPill with running > 0: accent-highlighted GitFork icon & subagentsRunning label
  queryDataByKey.set(JSON.stringify(subExports.subagentsQueryKey(host.id, "a-agy")), {
    data: { status: "ready", rootConversationId: uuidFor(200), items: sampleSubagentsRunning },
    isPending: false,
    error: null,
  });
  let capturedSubPopover: ((props: Record<string, unknown>) => unknown) | null = null;
  resetRenderHooks();
  const runningSubPill = subExports.SubagentComposerPill({
    theme,
    host,
    layout,
    workspaceId: "ws-1",
    agentId: "a-agy",
    openScreen: noop,
    openPopover: (Content: (props: Record<string, unknown>) => unknown) => {
      capturedSubPopover = Content;
    },
    client: workspaceClient,
  });
  assert.ok(runningSubPill);
  assert.equal(runningSubPill.type, MockComposerPill);
  assert.equal(runningSubPill.props.label, "subagentsRunning(running=1,total=2)");
  assert.equal(typeof runningSubPill.props.icon, "function");
  const runningIconEl = (runningSubPill.props.icon as (p: { size: number; color: string }) => { type: unknown; props: Record<string, unknown> })({
    size: 14,
    color: "#888",
  });
  assert.equal(runningIconEl.type, MockIcon);
  assert.equal(runningIconEl.props.name, "GitFork");
  assert.equal(runningIconEl.props.color, theme.colors.accent);
  (runningSubPill.props.onPress as () => void)();
  assert.ok(capturedSubPopover);

  // Open SubagentPopover via captured openPopover callback using context-free PluginComposerPillPopoverProps
  resetRenderHooks();
  const subPopoverEl = capturedSubPopover!(pillPopoverProps);
  assert.notEqual(subPopoverEl, null, "SubagentPopover must render for PluginComposerPillPopoverProps without context");
  const subPopoverNodes = collectTree(subPopoverEl);
  assert.ok(subPopoverNodes.some((n) => n.type === MockPopoverShell));
  assert.deepEqual(
    subPopoverNodes.filter((n) => n.type === MockButton).map((b) => b.props.label),
    ["subagentOpenBeside", "subagentOpenTab", "subagentOpenDrawer"],
  );
  assert.equal(
    subExports.SubagentPopover({ context: "workspace", workspaceId: "ws-1", theme, host, layout, close: noop }),
    null,
    "SubagentPopover must still return null for explicit non-agent context",
  );

  // SubagentComposerPill with running === 0: plain "GitFork" icon & subagentsTotal label
  queryDataByKey.set(JSON.stringify(subExports.subagentsQueryKey(host.id, "a-agy")), {
    data: { status: "ready", rootConversationId: uuidFor(200), items: sampleSubagentsDone },
    isPending: false,
    error: null,
  });
  resetRenderHooks();
  const completedSubPill = subExports.SubagentComposerPill({
    theme,
    host,
    layout,
    workspaceId: "ws-1",
    agentId: "a-agy",
    openScreen: noop,
    openPopover: noop,
    client: workspaceClient,
  });
  assert.ok(completedSubPill);
  assert.equal(completedSubPill.type, MockComposerPill);
  assert.equal(completedSubPill.props.icon, "GitFork");
  assert.equal(completedSubPill.props.label, "subagentsTotal(total=2)");

  // 5. Timeline ToolCard syncs update_steps into tasks cache (without stale regression) and invalidates subagents query on invoke_subagent/manage_subagents/swarm
  let boundToolCard: ((props: Record<string, unknown>) => unknown) | null = null;
  const stopTools = toolsExports.contributeTools({
    workspaceLayout: () => ({ open: noop }),
    addTimelineTransformer: () => () => {},
    addTimelineRenderer: (spec: { kind: string; Component: (props: Record<string, unknown>) => unknown }) => {
      if (spec.kind === sharedTools.toolKind) boundToolCard = spec.Component;
      return () => {};
    },
  });
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  try {
    assert.ok(boundToolCard);
    const renderToolCard = (props: Record<string, unknown>) => {
      const wrapper = boundToolCard!(props) as { type: (p: Record<string, unknown>) => unknown; props: Record<string, unknown> };
      return wrapper.type(wrapper.props);
    };
    const liveAgent = "a-live-sync";
    agentsById[liveAgent] = { id: liveAgent, provider: "antigravity", status: "running", workspaceId: "ws-1", metadata: {} };
    const taskKeyStr = JSON.stringify(toolsExports.tasksQueryKey(host.id, liveAgent));
    queryDataByKey.set(taskKeyStr, { data: { steps: [] } });
    setDataCalls = [];
    invalidatedKeys = [];

    // Before update_steps: TaskComposerPill is hidden (null)
    resetRenderHooks();
    assert.equal(
      toolsExports.TaskComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId: liveAgent, openScreen: noop, openPopover: noop }),
      null,
    );

    // Streaming update_steps immediately populates tasks cache so TaskComposerPill appears
    const tNew = new Date("2026-12-17T12:00:00Z");
    resetRenderHooks();
    renderToolCard({
      theme,
      host,
      layout,
      agentId: liveAgent,
      timestamp: tNew,
      item: { type: "plugin", kind: sharedTools.toolKind, version: 1, data: { name: "update_steps", status: "running", steps: sampleSteps, detail: null } },
    });
    assert.equal(setDataCalls.length, 1);
    assert.deepEqual(setDataCalls[0]?.key, [...toolsExports.tasksQueryKey(host.id, liveAgent)]);
    assert.deepEqual(JSON.parse(JSON.stringify(setDataCalls[0]?.value)), { steps: sampleSteps });
    assert.equal(invalidatedKeys.length, 0);

    // TaskComposerPill immediately renders with updated step count from synced cache
    resetRenderHooks();
    const liveTaskPill = toolsExports.TaskComposerPill({ theme, host, layout, workspaceId: "ws-1", agentId: liveAgent, openScreen: noop, openPopover: noop });
    assert.ok(liveTaskPill);
    assert.equal(liveTaskPill.type, MockComposerPill);
    assert.equal(liveTaskPill.props.label, "taskCount(done=2,total=3)");

    // Completing update_steps invalidates tasks query to reconcile with daemon
    resetRenderHooks();
    renderToolCard({
      theme,
      host,
      layout,
      agentId: liveAgent,
      timestamp: tNew,
      item: { type: "plugin", kind: sharedTools.toolKind, version: 1, data: { name: "update_steps", status: "completed", steps: sampleSteps, detail: null } },
    });
    assert.equal(invalidatedKeys.length, 1);
    assert.deepEqual(invalidatedKeys[0], [...toolsExports.tasksQueryKey(host.id, liveAgent)]);

    // Mounting an older historical update_steps card does not overwrite newer tasks
    setDataCalls = [];
    invalidatedKeys = [];
    resetRenderHooks();
    renderToolCard({
      theme,
      host,
      layout,
      agentId: liveAgent,
      timestamp: new Date("2026-12-17T11:00:00Z"),
      item: {
        type: "plugin",
        kind: sharedTools.toolKind,
        version: 1,
        data: { name: "update_steps", status: "completed", steps: [{ title: "Stale step", status: "pending" }], detail: null },
      },
    });
    assert.equal(setDataCalls.length, 0);
    assert.equal(invalidatedKeys.length, 0);

    // invoke_subagent, manage_subagents, and swarm cards immediately invalidate subagentsQueryKey
    for (const [toolName, kind, action] of [
      ["invoke_subagent", "invoke", "spawn"],
      ["manage_subagents", "manage", "kill"],
      ["swarm", "swarm", "add"],
    ] as const) {
      invalidatedKeys = [];
      resetRenderHooks();
      renderToolCard({
        theme,
        host,
        layout,
        agentId: liveAgent,
        timestamp: new Date("2026-12-17T12:01:00Z"),
        item: {
          type: "plugin",
          kind: sharedTools.toolKind,
          version: 1,
          data: {
            name: toolName,
            status: "completed",
            steps: null,
            detail: "ok",
            subagent: {
              kind,
              action,
              role: "Worker",
              typeName: "self",
              model: "gemini-4-neon",
              prompt: "Run task",
              tasks: [],
              childConversationIds: [uuidFor(201)],
            },
          },
        },
      });
      assert.equal(invalidatedKeys.length, 1, `${toolName} must invalidate subagents query`);
      assert.deepEqual(invalidatedKeys[0], [...subExports.subagentsQueryKey(host.id, liveAgent)]);
    }
  } finally {
    stopTools();
  }
});

test("F1 & F2 regressions: in-flight initial RPC catches up after running->idle and ToolCard events without losing updates, preserves optimistic update_steps against late empty responses, and blocks unknown providers on accounts.list failure", async () => {
  const subagentsFile = path.join(process.cwd(), "plugins/antigravity-accounts/client/subagents.tsx");
  const toolsFile = path.join(process.cwd(), "plugins/antigravity-accounts/client/tools.tsx");
  const [subagentsSource, toolsSource] = await Promise.all([
    readFile(subagentsFile, "utf8"),
    readFile(toolsFile, "utf8"),
  ]);
  const [{ code: subagentsCode }, { code: toolsCode }] = await Promise.all([
    transform(subagentsSource, { loader: "tsx", jsx: "automatic", format: "cjs", target: "es2022" }),
    transform(toolsSource, { loader: "tsx", jsx: "automatic", format: "cjs", target: "es2022" }),
  ]);

  const sharedAccounts = await import("../plugins/antigravity-accounts/shared/accounts");
  const sharedTools = await import("../plugins/antigravity-accounts/shared/tools");
  const { createRequire } = await import("node:module");
  const realZod = createRequire(path.join(process.cwd(), "plugins/antigravity-accounts/package.json"))("zod");

  const noop = () => null;
  const MockComposerPill = Object.assign(() => null, { displayName: "ComposerPill" });
  const MockIcon = Object.assign(() => null, { displayName: "Icon" });

  type AgentStub = {
    id: string;
    provider: string;
    status: "initializing" | "idle" | "running" | "error" | "closed";
    workspaceId: string;
    archivedAt?: string | null;
    metadata: Record<string, unknown>;
  };

  type QueryEntry = {
    data?: unknown;
    isPending: boolean;
    isFetching: boolean;
    dataUpdatedAt: number;
    errorUpdatedAt: number;
    error: Error | null;
    queryFn?: (ctx?: { signal?: AbortSignal }) => Promise<unknown>;
    inFlightPromise?: Promise<unknown>;
  };

  const agentsById: Record<string, AgentStub> = {};
  const queryState = new Map<string, QueryEntry>();
  const refetchCounts = new Map<string, number>();
  const rpcCalls = new Map<string, number>();
  let accountsResult: { data?: { providers?: string[] }; error?: Error | null; isError?: boolean } = {
    data: { providers: ["team-agy"] },
    error: null,
    isError: false,
  };
  let rpcResponder: (contract: { name?: string }, input: { agentId: string }) => Promise<unknown> = async () => ({});

  // Per-component-instance hook storage so multiple mounted hooks can render independently
  const hookBuckets = new Map<string, Array<{ current: unknown }>>();
  let activeBucket = "default";
  let refCursor = 0;
  function beginInstance(bucket: string) {
    activeBucket = bucket;
    refCursor = 0;
  }

  function ensureEntry(keyStr: string): QueryEntry {
    let entry = queryState.get(keyStr);
    if (!entry) {
      entry = {
        data: undefined,
        isPending: true,
        isFetching: false,
        dataUpdatedAt: 0,
        errorUpdatedAt: 0,
        error: null,
      };
      queryState.set(keyStr, entry);
    }
    return entry;
  }

  function startFetch(keyStr: string): Promise<unknown> {
    const entry = ensureEntry(keyStr);
    if (entry.isFetching && entry.inFlightPromise) {
      // Simulate TanStack Query v5 reusing the in-flight promise when data === undefined or cancelRefetch: false
      return entry.inFlightPromise;
    }
    if (!entry.queryFn) return Promise.resolve(entry.data);
    entry.isFetching = true;
    const promise = entry.queryFn({ signal: new AbortController().signal }).then(
      (result) => {
        entry.data = result;
        entry.isPending = false;
        entry.isFetching = false;
        entry.error = null;
        entry.dataUpdatedAt += 1;
        entry.inFlightPromise = undefined;
        return result;
      },
      (err) => {
        entry.isPending = false;
        entry.isFetching = false;
        entry.error = err instanceof Error ? err : new Error(String(err));
        entry.errorUpdatedAt += 1;
        entry.inFlightPromise = undefined;
      },
    );
    entry.inFlightPromise = promise;
    return promise;
  }

  const queryClientMock = {
    getQueryData(key: readonly unknown[]) {
      return queryState.get(JSON.stringify(key))?.data;
    },
    setQueryData(key: readonly unknown[], value: unknown) {
      const entry = ensureEntry(JSON.stringify(key));
      entry.data = value;
      entry.isPending = false;
      entry.error = null;
      entry.dataUpdatedAt += 1;
    },
    async invalidateQueries(opts: { queryKey: readonly unknown[] }) {
      const keyStr = JSON.stringify(opts.queryKey);
      const entry = queryState.get(keyStr);
      if (!entry) return;
      // Simulate TanStack Query v5: if already fetching (especially initial pending fetch), reuse in-flight promise
      if (entry.isFetching) return;
      await startFetch(keyStr);
    },
  };

  const reactMock = {
    jsx: (type: unknown, props: unknown) => ({ type, props }),
    jsxs: (type: unknown, props: unknown) => ({ type, props }),
    Fragment: "Fragment",
    useCallback: (fn: unknown) => fn,
    useEffect: (fn: () => void) => {
      fn();
    },
    useRef: (initial: unknown) => {
      let store = hookBuckets.get(activeBucket);
      if (!store) {
        store = [];
        hookBuckets.set(activeBucket, store);
      }
      const idx = refCursor++;
      if (!store[idx]) store[idx] = { current: initial };
      return store[idx];
    },
    useState: (v: unknown) => [typeof v === "function" ? (v as () => unknown)() : v, noop],
  };

  function sharedRequire(id: string): unknown {
    if (id === "zod") return realZod;
    if (id === "react" || id === "react/jsx-runtime") return reactMock;
    if (id === "react-native") {
      return {
        Pressable: "Pressable",
        ScrollView: "ScrollView",
        Text: "Text",
        View: "View",
        useWindowDimensions: () => ({ width: 800, height: 600 }),
      };
    }
    if (id === "@tanstack/react-query") {
      return {
        useQueryClient: () => queryClientMock,
        useQuery: (opts: {
          queryKey: readonly unknown[];
          queryFn: (ctx?: { signal?: AbortSignal }) => Promise<unknown>;
          enabled?: boolean;
        }) => {
          const enabled = opts.enabled ?? true;
          const keyStr = JSON.stringify(opts.queryKey);
          const entry = ensureEntry(keyStr);
          entry.queryFn = opts.queryFn;
          if (enabled && entry.data === undefined && !entry.isFetching && entry.dataUpdatedAt === 0 && entry.errorUpdatedAt === 0) {
            void startFetch(keyStr);
          }
          return {
            data: enabled ? entry.data : undefined,
            isPending: enabled ? entry.isPending : false,
            isFetching: enabled ? entry.isFetching : false,
            dataUpdatedAt: entry.dataUpdatedAt,
            errorUpdatedAt: entry.errorUpdatedAt,
            error: enabled ? entry.error : null,
            refetch: async () => {
              refetchCounts.set(keyStr, (refetchCounts.get(keyStr) ?? 0) + 1);
              return startFetch(keyStr);
            },
          };
        },
      };
    }
    if (id === "@getpaseo/plugin/client") {
      return {
        useAgent: (agentId: string, selector?: (agent: AgentStub) => unknown) => {
          const entry = agentsById[agentId] ?? null;
          if (!entry) return null;
          return selector ? selector(entry) : entry;
        },
        useRpc: (contract: { name?: string }) => async (input: { agentId: string }) => {
          const callKey = `${contract?.name ?? "rpc"}:${input.agentId}`;
          rpcCalls.set(callKey, (rpcCalls.get(callKey) ?? 0) + 1);
          return rpcResponder(contract, input);
        },
        useTabState: (_t: unknown, _s: unknown, def: unknown) => [def, noop],
        useTranslation: () => ({ t: (k: string) => k }),
      };
    }
    if (id === "@getpaseo/plugin/client/ui") {
      return {
        ComposerPill: MockComposerPill,
        copyText: async () => {},
        Icon: MockIcon,
        Markdown: "Markdown",
        Modal: Object.assign(() => null, { Content: () => null }),
        Select: "Select",
        useToast: () => ({ show: noop, error: noop }),
      };
    }
    if (id === "../shared/accounts") return sharedAccounts;
    if (id === "../shared/subagents") return { listSubagents: { name: "subagents.list" }, readSubagent: { name: "subagents.read" } };
    if (id === "../shared/tools") return sharedTools;
    if (id === "../shared/routing") return { routingNote: {}, routingNoteKind: "kit-agy-routing" };
    if (id === "./messages") return { messages: {} };
    if (id === "./quotas") return { useAccounts: () => accountsResult };
    if (id === "./ui-kit") {
      return {
        Badge: noop, Button: noop, Card: noop, Divider: noop, Dot: noop, EmptyState: noop, IconButton: noop,
        Meter: noop, Notice: noop, PanelHeader: noop, PopoverShell: noop, SectionTitle: noop, Skeleton: noop,
        font: {}, kit: () => ({ c: {}, tone: () => ({}) }), mono: () => ({}), motion: () => ({}),
        radius: { xs: 4, sm: 6, md: 8 }, space: { xs: 4, sm: 8, md: 12, lg: 16, xl: 20 }, tabular: {},
      };
    }
    return undefined;
  }

  const subMod = { exports: {} as Record<string, unknown> };
  runInNewContext(
    subagentsCode,
    {
      module: subMod,
      exports: subMod.exports,
      Set,
      Map,
      Date,
      Math,
      AbortController,
      require(id: string) {
        const resolved = sharedRequire(id);
        if (resolved !== undefined) return resolved;
        throw new Error(`Unexpected subagents import: ${id}`);
      },
    },
    { filename: subagentsFile, timeout: 2_000 },
  );

  const toolsMod = { exports: {} as Record<string, unknown> };
  runInNewContext(
    toolsCode,
    {
      module: toolsMod,
      exports: toolsMod.exports,
      Set,
      Map,
      Date,
      Math,
      AbortController,
      require(id: string) {
        if (id === "./subagents") return subMod.exports;
        const resolved = sharedRequire(id);
        if (resolved !== undefined) return resolved;
        throw new Error(`Unexpected tools import: ${id}`);
      },
    },
    { filename: toolsFile, timeout: 2_000 },
  );

  const subExports = subMod.exports as {
    isManagedAgyAgent: (agent: Record<string, unknown> | null, opts?: { aliases?: readonly string[]; aliasesLoaded?: boolean }) => boolean;
    subagentsQueryKey: (hostId: string, agentId: string) => readonly unknown[];
    SubagentComposerPill: (props: Record<string, unknown>) => { type: unknown; props: Record<string, unknown> } | null;
  };
  const toolsExports = toolsMod.exports as {
    tasksQueryKey: (hostId: string, agentId: string) => readonly unknown[];
    TaskComposerPill: (props: Record<string, unknown>) => { type: unknown; props: Record<string, unknown> } | null;
    contributeTools: (client: Record<string, unknown>) => () => void;
  };

  let boundToolCard: ((props: Record<string, unknown>) => unknown) | null = null;
  const stopTools = toolsExports.contributeTools({
    workspaceLayout: () => ({ open: noop }),
    addTimelineTransformer: () => () => {},
    addTimelineRenderer: (spec: { kind: string; Component: (props: Record<string, unknown>) => unknown }) => {
      if (spec.kind === sharedTools.toolKind) boundToolCard = spec.Component;
      return () => {};
    },
  });

  const host = { id: "host-f1", label: "Host" };
  const theme = { colors: { accent: "#3b82f6", foregroundMuted: "#666", statusSuccess: "#16a34a", statusDanger: "#dc2626" } };
  const layout = { compact: false, platform: "web" as const };
  const baseProps = (agentId: string) => ({ theme, host, layout, workspaceId: "ws-1", agentId, openScreen: noop, openPopover: noop });
  const sampleSteps = [{ title: "Step 1", status: "done" as const }, { title: "Step 2", status: "in_progress" as const }];
  const sampleSub = {
    conversationId: uuidFor(301),
    parentConversationId: uuidFor(300),
    depth: 1,
    kind: "invoke" as const,
    typeName: "self",
    role: "Worker 1",
    model: "gemini-4-neon",
    status: "completed" as const,
    stepCount: 2,
    toolCallCount: 1,
    outputTokens: 50,
    promptPreview: "Check",
    latestActivity: "Done",
  };

  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  try {
    // 1. F1: Initial pending RPCs in-flight when running -> idle fires must catch up once after stale empty replies land
    const idleAgent = "a-inflight-idle";
    agentsById[idleAgent] = { id: idleAgent, provider: "antigravity", status: "running", workspaceId: "ws-1", metadata: {} };
    const firstTask = Promise.withResolvers<{ steps: typeof sampleSteps }>();
    const firstSub = Promise.withResolvers<{ status: string; rootConversationId: string; items: (typeof sampleSub)[] }>();
    let serverTasks = { steps: [] as typeof sampleSteps };
    let serverSubs = { status: "ready", rootConversationId: uuidFor(300), items: [] as (typeof sampleSub)[] };
    let taskCallNo = 0;
    let subCallNo = 0;
    rpcResponder = async (contract) => {
      if (contract?.name === "tools.tasks") {
        taskCallNo += 1;
        return taskCallNo === 1 ? firstTask.promise : serverTasks;
      }
      if (contract?.name === "subagents.list") {
        subCallNo += 1;
        return subCallNo === 1 ? firstSub.promise : serverSubs;
      }
      return {};
    };

    beginInstance("idle-task");
    assert.equal(toolsExports.TaskComposerPill(baseProps(idleAgent)), null);
    beginInstance("idle-sub");
    assert.equal(subExports.SubagentComposerPill(baseProps(idleAgent)), null);
    assert.equal(taskCallNo, 1);
    assert.equal(subCallNo, 1);

    // Server produces records and agent transitions running -> idle while initial RPCs are still in-flight
    serverTasks = { steps: sampleSteps };
    serverSubs = { status: "ready", rootConversationId: uuidFor(300), items: [sampleSub] };
    agentsById[idleAgent]!.status = "idle";
    beginInstance("idle-task");
    toolsExports.TaskComposerPill(baseProps(idleAgent));
    beginInstance("idle-sub");
    subExports.SubagentComposerPill(baseProps(idleAgent));
    assert.equal(taskCallNo, 1, "still in-flight before stale reply resolves");
    assert.equal(subCallNo, 1, "still in-flight before stale reply resolves");

    // Stale empty initial responses resolve; next render with isFetching=false triggers exactly one catch-up refetch each
    firstTask.resolve({ steps: [] });
    firstSub.resolve({ status: "ready", rootConversationId: uuidFor(300), items: [] });
    await flush();

    beginInstance("idle-task");
    toolsExports.TaskComposerPill(baseProps(idleAgent));
    beginInstance("idle-sub");
    subExports.SubagentComposerPill(baseProps(idleAgent));
    await flush();

    assert.equal(taskCallNo, 2, "tasks query must catch up once after stale in-flight response lands");
    assert.equal(subCallNo, 2, "subagents query must catch up once after stale in-flight response lands");
    beginInstance("idle-task");
    assert.notEqual(toolsExports.TaskComposerPill(baseProps(idleAgent)), null);
    beginInstance("idle-sub");
    assert.notEqual(subExports.SubagentComposerPill(baseProps(idleAgent)), null);
    // Settled with matching completedGen === signalGen: no extra RPC on subsequent renders
    assert.equal(taskCallNo, 2);
    assert.equal(subCallNo, 2);

    // 2. F1: In-flight initial subagents RPC when ToolCard renders invoke_subagent / manage_subagents / swarm must catch up once
    for (const toolName of ["invoke_subagent", "manage_subagents", "swarm"] as const) {
      const cardAgent = `a-inflight-${toolName}`;
      agentsById[cardAgent] = { id: cardAgent, provider: "team-agy", status: "idle", workspaceId: "ws-1", metadata: {} };
      const pendingSub = Promise.withResolvers<{ status: string; rootConversationId: string; items: (typeof sampleSub)[] }>();
      let calls = 0;
      rpcResponder = async (contract) => {
        if (contract?.name === "subagents.list") {
          calls += 1;
          return calls === 1
            ? pendingSub.promise
            : { status: "ready", rootConversationId: uuidFor(300), items: [sampleSub] };
        }
        return { steps: [] };
      };

      beginInstance(`sub-pill-${toolName}`);
      assert.equal(subExports.SubagentComposerPill(baseProps(cardAgent)), null);
      assert.equal(calls, 1);

      beginInstance(`card-${toolName}`);
      const wrapper = boundToolCard!({
        theme,
        host,
        layout,
        agentId: cardAgent,
        timestamp: new Date("2026-12-17T12:10:00Z"),
        item: {
          type: "plugin",
          kind: sharedTools.toolKind,
          version: 1,
          data: {
            name: toolName,
            status: "completed",
            steps: null,
            detail: "ok",
            subagent: {
              kind: toolName === "swarm" ? "swarm" : toolName === "manage_subagents" ? "manage" : "invoke",
              action: toolName === "swarm" ? "add" : toolName === "manage_subagents" ? "check" : "spawn",
              role: "Worker 1",
              typeName: "self",
              model: "gemini-4-neon",
              prompt: "Run",
              tasks: [],
              childConversationIds: [sampleSub.conversationId],
            },
          },
        },
      }) as { type: (p: Record<string, unknown>) => unknown; props: Record<string, unknown> };
      wrapper.type(wrapper.props);
      assert.equal(calls, 1, `${toolName} during in-flight fetch initially reuses promise`);

      pendingSub.resolve({ status: "ready", rootConversationId: uuidFor(300), items: [] });
      await flush();

      // Re-render two observers for the same session after stale empty reply lands: only one catch-up refetch fires
      beginInstance(`sub-pill-${toolName}`);
      subExports.SubagentComposerPill(baseProps(cardAgent));
      beginInstance(`sub-pill-dup-${toolName}`);
      subExports.SubagentComposerPill(baseProps(cardAgent));
      await flush();

      assert.equal(calls, 2, `${toolName} must trigger exactly one catch-up refetch after stale empty reply lands`);
      beginInstance(`sub-pill-${toolName}`);
      assert.notEqual(subExports.SubagentComposerPill(baseProps(cardAgent)), null);
    }

    // 3. F1: Late empty tasks response arriving after streaming update_steps ToolCard must not clobber optimistic steps,
    //    and completed update_steps during an in-flight fetch must still reconcile with server after settlement
    const stepsAgent = "a-inflight-steps";
    agentsById[stepsAgent] = { id: stepsAgent, provider: "antigravity", status: "idle", workspaceId: "ws-1", metadata: {} };
    const lateEmptyTasks = Promise.withResolvers<{ steps: typeof sampleSteps }>();
    let stepCalls = 0;
    rpcResponder = async (contract) => {
      if (contract?.name === "tools.tasks") {
        stepCalls += 1;
        return stepCalls === 1 ? lateEmptyTasks.promise : { steps: sampleSteps };
      }
      return { status: "ready", rootConversationId: uuidFor(300), items: [] };
    };

    beginInstance("steps-pill");
    assert.equal(toolsExports.TaskComposerPill(baseProps(stepsAgent)), null);
    assert.equal(stepCalls, 1);

    // Streaming update_steps writes optimistic steps while first RPC is still in-flight
    beginInstance("steps-card");
    const runWrapper = boundToolCard!({
      theme,
      host,
      layout,
      agentId: stepsAgent,
      timestamp: new Date("2026-12-17T12:20:00Z"),
      item: {
        type: "plugin",
        kind: sharedTools.toolKind,
        version: 1,
        data: { name: "update_steps", status: "running", steps: sampleSteps, detail: null },
      },
    }) as { type: (p: Record<string, unknown>) => unknown; props: Record<string, unknown> };
    runWrapper.type(runWrapper.props);

    // Late empty snapshot arrives from the earlier in-flight RPC: optimistic steps MUST survive
    lateEmptyTasks.resolve({ steps: [] });
    await flush();
    assert.deepEqual(
      JSON.parse(JSON.stringify(queryClientMock.getQueryData(toolsExports.tasksQueryKey(host.id, stepsAgent)))),
      { steps: sampleSteps },
      "late empty RPC response must not overwrite newer update_steps snapshot",
    );
    assert.equal(stepCalls, 1, "streaming running update_steps should not trigger extra RPC");

    // 4. F1 zero-overhead check: when no signal occurred during initial in-flight fetch, empty reply triggers zero extra RPCs
    const quietAgent = "a-inflight-quiet";
    agentsById[quietAgent] = { id: quietAgent, provider: "antigravity", status: "idle", workspaceId: "ws-1", metadata: {} };
    const quietTask = Promise.withResolvers<{ steps: typeof sampleSteps }>();
    const quietSub = Promise.withResolvers<{ status: string; rootConversationId: string; items: (typeof sampleSub)[] }>();
    let quietTaskCalls = 0;
    let quietSubCalls = 0;
    rpcResponder = async (contract) => {
      if (contract?.name === "tools.tasks") {
        quietTaskCalls += 1;
        return quietTask.promise;
      }
      if (contract?.name === "subagents.list") {
        quietSubCalls += 1;
        return quietSub.promise;
      }
      return {};
    };
    beginInstance("quiet-task");
    toolsExports.TaskComposerPill(baseProps(quietAgent));
    beginInstance("quiet-sub");
    subExports.SubagentComposerPill(baseProps(quietAgent));
    quietTask.resolve({ steps: [] });
    quietSub.resolve({ status: "ready", rootConversationId: uuidFor(300), items: [] });
    await flush();
    beginInstance("quiet-task");
    assert.equal(toolsExports.TaskComposerPill(baseProps(quietAgent)), null);
    beginInstance("quiet-sub");
    assert.equal(subExports.SubagentComposerPill(baseProps(quietAgent)), null);
    assert.equal(quietTaskCalls, 1);
    assert.equal(quietSubCalls, 1);

    // 5. F2 strict whitelist unit check on isManagedAgyAgent + zero RPC when accounts.list fails for unknown provider
    const unknownAgent = "a-unknown-fail";
    const staleMeta = { "antigravity-accounts.account": "default", "antigravity-accounts.initialRoute": "default" };
    assert.equal(subExports.isManagedAgyAgent({ provider: "other-acp", metadata: staleMeta }, { aliases: [], aliasesLoaded: false }), false);
    assert.equal(subExports.isManagedAgyAgent({ provider: "antigravity", metadata: {} }, { aliases: [], aliasesLoaded: false }), true);
    assert.equal(subExports.isManagedAgyAgent({ provider: "team-agy", metadata: staleMeta }, { aliases: ["team-agy"], aliasesLoaded: false }), false);
    assert.equal(subExports.isManagedAgyAgent({ provider: "team-agy", metadata: {} }, { aliases: ["team-agy"], aliasesLoaded: true }), true);

    accountsResult = { data: undefined, error: new Error("accounts.list offline"), isError: true };
    agentsById[unknownAgent] = { id: unknownAgent, provider: "other-acp", status: "idle", workspaceId: "ws-1", metadata: staleMeta };
    rpcCalls.clear();
    beginInstance("unknown-task");
    assert.equal(toolsExports.TaskComposerPill(baseProps(unknownAgent)), null);
    beginInstance("unknown-sub");
    assert.equal(subExports.SubagentComposerPill(baseProps(unknownAgent)), null);
    assert.equal(rpcCalls.get(`tools.tasks:${unknownAgent}`) ?? 0, 0);
    assert.equal(rpcCalls.get(`subagents.list:${unknownAgent}`) ?? 0, 0);
  } finally {
    stopTools();
  }
});

test("C3 diagnostic regressions: alias recovery pulse & error self-healing timer in useManagedAgyAgent, and non-AGY ToolCard isolation", async () => {
  const subagentsFile = path.join(process.cwd(), "plugins/antigravity-accounts/client/subagents.tsx");
  const toolsFile = path.join(process.cwd(), "plugins/antigravity-accounts/client/tools.tsx");
  const [subagentsSource, toolsSource] = await Promise.all([
    readFile(subagentsFile, "utf8"),
    readFile(toolsFile, "utf8"),
  ]);
  const [{ code: subagentsCode }, { code: toolsCode }] = await Promise.all([
    transform(subagentsSource, { loader: "tsx", jsx: "automatic", format: "cjs", target: "es2022" }),
    transform(toolsSource, { loader: "tsx", jsx: "automatic", format: "cjs", target: "es2022" }),
  ]);

  const sharedAccounts = await import("../plugins/antigravity-accounts/shared/accounts");
  const sharedTools = await import("../plugins/antigravity-accounts/shared/tools");
  const { createRequire } = await import("node:module");
  const realZod = createRequire(path.join(process.cwd(), "plugins/antigravity-accounts/package.json"))("zod");

  const noop = () => null;
  const MockButton = Object.assign(() => null, { displayName: "Button" });
  const MockIcon = Object.assign(() => null, { displayName: "Icon" });
  const MockComposerPill = Object.assign(() => null, { displayName: "ComposerPill" });

  // Fake timer registry to deterministically verify 10_000ms self-healing timer scheduling and cancellation
  let nextTimerId = 1;
  const scheduledTimers = new Map<number, { fn: () => void; delay: number; cleared: boolean }>();
  const fakeSetTimeout = (fn: () => void, delay: number) => {
    const id = nextTimerId++;
    scheduledTimers.set(id, { fn, delay, cleared: false });
    return id;
  };
  const fakeClearTimeout = (id: number) => {
    const entry = scheduledTimers.get(id);
    if (entry) entry.cleared = true;
  };

  type EffectSlot = { deps?: readonly unknown[]; cleanup?: (() => void) | void };
  type HookState = {
    refs: Array<{ current: unknown }>;
    effects: EffectSlot[];
  };
  const instances = new Map<string, HookState>();
  let activeInstance = "default";
  let refIdx = 0;
  let effectIdx = 0;

  function beginInstance(name: string) {
    activeInstance = name;
    refIdx = 0;
    effectIdx = 0;
    if (!instances.has(name)) instances.set(name, { refs: [], effects: [] });
  }
  function unmountInstance(name: string) {
    const state = instances.get(name);
    if (!state) return;
    for (const slot of state.effects) {
      if (typeof slot.cleanup === "function") slot.cleanup();
      slot.cleanup = undefined;
    }
    instances.delete(name);
  }
  function depsChanged(prev?: readonly unknown[], next?: readonly unknown[]): boolean {
    if (!prev || !next || prev.length !== next.length) return true;
    for (let i = 0; i < next.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  }

  type AgentStub = {
    id: string;
    provider: string;
    status: "initializing" | "idle" | "running" | "error" | "closed";
    workspaceId: string;
    archivedAt?: string | null;
    metadata: Record<string, unknown>;
  };
  const agentsById: Record<string, AgentStub> = {};

  let accountsRefetchCalls: Array<unknown> = [];
  let accountsState: {
    data?: { providers?: string[] };
    error: Error | null;
    isError: boolean;
    isFetching: boolean;
    dataUpdatedAt: number;
    errorUpdatedAt: number;
    refetch: (opts?: unknown) => Promise<unknown>;
  } = {
    data: undefined,
    error: new Error("accounts.list outage"),
    isError: true,
    isFetching: false,
    dataUpdatedAt: 0,
    errorUpdatedAt: 1,
    refetch: async (opts?: unknown) => {
      accountsRefetchCalls.push(opts);
      return {};
    },
  };

  const setDataCalls: Array<{ key: readonly unknown[]; value: unknown }> = [];
  const invalidatedKeys: Array<readonly unknown[]> = [];
  const enabledQueries: Array<{ queryKey: readonly unknown[]; enabled: boolean }> = [];
  const rpcCalls: Array<{ name: string; agentId: string }> = [];

  const queryClientMock = {
    getQueryData: () => undefined,
    setQueryData(key: readonly unknown[], value: unknown) {
      setDataCalls.push({ key: [...key], value });
    },
    async invalidateQueries(opts: { queryKey: readonly unknown[] }) {
      invalidatedKeys.push([...opts.queryKey]);
    },
  };

  const reactMock = {
    jsx: (type: unknown, props: unknown) => ({ type, props }),
    jsxs: (type: unknown, props: unknown) => ({ type, props }),
    Fragment: "Fragment",
    useCallback: (fn: unknown) => fn,
    useEffect: (fn: () => (() => void) | void, deps?: readonly unknown[]) => {
      const state = instances.get(activeInstance)!;
      const idx = effectIdx++;
      const prev = state.effects[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        if (typeof prev?.cleanup === "function") prev.cleanup();
        const cleanup = fn();
        state.effects[idx] = { deps, cleanup };
      }
    },
    useRef: (initial: unknown) => {
      const state = instances.get(activeInstance)!;
      const idx = refIdx++;
      if (!state.refs[idx]) state.refs[idx] = { current: initial };
      return state.refs[idx];
    },
    useState: (v: unknown) => [typeof v === "function" ? (v as () => unknown)() : v, noop],
  };

  function sharedRequire(id: string): unknown {
    if (id === "zod") return realZod;
    if (id === "react" || id === "react/jsx-runtime") return reactMock;
    if (id === "react-native") {
      return {
        Pressable: "Pressable",
        ScrollView: "ScrollView",
        Text: "Text",
        View: "View",
        useWindowDimensions: () => ({ width: 800, height: 600 }),
      };
    }
    if (id === "@tanstack/react-query") {
      return {
        useQueryClient: () => queryClientMock,
        useQuery: (opts: { queryKey: readonly unknown[]; queryFn?: () => Promise<unknown>; enabled?: boolean }) => {
          const enabled = opts.enabled ?? true;
          enabledQueries.push({ queryKey: [...opts.queryKey], enabled });
          if (enabled && typeof opts.queryFn === "function") {
            void opts.queryFn();
          }
          return {
            data: undefined,
            isPending: false,
            isFetching: false,
            dataUpdatedAt: 0,
            errorUpdatedAt: 0,
            error: null,
            refetch: async () => ({}),
          };
        },
      };
    }
    if (id === "@getpaseo/plugin/client") {
      return {
        useAgent: (agentId: string, selector?: (agent: AgentStub) => unknown) => {
          const entry = agentsById[agentId] ?? null;
          if (!entry) return null;
          return selector ? selector(entry) : entry;
        },
        useRpc: (contract: { name?: string }) => async (input: { agentId: string }) => {
          rpcCalls.push({ name: contract?.name ?? "unknown", agentId: input.agentId });
          return { status: "ready", rootConversationId: null, items: [] };
        },
        useTabState: (_t: unknown, _s: unknown, def: unknown) => [def, noop],
        useTranslation: () => ({ t: (k: string) => k }),
      };
    }
    if (id === "@getpaseo/plugin/client/ui") {
      return {
        ComposerPill: MockComposerPill,
        copyText: async () => {},
        Icon: MockIcon,
        Markdown: "Markdown",
        Modal: Object.assign(() => null, { Content: () => null }),
        Select: "Select",
        useToast: () => ({ show: noop, error: noop }),
      };
    }
    if (id === "../shared/accounts") return sharedAccounts;
    if (id === "../shared/subagents") return { listSubagents: { name: "subagents.list" }, readSubagent: { name: "subagents.read" } };
    if (id === "../shared/tools") return sharedTools;
    if (id === "../shared/routing") return { routingNote: {}, routingNoteKind: "kit-agy-routing" };
    if (id === "./messages") return { messages: {} };
    if (id === "./quotas") return { useAccounts: () => accountsState };
    if (id === "./ui-kit") {
      return {
        Badge: noop,
        Button: MockButton,
        Card: noop,
        Divider: noop,
        Dot: noop,
        EmptyState: noop,
        IconButton: noop,
        Meter: noop,
        Notice: noop,
        PanelHeader: noop,
        PopoverShell: noop,
        SectionTitle: noop,
        Skeleton: noop,
        font: {},
        kit: () => ({
          c: { fg: "#111", muted: "#666", faint: "#999", accent: "#06f", lineSoft: "#ddd", raised: "#fff", inset: "#f5f5f5", well: "#eee", bg: "#fff", hover: "#eee", press: "#ddd" },
          tone: () => ({ fg: "#06f", soft: "#eef", line: "#06f" }),
        }),
        mono: () => ({}),
        motion: () => ({}),
        radius: { xs: 4, sm: 6, md: 8 },
        space: { xs: 4, sm: 8, md: 12, lg: 16, xl: 20 },
        tabular: {},
      };
    }
    return undefined;
  }

  const subMod = { exports: {} as Record<string, unknown> };
  runInNewContext(
    subagentsCode,
    {
      module: subMod,
      exports: subMod.exports,
      Set,
      Map,
      Date,
      Math,
      setTimeout: fakeSetTimeout,
      clearTimeout: fakeClearTimeout,
      require(id: string) {
        const resolved = sharedRequire(id);
        if (resolved !== undefined) return resolved;
        throw new Error(`Unexpected subagents import: ${id}`);
      },
    },
    { filename: subagentsFile, timeout: 2_000 },
  );

  const toolsMod = { exports: {} as Record<string, unknown> };
  runInNewContext(
    toolsCode,
    {
      module: toolsMod,
      exports: toolsMod.exports,
      Set,
      Map,
      Date,
      Math,
      setTimeout: fakeSetTimeout,
      clearTimeout: fakeClearTimeout,
      require(id: string) {
        if (id === "./subagents") return subMod.exports;
        const resolved = sharedRequire(id);
        if (resolved !== undefined) return resolved;
        throw new Error(`Unexpected tools import: ${id}`);
      },
    },
    { filename: toolsFile, timeout: 2_000 },
  );

  const subExports = subMod.exports as {
    notifyAccountsAliasesRecovered: () => number;
    useManagedAgyAgent: (hostId: string, agentId: string) => { managed: boolean; status: string | null | undefined };
    subagentsQueryKey: (hostId: string, agentId: string) => readonly unknown[];
  };
  const toolsExports = toolsMod.exports as {
    tasksQueryKey: (hostId: string, agentId: string) => readonly unknown[];
    contributeTools: (client: Record<string, unknown>) => () => void;
  };

  // 1. Recovery pulse triggers immediate refetch when error-exhausted (isFetching === false) and cancels 10_000ms timer on recovery
  agentsById["a-alias"] = { id: "a-alias", provider: "team-agy", status: "idle", workspaceId: "ws-1", metadata: {} };
  beginInstance("alias-hook-1");
  assert.equal(subExports.useManagedAgyAgent("h1", "a-alias").managed, false);
  const activeTimers = () => [...scheduledTimers.values()].filter((entry) => !entry.cleared);
  assert.equal(activeTimers().length, 1);
  assert.equal(activeTimers()[0]?.delay, 10_000);

  // Registration layer recovers -> recovery pulse fires -> immediate deduplicated refetch
  accountsRefetchCalls = [];
  subExports.notifyAccountsAliasesRecovered();
  assert.equal(accountsRefetchCalls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(accountsRefetchCalls[0])), { cancelRefetch: false });

  // After accounts.list succeeds, managed flips true, 10s fallback timer is cleared, and further pulses do not refetch
  accountsState = {
    ...accountsState,
    data: { providers: ["team-agy"] },
    error: null,
    isError: false,
    isFetching: false,
    dataUpdatedAt: 2,
  };
  beginInstance("alias-hook-1");
  assert.equal(subExports.useManagedAgyAgent("h1", "a-alias").managed, true);
  assert.equal(activeTimers().length, 0);
  accountsRefetchCalls = [];
  subExports.notifyAccountsAliasesRecovered();
  assert.equal(accountsRefetchCalls.length, 0);
  unmountInstance("alias-hook-1");

  // 2. Pulse arriving while accountsQuery is in-flight defers and executes one catch-up refetch once isFetching ends without data,
  //    and 10_000ms error self-healing timer fires independently when no pulse arrives and cleans up on unmount
  scheduledTimers.clear();
  accountsRefetchCalls = [];
  accountsState = {
    ...accountsState,
    data: undefined,
    error: null,
    isError: false,
    isFetching: true,
    dataUpdatedAt: 0,
    errorUpdatedAt: 0,
  };
  beginInstance("alias-hook-2");
  assert.equal(subExports.useManagedAgyAgent("h1", "a-alias").managed, false);
  assert.equal(activeTimers().length, 0);
  subExports.notifyAccountsAliasesRecovered();
  assert.equal(accountsRefetchCalls.length, 0, "must wait for in-flight accountsQuery before catching up");

  // In-flight request finishes in error state: catch-up effect immediately triggers one refetch and arms 10s fallback timer
  accountsState = {
    ...accountsState,
    data: undefined,
    error: new Error("late failure"),
    isError: true,
    isFetching: false,
    errorUpdatedAt: 3,
  };
  beginInstance("alias-hook-2");
  subExports.useManagedAgyAgent("h1", "a-alias");
  assert.equal(accountsRefetchCalls.length, 1);
  assert.equal(activeTimers().length, 1);
  assert.equal(activeTimers()[0]?.delay, 10_000);

  // Triggering the 10_000ms self-healing timer calls refetch({ cancelRefetch: false })
  activeTimers()[0]!.fn();
  assert.equal(accountsRefetchCalls.length, 2);
  unmountInstance("alias-hook-2");
  assert.equal(activeTimers().length, 0, "unmount must clear pending self-healing timer");

  // 3. Timeline ToolCard non-AGY isolation (codex, other-acp online, other-acp offline with stale metadata)
  let boundToolCard: ((props: Record<string, unknown>) => unknown) | null = null;
  const stopTools = toolsExports.contributeTools({
    workspaceLayout: () => ({ open: noop }),
    addTimelineTransformer: () => () => {},
    addTimelineRenderer: (spec: { kind: string; Component: (props: Record<string, unknown>) => unknown }) => {
      if (spec.kind === sharedTools.toolKind) boundToolCard = spec.Component;
      return () => {};
    },
  });

  function renderSubtree(node: unknown, instancePrefix: string, buttons: Array<Record<string, unknown>> = [], idx = { n: 0 }) {
    if (!node) return buttons;
    if (Array.isArray(node)) {
      for (const item of node) renderSubtree(item, instancePrefix, buttons, idx);
      return buttons;
    }
    if (typeof node === "object" && "type" in node && "props" in node) {
      const el = node as { type: unknown; props: Record<string, unknown> };
      if (el.type === MockButton) {
        buttons.push(el.props);
      } else if (typeof el.type === "function" && el.type !== MockIcon && el.type !== MockComposerPill) {
        beginInstance(`${instancePrefix}#${idx.n++}`);
        renderSubtree((el.type as (p: Record<string, unknown>) => unknown)(el.props), instancePrefix, buttons, idx);
      }
      renderSubtree(el.props.children, instancePrefix, buttons, idx);
    }
    return buttons;
  }

  const theme = { colors: { accent: "#3b82f6", foregroundMuted: "#666", statusSuccess: "#16a34a", statusDanger: "#dc2626" } };
  const host = { id: "h1", label: "Host" };
  const layout = { compact: false, platform: "android" as const };
  const staleMeta = { "antigravity-accounts.account": "default", "antigravity-accounts.initialRoute": "default" };
  const sampleSteps = [{ title: "Step 1", status: "done" as const }];

  try {
    assert.ok(boundToolCard);
    const scenarios = [
      { id: "a-codex-tl", provider: "codex", offline: false },
      { id: "a-other-on-tl", provider: "other-acp", offline: false },
      { id: "a-other-off-tl", provider: "other-acp", offline: true },
    ] as const;

    for (const sc of scenarios) {
      agentsById[sc.id] = { id: sc.id, provider: sc.provider, status: "idle", workspaceId: "ws-1", metadata: staleMeta };
      accountsState = sc.offline
        ? { ...accountsState, data: undefined, error: new Error("offline"), isError: true, isFetching: false, errorUpdatedAt: 10 }
        : { ...accountsState, data: { providers: ["team-agy"] }, error: null, isError: false, isFetching: false, dataUpdatedAt: 10 };

      for (const toolData of [
        {
          name: "invoke_subagent",
          status: "completed",
          steps: null,
          detail: "ok",
          subagent: { kind: "invoke", action: "spawn", role: "Reviewer", typeName: "self", model: null, prompt: "Go", tasks: [], childConversationIds: [uuidFor(401)] },
        },
        {
          name: "swarm",
          status: "completed",
          steps: null,
          detail: "ok",
          subagent: { kind: "swarm", action: "add", role: "Reviewer", typeName: "swarm", model: null, prompt: "Go", tasks: [], childConversationIds: [uuidFor(402)] },
        },
        {
          name: "manage_subagents",
          status: "completed",
          steps: null,
          detail: "ok",
          subagent: { kind: "manage", action: "list", role: null, typeName: null, model: null, prompt: null, tasks: [], childConversationIds: [uuidFor(403)] },
        },
        {
          name: "update_steps",
          status: "completed",
          steps: sampleSteps,
          detail: null,
        },
      ]) {
        setDataCalls.length = 0;
        invalidatedKeys.length = 0;
        enabledQueries.length = 0;
        rpcCalls.length = 0;
        const instKey = `non-agy-${sc.id}-${toolData.name}`;
        const wrapper = boundToolCard!({
          theme,
          host,
          layout,
          agentId: sc.id,
          timestamp: new Date("2026-12-17T13:00:00Z"),
          item: { type: "plugin", kind: sharedTools.toolKind, version: 1, data: toolData },
        });
        const buttons = renderSubtree(wrapper, instKey);
        assert.equal(rpcCalls.length, 0, `${sc.provider} (${sc.offline ? "offline" : "online"}) ${toolData.name} must issue 0 RPCs`);
        assert.equal(setDataCalls.length, 0, `${sc.provider} ${toolData.name} must not write tasks cache`);
        assert.equal(invalidatedKeys.length, 0, `${sc.provider} ${toolData.name} must not invalidate queries`);
        assert.equal(enabledQueries.filter((q) => q.enabled).length, 0, `${sc.provider} ${toolData.name} must not mount enabled subagent queries`);
        assert.equal(buttons.length, 0, `${sc.provider} ${toolData.name} must not expose subagent trace inspector buttons`);
        for (const key of [...instances.keys()].filter((k) => k.startsWith(instKey))) unmountInstance(key);
      }
    }

    // Custom AGY alias ToolCard: silent while accounts.list is pending, then syncs & mounts SubagentSpawnCard once managed flips true
    const aliasCardAgent = "a-alias-deferred-card";
    agentsById[aliasCardAgent] = { id: aliasCardAgent, provider: "team-agy", status: "idle", workspaceId: "ws-1", metadata: {} };
    accountsState = { ...accountsState, data: undefined, error: null, isError: false, isFetching: true, dataUpdatedAt: 0 };
    setDataCalls.length = 0;
    invalidatedKeys.length = 0;
    rpcCalls.length = 0;
    const spawnCardProps = {
      theme,
      host,
      layout,
      agentId: aliasCardAgent,
      timestamp: new Date("2026-12-17T13:05:00Z"),
      item: {
        type: "plugin",
        kind: sharedTools.toolKind,
        version: 1,
        data: {
          name: "invoke_subagent",
          status: "completed",
          steps: null,
          detail: "ok",
          subagent: { kind: "invoke", action: "spawn", role: "Worker", typeName: "self", model: null, prompt: "Go", tasks: [], childConversationIds: [uuidFor(404)] },
        },
      },
    };
    const pendingButtons = renderSubtree(boundToolCard!(spawnCardProps), "alias-spawn-card");
    assert.equal(rpcCalls.length, 0);
    assert.equal(invalidatedKeys.length, 0);
    assert.equal(pendingButtons.length, 0);

    // Once accounts.list confirms team-agy, re-rendering the same ToolCard invalidates subagents query and mounts SubagentSpawnCard
    accountsState = { ...accountsState, data: { providers: ["team-agy"] }, error: null, isError: false, isFetching: false, dataUpdatedAt: 11 };
    const readyButtons = renderSubtree(boundToolCard!(spawnCardProps), "alias-spawn-card");
    assert.equal(invalidatedKeys.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(invalidatedKeys[0])), [...subExports.subagentsQueryKey(host.id, aliasCardAgent)]);
    assert.equal(rpcCalls.filter((c) => c.name === "subagents.list").length, 1);
    assert.ok(readyButtons.some((b) => b.label === "subagentViewTrace"));
    for (const key of [...instances.keys()].filter((k) => k.startsWith("alias-spawn-card"))) unmountInstance(key);
  } finally {
    stopTools();
  }
});

test(
  "on-demand subagents.read supports progressive/full expansion, 28-step/127-tool verifier-tech fixture, >512 KiB cumulative stats, 2,000-entry hard cap, 32 KiB reply alignment, tool output expansion, 4 MiB total response text budget, and security enforcement",
  { skip: process.platform !== "linux" },
  async (t) => {
    // 1. Exported contract constants & readSubagent input Zod schema boundaries
    assert.equal(MAX_SUBAGENTS, 48);
    assert.equal(MAX_SUBAGENT_DEPTH, 4);
    assert.equal(MAX_SUBAGENT_ENTRIES, 120);
    assert.equal(DEFAULT_SUBAGENT_TAIL_BYTES, 512 * 1024);
    assert.equal(MAX_SUBAGENT_READ_BYTES, 16 * 1024 * 1024);
    assert.equal(MAX_SUBAGENT_FULL_ENTRIES, 2_000);
    assert.equal(DEFAULT_TOOL_OUTPUT_CHARS, 1_200);
    assert.equal(MAX_TOOL_OUTPUT_CHARS, 16_384);

    const sampleChild = uuidFor(501);
    assert.equal(readSubagent.input.safeParse({ agentId: "main", childConversationId: sampleChild }).success, true);
    assert.equal(
      readSubagent.input.safeParse({
        agentId: "main",
        childConversationId: sampleChild,
        maxEntries: 120,
        maxBytes: 512 * 1024,
        fullToolOutput: false,
      }).success,
      true,
    );
    assert.equal(
      readSubagent.input.safeParse({
        agentId: "main",
        childConversationId: sampleChild,
        maxEntries: 2_000,
        maxBytes: 16 * 1024 * 1024,
        fullToolOutput: true,
      }).success,
      true,
    );
    assert.equal(readSubagent.input.safeParse({ agentId: "main", childConversationId: sampleChild, maxEntries: 119 }).success, false);
    assert.equal(readSubagent.input.safeParse({ agentId: "main", childConversationId: sampleChild, maxEntries: 2_001 }).success, false);
    assert.equal(readSubagent.input.safeParse({ agentId: "main", childConversationId: sampleChild, maxBytes: 1024 }).success, false);
    assert.equal(
      readSubagent.input.safeParse({ agentId: "main", childConversationId: sampleChild, maxBytes: 16 * 1024 * 1024 + 1 }).success,
      false,
    );

    const root = await mkdtemp(path.join(os.tmpdir(), "paseo-agy-full-trace-"));
    t.after(() => rm(root, { recursive: true, force: true }));

    const gemini = path.join(root, "gemini");
    const brain = path.join(gemini, "antigravity-cli", "brain");
    await mkdir(brain, { recursive: true });

    const rootConv = uuidFor(500);
    const verifierChild = uuidFor(501);
    const largeBytesChild = uuidFor(502);
    const hardCapEntriesChild = uuidFor(503);
    const budgetStressChild = uuidFor(504);
    const symlinkChild = uuidFor(505);
    const neighborConv = uuidFor(599);

    await writeJsonLines(path.join(brain, rootConv, ".system_generated", "logs", "transcript.jsonl"), [
      {
        type: "PLANNER_RESPONSE",
        step_index: 1,
        status: "DONE",
        tool_calls: [
          { name: "swarm", args: { action: '"add"', name: '"verifier-tech"', brief: '"Verify citations"' } },
          { name: "invoke_subagent", args: { Role: '"LargeBytesWorker"', TypeName: '"self"', Prompt: '"Read large log"' } },
          { name: "invoke_subagent", args: { Role: '"HardCapEntriesWorker"', TypeName: '"self"', Prompt: '"Many steps"' } },
          { name: "invoke_subagent", args: { Role: '"BudgetStressWorker"', TypeName: '"self"', Prompt: '"Huge outputs"' } },
          { name: "invoke_subagent", args: { Role: '"SymlinkChild"', TypeName: '"self"', Prompt: '"Untrusted"' } },
        ],
      },
      { type: "GENERIC", content: JSON.stringify({ added: [{ conversationId: verifierChild, name: "verifier-tech", model: "gemini-4-carbon-high" }] }) },
      { type: "GENERIC", content: `Created the following subagent:\n{\n  "conversationId": "${largeBytesChild}"\n}` },
      { type: "GENERIC", content: `Created the following subagent:\n{\n  "conversationId": "${hardCapEntriesChild}"\n}` },
      { type: "GENERIC", content: `Created the following subagent:\n{\n  "conversationId": "${budgetStressChild}"\n}` },
      { type: "GENERIC", content: `Created the following subagent:\n{\n  "conversationId": "${symlinkChild}"\n}` },
    ]);

    // 2. Reproduce verifier-tech: 28 steps + 127 tool calls (~156 entries, < 512 KiB), plus 3.5 KiB & 20 KiB tool outputs and 24 KiB closing reply
    const mediumToolOut = `MEDIUM_OUT_START ${"m".repeat(3_400)} MEDIUM_OUT_END`;
    const hugeToolOut = `HUGE_OUT_START ${"h".repeat(20_000)} HUGE_OUT_END`;
    const closingReply24k = `### Verification Complete\n${"已核验引用段落。".repeat(1_000)}`; // ~24 KiB UTF-8 (between 16 KiB and 32 KiB)
    assert.ok(Buffer.byteLength(closingReply24k, "utf8") > 16_384);
    assert.ok(Buffer.byteLength(closingReply24k, "utf8") < 32_768);

    const verifierRows: unknown[] = [
      {
        type: "USER_REQUEST",
        step_index: 0,
        created_at: "2026-12-25T10:00:00Z",
        content: "<USER_REQUEST>You are `verifier-tech`, the citation & technical rigor verifier.</USER_REQUEST>",
      },
    ];
    let toolsAdded = 0;
    for (let step = 1; step <= 27; step++) {
      // Distribute 127 tool calls across 27 planner steps: 19 steps x 5 + 8 steps x 4 = 127
      const callsInStep = step <= 19 ? 5 : 4;
      const toolCalls = Array.from({ length: callsInStep }, (_, idx) => {
        toolsAdded += 1;
        return {
          name: "search_web",
          args: { query: `"citation-${step}-${idx + 1}"` },
        };
      });
      verifierRows.push({
        type: "PLANNER_RESPONSE",
        step_index: step,
        status: "DONE",
        created_at: "2026-12-25T10:01:00Z",
        model: "gemini-4-carbon-high",
        output_tokens: 1_450,
        thinking: `Cross-referencing batch ${step}`,
        tool_calls: toolCalls,
      });
      for (let idx = 0; idx < callsInStep; idx++) {
        const content =
          step === 27 && idx === callsInStep - 2
            ? mediumToolOut
            : step === 27 && idx === callsInStep - 1
              ? hugeToolOut
              : `Result ok step ${step}.${idx + 1}`;
        verifierRows.push({ type: "GENERIC", content });
      }
    }
    assert.equal(toolsAdded, 127);
    verifierRows.push({
      type: "PLANNER_RESPONSE",
      step_index: 28,
      status: "DONE",
      created_at: "2026-12-25T10:15:00Z",
      model: "gemini-4-carbon-high",
      output_tokens: 1_950,
      tool_calls: [],
      content: closingReply24k,
    });
    await writeJsonLines(path.join(brain, verifierChild, ".system_generated", "logs", "transcript.jsonl"), verifierRows);

    // 3. > 512 KiB log (~920 KiB, 60 steps x 500 out tokens = 30,000 tokens)
    const largePad = "L".repeat(14_800);
    const largeRows: unknown[] = [
      { type: "USER_REQUEST", step_index: 0, content: "<USER_REQUEST>Initial large-log brief</USER_REQUEST>" },
    ];
    for (let step = 1; step <= 60; step++) {
      largeRows.push({
        type: "PLANNER_RESPONSE",
        step_index: step,
        status: "DONE",
        model: "gemini-4-neon",
        output_tokens: 500,
        thinking: `Large step ${step} ${largePad}`,
        tool_calls: [{ name: "read_file", args: { Path: `"/tmp/large-${step}.ts"` } }],
      });
      largeRows.push({ type: "GENERIC", content: `file-${step}` });
    }
    largeRows.push({
      type: "PLANNER_RESPONSE",
      step_index: 61,
      status: "DONE",
      model: "gemini-4-neon",
      output_tokens: 500,
      tool_calls: [],
      content: "Large log finished.",
    });
    await writeJsonLines(path.join(brain, largeBytesChild, ".system_generated", "logs", "transcript.jsonl"), largeRows);

    // 4. > 2,000 entries hard-cap log (< 512 KiB on disk, 2,150 total entries)
    const hardCapRows: unknown[] = [
      { type: "USER_REQUEST", step_index: 0, content: "<USER_REQUEST>Hard cap brief</USER_REQUEST>" },
    ];
    for (let step = 1; step <= 2_148; step++) {
      hardCapRows.push({
        type: "PLANNER_RESPONSE",
        step_index: step,
        status: "DONE",
        model: "gemini-4-neon",
        tool_calls: [{ name: "read_file", args: { Path: `"/a/${step}"` } }],
      });
      hardCapRows.push({ type: "GENERIC", content: "ok" });
    }
    hardCapRows.push({
      type: "PLANNER_RESPONSE",
      step_index: 2_149,
      status: "DONE",
      model: "gemini-4-neon",
      tool_calls: [],
      content: "Done after 2,148 tools.",
    });
    await writeJsonLines(path.join(brain, hardCapEntriesChild, ".system_generated", "logs", "transcript.jsonl"), hardCapRows);

    // 5. 4 MiB total response text budget stress log: 350 tool calls x 15,000-char outputs (~5.25 MiB > 4 MiB, < 16 MiB)
    const bigToolBody = "B".repeat(15_000);
    const budgetRows: unknown[] = [
      { type: "USER_REQUEST", step_index: 0, content: "<USER_REQUEST>Stress 4 MiB budget</USER_REQUEST>" },
    ];
    for (let step = 1; step <= 350; step++) {
      budgetRows.push({
        type: "PLANNER_RESPONSE",
        step_index: step,
        status: "DONE",
        model: "gemini-4-neon",
        tool_calls: [{ name: "run_command", args: { CommandLine: `"echo ${step}"` } }],
      });
      budgetRows.push({ type: "GENERIC", content: `STEP_${step}_START ${bigToolBody} STEP_${step}_END` });
    }
    budgetRows.push({
      type: "PLANNER_RESPONSE",
      step_index: 351,
      status: "DONE",
      model: "gemini-4-neon",
      tool_calls: [],
      content: "Budget stress completed.",
    });
    await writeJsonLines(path.join(brain, budgetStressChild, ".system_generated", "logs", "transcript.jsonl"), budgetRows);

    // 6. Symlink attack child & neighbor session
    const neighborLog = path.join(brain, neighborConv, ".system_generated", "logs", "transcript.jsonl");
    await writeJsonLines(neighborLog, [
      { type: "USER_REQUEST", content: "<USER_REQUEST>SECRET</USER_REQUEST>" },
    ]);
    await mkdir(path.join(brain, symlinkChild, ".system_generated", "logs"), { recursive: true });
    await symlink(neighborLog, path.join(brain, symlinkChild, ".system_generated", "logs", "transcript.jsonl"));

    const harness = createHarness(brain, path.join(root, "data"), gemini, {
      main: mockAgent("main", rootConv),
    });

    // Verify verifier-tech default read (120 entries, < 512 KiB, 32 KiB reply alignment, tool output truncation)
    const verifierDefault = subagentDetail.parse(
      await harness.read({ agentId: "main", childConversationId: verifierChild }),
    );
    assert.equal(verifierDefault.summary.stepCount, 28);
    assert.equal(verifierDefault.summary.toolCallCount, 127);
    assert.equal(verifierDefault.truncated, true);
    assert.equal(verifierDefault.byteTruncated, false);
    assert.equal(verifierDefault.entryTruncated, true);
    assert.equal(verifierDefault.canLoadMore, true);
    assert.equal(verifierDefault.entries.length, 120);
    assert.equal(verifierDefault.totalEntries, 156); // 1 message + 27 thinking + 127 tool_call + 1 reply
    assert.equal(verifierDefault.loadedBytes, verifierDefault.transcriptBytes);
    assert.ok((verifierDefault.transcriptBytes ?? 0) > 0 && (verifierDefault.transcriptBytes ?? 0) < DEFAULT_SUBAGENT_TAIL_BYTES);

    // 24 KiB closing reply matches finalReply byte-for-byte so client dedup never renders it twice
    const lastEntryDefault = verifierDefault.entries.at(-1);
    assert.equal(lastEntryDefault?.kind, "reply");
    if (lastEntryDefault?.kind === "reply") {
      assert.equal(lastEntryDefault.text, verifierDefault.finalReply);
      assert.equal(lastEntryDefault.text, closingReply24k);
    }

    // Default tool output truncation flags
    const defaultTools = verifierDefault.entries.filter((e): e is Extract<SubagentEntry, { kind: "tool_call" }> => e.kind === "tool_call");
    const shortTool = defaultTools.find((e) => e.output?.startsWith("Result ok"));
    const medTool = defaultTools.find((e) => e.output?.startsWith("MEDIUM_OUT_START"));
    const hugeTool = defaultTools.find((e) => e.output?.startsWith("HUGE_OUT_START"));
    assert.equal(shortTool?.outputTruncated, false);
    assert.equal(medTool?.outputTruncated, true);
    assert.ok((medTool?.output?.length ?? 0) <= DEFAULT_TOOL_OUTPUT_CHARS);
    assert.equal(hugeTool?.outputTruncated, true);
    assert.ok((hugeTool?.output?.length ?? 0) <= DEFAULT_TOOL_OUTPUT_CHARS);

    // Verify verifier-tech full-trace read: all 156 entries from step 1, truncated=false, tool outputs expanded up to 16 KiB
    const verifierFull = subagentDetail.parse(
      await harness.read({
        agentId: "main",
        childConversationId: verifierChild,
        maxEntries: MAX_SUBAGENT_FULL_ENTRIES,
        maxBytes: MAX_SUBAGENT_READ_BYTES,
        fullToolOutput: true,
      }),
    );
    assert.equal(verifierFull.truncated, false);
    assert.equal(verifierFull.byteTruncated, false);
    assert.equal(verifierFull.entryTruncated, false);
    assert.equal(verifierFull.canLoadMore, false);
    assert.equal(verifierFull.entries.length, 156);
    assert.equal(verifierFull.totalEntries, 156);
    assert.equal(verifierFull.entries[1]?.stepIndex, 1);

    const fullTools = verifierFull.entries.filter((e): e is Extract<SubagentEntry, { kind: "tool_call" }> => e.kind === "tool_call");
    const medToolFull = fullTools.find((e) => e.output?.startsWith("MEDIUM_OUT_START"));
    const hugeToolFull = fullTools.find((e) => e.output?.startsWith("HUGE_OUT_START"));
    assert.equal(medToolFull?.output, mediumToolOut);
    assert.equal(medToolFull?.outputTruncated, false);
    assert.equal(hugeToolFull?.outputTruncated, true);
    assert.equal(hugeToolFull?.output?.length, MAX_TOOL_OUTPUT_CHARS);
    assert.ok(hugeToolFull?.output?.endsWith("…"));

    // Verify > 512 KiB log: listSubagents stays lightweight; default read byteTruncated; expanded read recovers full stats
    const listing = await harness.list("main");
    const listLarge = listing.items.find((item) => item.conversationId === largeBytesChild);
    assert.ok(listLarge);
    assert.ok(listLarge.stepCount < 61, "listSubagents must remain lightweight at 512 KiB");

    const largeDefault = subagentDetail.parse(
      await harness.read({ agentId: "main", childConversationId: largeBytesChild }),
    );
    assert.equal(largeDefault.truncated, true);
    assert.equal(largeDefault.byteTruncated, true);
    assert.equal(largeDefault.canLoadMore, true);
    assert.equal(largeDefault.loadedBytes, DEFAULT_SUBAGENT_TAIL_BYTES);
    assert.ok((largeDefault.transcriptBytes ?? 0) > DEFAULT_SUBAGENT_TAIL_BYTES);
    assert.equal(largeDefault.prompt, "Initial large-log brief");
    assert.ok(largeDefault.summary.stepCount < 61);
    assert.ok(largeDefault.summary.outputTokens < 30_500);

    const largeExpanded = subagentDetail.parse(
      await harness.read({
        agentId: "main",
        childConversationId: largeBytesChild,
        maxEntries: 360,
        maxBytes: 4 * 1024 * 1024,
      }),
    );
    assert.equal(largeExpanded.truncated, false);
    assert.equal(largeExpanded.byteTruncated, false);
    assert.equal(largeExpanded.entryTruncated, false);
    assert.equal(largeExpanded.canLoadMore, false);
    assert.equal(largeExpanded.loadedBytes, largeExpanded.transcriptBytes);
    assert.equal(largeExpanded.summary.stepCount, 61);
    assert.equal(largeExpanded.summary.toolCallCount, 60);
    assert.equal(largeExpanded.summary.outputTokens, 30_500);

    // Verify > 2,000 entries hard cap returns canLoadMore: false when already at 2,000
    const hardCapMax = subagentDetail.parse(
      await harness.read({
        agentId: "main",
        childConversationId: hardCapEntriesChild,
        maxEntries: MAX_SUBAGENT_FULL_ENTRIES,
        maxBytes: MAX_SUBAGENT_READ_BYTES,
      }),
    );
    assert.equal(hardCapMax.entries.length, MAX_SUBAGENT_FULL_ENTRIES);
    assert.equal(hardCapMax.totalEntries, 2_150);
    assert.equal(hardCapMax.byteTruncated, false);
    assert.equal(hardCapMax.entryTruncated, true);
    assert.equal(hardCapMax.truncated, true);
    assert.equal(hardCapMax.canLoadMore, false);

    // Verify 4 MiB total response text budget: zero dropped entries, oldest trimmed with outputTruncated=true, newest intact
    const budgetDetail = subagentDetail.parse(
      await harness.read({
        agentId: "main",
        childConversationId: budgetStressChild,
        maxEntries: MAX_SUBAGENT_FULL_ENTRIES,
        maxBytes: MAX_SUBAGENT_READ_BYTES,
        fullToolOutput: true,
      }),
    );
    assert.equal(budgetDetail.entries.length, 352); // 1 prompt + 350 tool_call + 1 reply — ZERO dropped!
    assert.equal(budgetDetail.totalEntries, 352);
    const totalEntryUtf8Bytes = budgetDetail.entries.reduce((sum, entry) => {
      if (entry.kind === "tool_call") {
        return (
          sum +
          Buffer.byteLength(entry.name, "utf8") +
          (entry.summary ? Buffer.byteLength(entry.summary, "utf8") : 0) +
          (entry.output ? Buffer.byteLength(entry.output, "utf8") : 0)
        );
      }
      return sum + Buffer.byteLength(entry.text, "utf8");
    }, 0);
    assert.ok(totalEntryUtf8Bytes <= MAX_ENTRIES_TEXT_BYTES, `expected <= 4 MiB, got ${totalEntryUtf8Bytes}`);
    const budgetTools = budgetDetail.entries.filter((e): e is Extract<SubagentEntry, { kind: "tool_call" }> => e.kind === "tool_call");
    assert.equal(budgetTools.length, 350);
    assert.equal(budgetTools[0]?.outputTruncated, true);
    assert.ok(budgetTools[0]?.output?.startsWith("STEP_1_START "));
    assert.ok(budgetTools[0]?.output?.endsWith("…"));
    const latestBudgetTool = budgetTools.at(-1);
    assert.equal(latestBudgetTool?.outputTruncated, false);
    assert.ok(latestBudgetTool?.output?.startsWith("STEP_350_START "));
    assert.ok(latestBudgetTool?.output?.endsWith("STEP_350_END"));

    // Direct UTF-8 multi-byte test for enforceEntriesTextBudget (no corrupted UTF-8 sequences, newest preserved)
    const chineseEntries: SubagentEntry[] = [
      { kind: "thinking", stepIndex: 1, createdAt: null, text: "旧思考：".concat("测试汉字".repeat(1_000)) },
      { kind: "tool_call", stepIndex: 2, createdAt: null, name: "run_command", summary: "cmd", output: "旧输出：".concat("日志内容".repeat(1_000)), outputTruncated: false, status: "completed" },
      { kind: "reply", stepIndex: 3, createdAt: null, text: "最新结项回复必须完整保留" },
    ];
    const budgeted = enforceEntriesTextBudget(chineseEntries, 2_000);
    assert.equal(budgeted.length, 3);
    assert.ok(budgeted[0]?.kind === "thinking" && budgeted[0].text.endsWith("…") && !budgeted[0].text.includes("\uFFFD"));
    assert.ok(budgeted[1]?.kind === "tool_call" && budgeted[1].outputTruncated === true && budgeted[1].output?.endsWith("…"));
    assert.equal(budgeted[2]?.kind === "reply" ? budgeted[2].text : null, "最新结项回复必须完整保留");

    // Verify security protections remain active on expanded reads
    await assert.rejects(
      harness.read({
        agentId: "main",
        childConversationId: symlinkChild,
        maxEntries: MAX_SUBAGENT_FULL_ENTRIES,
        maxBytes: MAX_SUBAGENT_READ_BYTES,
        fullToolOutput: true,
      }),
      /Symbolic links are not allowed/i,
    );
    await assert.rejects(
      harness.read({
        agentId: "main",
        childConversationId: neighborConv,
        maxEntries: MAX_SUBAGENT_FULL_ENTRIES,
        maxBytes: MAX_SUBAGENT_READ_BYTES,
      }),
      /outside the current conversation/i,
    );
  },
);

test("SubagentDetailPane interactive trace controls: zero-extra-arg default, verifier-tech load-all + reset, >512 KiB progressive load-earlier, hard-cap without dead buttons, tool full-output expansion, and legacy peer fallback", async () => {
  const clientFile = path.join(process.cwd(), "plugins/antigravity-accounts/client/subagents.tsx");
  const source = await readFile(clientFile, "utf8");
  const { code } = await transform(source, {
    loader: "tsx",
    jsx: "automatic",
    format: "cjs",
    target: "es2022",
  });

  const sharedAccounts = await import("../plugins/antigravity-accounts/shared/accounts");
  const sharedSubagents = await import("../plugins/antigravity-accounts/shared/subagents");
  const { createRequire } = await import("node:module");
  const realZod = createRequire(path.join(process.cwd(), "plugins/antigravity-accounts/package.json"))("zod");

  const noop = () => null;
  const MockButton = Object.assign(() => null, { displayName: "Button" });
  const MockSectionTitle = Object.assign(
    (props: { title?: string; meta?: string | null; trailing?: unknown }) => ({
      type: "SectionTitleFrame",
      props: { title: props.title, meta: props.meta, children: props.trailing },
    }),
    { displayName: "SectionTitle" },
  );
  const MockBadge = Object.assign(
    (props: { label?: string }) => ({ type: "BadgeFrame", props: { label: props.label } }),
    { displayName: "Badge" },
  );
  const MockCard = Object.assign(
    (props: { children?: unknown }) => ({ type: "CardFrame", props: { children: props.children } }),
    { displayName: "Card" },
  );
  const MockNotice = Object.assign(() => null, { displayName: "Notice" });

  type EffectSlot = { deps?: readonly unknown[]; cleanup?: (() => void) | void };
  type HookState = {
    states: unknown[];
    refs: Array<{ current: unknown }>;
    effects: EffectSlot[];
  };
  const instances = new Map<string, HookState>();
  let activeInstance = "detail";
  let stateIdx = 0;
  let refIdx = 0;
  let effectIdx = 0;

  function beginInstance(name: string) {
    activeInstance = name;
    stateIdx = 0;
    refIdx = 0;
    effectIdx = 0;
    if (!instances.has(name)) instances.set(name, { states: [], refs: [], effects: [] });
  }
  function resetInstances() {
    instances.clear();
  }
  function depsChanged(prev?: readonly unknown[], next?: readonly unknown[]): boolean {
    if (!prev || !next || prev.length !== next.length) return true;
    for (let i = 0; i < next.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  }

  type QueryEntry = {
    data: unknown;
    isFetching: boolean;
    error: Error | null;
    promise: Promise<unknown> | null;
  };
  const queryStore = new Map<string, QueryEntry>();
  let lastQueryData: unknown = undefined;
  let lastRefetchInterval: number | false | undefined = undefined;
  const recordedReadInputs: Array<Record<string, unknown>> = [];
  let readResponder: (input: Record<string, unknown>) => Promise<SubagentDetail> = async () => {
    throw new Error("readResponder not configured");
  };

  function resetQueries() {
    queryStore.clear();
    lastQueryData = undefined;
    lastRefetchInterval = undefined;
    recordedReadInputs.length = 0;
  }

  const reactMock = {
    jsx: (type: unknown, props: unknown, key?: unknown) => ({ type, props, key }),
    jsxs: (type: unknown, props: unknown, key?: unknown) => ({ type, props, key }),
    Fragment: "Fragment",
    useCallback: (fn: unknown) => fn,
    useRef: (initial: unknown) => {
      const state = instances.get(activeInstance)!;
      const idx = refIdx++;
      if (!state.refs[idx]) state.refs[idx] = { current: initial };
      return state.refs[idx];
    },
    useState: (initial: unknown) => {
      const instKey = activeInstance;
      const state = instances.get(instKey)!;
      const idx = stateIdx++;
      if (!(idx in state.states)) {
        state.states[idx] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      }
      const setState = (next: unknown) => {
        const cur = instances.get(instKey)!;
        cur.states[idx] = typeof next === "function" ? (next as (prev: unknown) => unknown)(cur.states[idx]) : next;
      };
      return [state.states[idx], setState];
    },
    useEffect: (fn: () => (() => void) | void, deps?: readonly unknown[]) => {
      const state = instances.get(activeInstance)!;
      const idx = effectIdx++;
      const prev = state.effects[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        if (typeof prev?.cleanup === "function") prev.cleanup();
        const cleanup = fn();
        state.effects[idx] = { deps, cleanup };
      }
    },
  };

  const mod = { exports: {} as Record<string, unknown> };
  runInNewContext(
    code,
    {
      module: mod,
      exports: mod.exports,
      Set,
      Map,
      Date,
      Math,
      Number,
      Array,
      Object,
      require(id: string) {
        if (id === "zod") return realZod;
        if (id === "react" || id === "react/jsx-runtime") return reactMock;
        if (id === "react-native") {
          return {
            Pressable: "Pressable",
            ScrollView: "ScrollView",
            Text: "Text",
            View: "View",
            useWindowDimensions: () => ({ width: 360, height: 800 }),
          };
        }
        if (id === "@tanstack/react-query") {
          return {
            useQuery: (opts: {
              queryKey: readonly unknown[];
              queryFn: () => Promise<unknown>;
              placeholderData?: (prev: unknown) => unknown;
              refetchInterval?: (q: { state: { data: unknown } }) => number | false;
            }) => {
              const key = JSON.stringify(opts.queryKey);
              let entry = queryStore.get(key);
              if (!entry) {
                entry = { data: undefined, isFetching: true, error: null, promise: null };
                queryStore.set(key, entry);
                entry.promise = Promise.resolve(opts.queryFn())
                  .then((data) => {
                    entry!.data = data;
                    entry!.isFetching = false;
                    lastQueryData = data;
                    return data;
                  })
                  .catch((err) => {
                    entry!.error = err as Error;
                    entry!.isFetching = false;
                  });
              }
              const effectiveData =
                entry.data !== undefined
                  ? entry.data
                  : opts.placeholderData
                    ? opts.placeholderData(lastQueryData)
                    : undefined;
              if (opts.refetchInterval) {
                lastRefetchInterval = opts.refetchInterval({ state: { data: effectiveData } });
              }
              return {
                data: effectiveData,
                isPending: effectiveData === undefined && entry.isFetching,
                isFetching: entry.isFetching,
                isPlaceholderData: entry.data === undefined && effectiveData !== undefined,
                error: entry.error,
                refetch: async () => entry!.promise,
              };
            },
          };
        }
        if (id === "@getpaseo/plugin/client") {
          return {
            useAgent: () => "running",
            useRpc: () => async (input: Record<string, unknown>) => {
              recordedReadInputs.push(JSON.parse(JSON.stringify(input)));
              return readResponder(input);
            },
            useTabState: (_t: unknown, _s: unknown, def: unknown) => [def, noop],
            useTranslation: () => ({
              t: (key: string, params?: Record<string, unknown>) =>
                params ? `${key}:${JSON.stringify(params)}` : key,
            }),
          };
        }
        if (id === "@getpaseo/plugin/client/ui") {
          return {
            ComposerPill: noop,
            copyText: async () => {},
            Icon: "Icon",
            Markdown: "Markdown",
            Modal: Object.assign(() => null, { Content: () => null }),
            Select: "Select",
            useToast: () => ({ show: noop, error: noop }),
          };
        }
        if (id === "../shared/accounts") return sharedAccounts;
        if (id === "../shared/subagents") return sharedSubagents;
        if (id === "./messages") return { messages: {} };
        if (id === "./quotas") return { useAccounts: () => ({ data: undefined, error: null, isError: false }) };
        if (id === "./ui-kit") {
          return {
            Badge: MockBadge,
            Button: MockButton,
            Card: MockCard,
            Divider: noop,
            Dot: noop,
            EmptyState: noop,
            IconButton: noop,
            Notice: MockNotice,
            PanelHeader: noop,
            PopoverShell: noop,
            SectionTitle: MockSectionTitle,
            Skeleton: Object.assign(() => null, { displayName: "Skeleton" }),
            font: { heading: {}, body: {}, small: {}, caption: {}, label: {} },
            kit: () => ({
              c: { fg: "#111", muted: "#666", faint: "#999", accent: "#06f", lineSoft: "#ddd", raised: "#fff", inset: "#f5f5f5", well: "#eee", bg: "#fff", hover: "#eee", press: "#ddd" },
              tone: () => ({ fg: "#9a6700", soft: "#fff8e1", line: "#e5c158" }),
            }),
            mono: () => ({}),
            motion: () => ({}),
            radius: { xs: 4, sm: 6, md: 8, lg: 12 },
            space: { xs: 4, sm: 6, md: 8, lg: 12, xl: 16 },
            tabular: {},
          };
        }
        throw new Error(`Unexpected import: ${id}`);
      },
    },
    { filename: clientFile, timeout: 2_000 },
  );

  const clientExports = mod.exports as {
    DEFAULT_TRACE_WINDOW: { maxEntries: number; maxBytes: number; fullToolOutput: boolean };
    FULL_TRACE_WINDOW: { maxEntries: number; maxBytes: number; fullToolOutput: boolean };
    buildReadSubagentInput: (
      agentId: string,
      childConversationId: string,
      window: { maxEntries: number; maxBytes: number; fullToolOutput: boolean },
    ) => Record<string, unknown>;
    nextEarlierTraceWindow: (current: { maxEntries: number; maxBytes: number; fullToolOutput: boolean }) => {
      maxEntries: number;
      maxBytes: number;
      fullToolOutput: boolean;
    };
    formatByteSize: (bytes: number) => string;
    subagentDetailRefetchInterval: (opts: {
      agentStatus: string | null | undefined;
      subagentStatus: "running" | "completed" | "failed" | "stopped";
      hasData: boolean;
      expandedWindow?: boolean;
    }) => number | false;
    SubagentDetailPane: (props: Record<string, unknown>) => unknown;
  };

  // 1. Pure helper unit checks
  const childId = uuidFor(601);
  const defaultPayload = clientExports.buildReadSubagentInput("agent-1", childId, clientExports.DEFAULT_TRACE_WINDOW);
  assert.deepEqual(Object.keys(defaultPayload), ["agentId", "childConversationId"]);

  const step1 = clientExports.nextEarlierTraceWindow(clientExports.DEFAULT_TRACE_WINDOW);
  assert.deepEqual({ ...step1 }, { maxEntries: 360, maxBytes: 4 * 1024 * 1024, fullToolOutput: false });
  const step2 = clientExports.nextEarlierTraceWindow(step1);
  assert.deepEqual({ ...step2 }, { maxEntries: 840, maxBytes: 16 * 1024 * 1024, fullToolOutput: false });
  const step3 = clientExports.nextEarlierTraceWindow(step2);
  assert.deepEqual({ ...step3 }, { maxEntries: 2_000, maxBytes: 16 * 1024 * 1024, fullToolOutput: false });

  assert.equal(clientExports.formatByteSize(0), "0 B");
  assert.equal(clientExports.formatByteSize(512 * 1024), "512 KiB");
  assert.equal(clientExports.formatByteSize(1.5 * 1024 * 1024), "1.5 MiB");
  assert.equal(clientExports.formatByteSize(16 * 1024 * 1024), "16 MiB");

  assert.equal(
    clientExports.subagentDetailRefetchInterval({ agentStatus: "running", subagentStatus: "running", hasData: true, expandedWindow: false }),
    3_000,
  );
  assert.equal(
    clientExports.subagentDetailRefetchInterval({ agentStatus: "running", subagentStatus: "running", hasData: true, expandedWindow: true }),
    5_000,
  );
  assert.equal(
    clientExports.subagentDetailRefetchInterval({ agentStatus: "running", subagentStatus: "stopped", hasData: true, expandedWindow: true }),
    false,
  );

  // Tree inspection helper that executes functional children with stable per-key hook instances
  interface RenderedNode {
    type: unknown;
    props: Record<string, unknown>;
    children: RenderedNode[];
  }
  function renderNode(node: unknown, pathKey = "root"): RenderedNode[] {
    if (node == null || typeof node === "boolean") return [];
    if (typeof node === "string" || typeof node === "number") {
      return [{ type: "#text", props: { text: String(node) }, children: [] }];
    }
    if (Array.isArray(node)) {
      return node.flatMap((child, idx) => renderNode(child, `${pathKey}[${idx}]`));
    }
    if (typeof node === "object" && "type" in node && "props" in node) {
      const el = node as { type: unknown; key?: string | number | null; props: Record<string, unknown> };
      const nodeKey = el.key != null ? `${pathKey}:${String(el.key)}` : pathKey;
      if (typeof el.type === "function" && el.type !== MockButton && el.type !== MockNotice) {
        beginInstance(nodeKey);
        const expanded = (el.type as (p: Record<string, unknown>) => unknown)(el.props);
        return renderNode(expanded, nodeKey);
      }
      return [
        {
          type: el.type,
          props: el.props,
          children: renderNode(el.props.children, nodeKey),
        },
      ];
    }
    return [];
  }
  function collectAll(nodes: RenderedNode[], predicate: (n: RenderedNode) => boolean, out: RenderedNode[] = []): RenderedNode[] {
    for (const node of nodes) {
      if (predicate(node)) out.push(node);
      collectAll(node.children, predicate, out);
    }
    return out;
  }
  function collectText(nodes: RenderedNode[]): string {
    return collectAll(nodes, (n) => n.type === "#text")
      .map((n) => String(n.props.text ?? ""))
      .join(" ");
  }
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  const theme = {
    colors: {
      surface0: "#fff",
      surface1: "#f8f8f8",
      foreground: "#111",
      foregroundMuted: "#666",
      accent: "#06f",
      statusSuccess: "#16a34a",
      statusWarning: "#d97706",
      statusDanger: "#dc2626",
    },
  };

  function makeSummary(overrides: Partial<SubagentDetail["summary"]> = {}): SubagentDetail["summary"] {
    return {
      conversationId: childId,
      parentConversationId: uuidFor(600),
      depth: 1,
      kind: "swarm",
      role: "verifier-tech",
      typeName: "swarm",
      model: "gemini-4-carbon-high",
      status: "stopped",
      stepCount: 28,
      toolCallCount: 127,
      outputTokens: 41_100,
      createdAt: "2026-12-25T10:00:00Z",
      updatedAt: "2026-12-25T10:15:00Z",
      promptPreview: "Verify citations",
      latestActivity: "search_web",
      ...overrides,
    };
  }

  // 2. Scenario: verifier-tech (28 steps + 127 tools) -> Load all eliminates banner -> Reset returns to 120 lightweight
  resetInstances();
  resetQueries();
  const promptBody = "You are verifier-tech.";
  const reply24k = "Final report " + "R".repeat(20_000);
  const fullEntries: SubagentEntry[] = [
    { kind: "message", stepIndex: 0, createdAt: null, text: promptBody },
    ...Array.from({ length: 154 }, (_, idx): SubagentEntry => ({
      kind: "tool_call",
      stepIndex: idx + 1,
      createdAt: null,
      name: "search_web",
      summary: `query-${idx + 1}`,
      output: `out-${idx + 1}`,
      outputTruncated: false,
      status: "completed",
    })),
    { kind: "reply", stepIndex: 155, createdAt: null, text: reply24k },
  ];
  const defaultEntries: SubagentEntry[] = [fullEntries[0]!, ...fullEntries.slice(-119)];

  const deferredFull = Promise.withResolvers<SubagentDetail>();
  readResponder = async (input) => {
    if (input.maxEntries === 2_000) {
      return deferredFull.promise;
    }
    return {
      summary: makeSummary(),
      prompt: promptBody,
      finalReply: reply24k,
      truncated: true,
      totalEntries: 156,
      byteTruncated: false,
      entryTruncated: true,
      transcriptBytes: 180 * 1024,
      loadedBytes: 180 * 1024,
      canLoadMore: true,
      entries: defaultEntries,
    };
  };

  const renderDetail = (summary = makeSummary()) =>
    renderNode(
      {
        type: clientExports.SubagentDetailPane,
        props: { theme, hostId: "h1", agentId: "agent-1", summary, compact: true },
      },
      "pane",
    );

  // Initial mount triggers default RPC with ZERO extra optional fields
  renderDetail();
  await flush();
  assert.equal(recordedReadInputs.length, 1);
  assert.deepEqual(recordedReadInputs[0], { agentId: "agent-1", childConversationId: childId });

  const treeDefault = renderDetail();
  const bannerDefault = collectAll(treeDefault, (n) => n.props.testID === "subagent-trace-truncated-banner");
  assert.equal(bannerDefault.length, 1);
  assert.ok(collectText(bannerDefault).includes('subagentTruncatedEntries:{"shown":118,"total":154}'));
  const loadEarlierBtn = collectAll(treeDefault, (n) => n.props.testID === "subagent-load-earlier")[0];
  const loadAllBtn = collectAll(treeDefault, (n) => n.props.testID === "subagent-load-all")[0];
  assert.ok(loadEarlierBtn);
  assert.ok(loadAllBtn);
  assert.equal(collectAll(treeDefault, (n) => n.props.testID === "subagent-reset-window").length, 0);

  // Clicking "Load full trace" keeps placeholder entries visible, sets busy/disabled, and ignores rapid double-click
  (loadAllBtn.props.onPress as () => void)();
  const treeLoading = renderDetail();
  assert.equal(recordedReadInputs.length, 2);
  assert.deepEqual(recordedReadInputs[1], {
    agentId: "agent-1",
    childConversationId: childId,
    maxEntries: 2_000,
    maxBytes: 16 * 1024 * 1024,
    fullToolOutput: true,
  });
  const loadingAllBtn = collectAll(treeLoading, (n) => n.props.testID === "subagent-load-all")[0];
  const loadingEarlierBtn = collectAll(treeLoading, (n) => n.props.testID === "subagent-load-earlier")[0];
  assert.equal(loadingAllBtn?.props.busy, true);
  assert.equal(loadingEarlierBtn?.props.disabled, true);
  (loadingAllBtn?.props.onPress as () => void)();
  assert.equal(recordedReadInputs.length, 2, "rapid double-click while fetching must not fire duplicate RPC");

  // Resolve full trace: banner disappears, all 154 trace rows render (prompt + 24 KiB reply deduped), reset button appears
  deferredFull.resolve({
    summary: makeSummary(),
    prompt: promptBody,
    finalReply: reply24k,
    truncated: false,
    totalEntries: 156,
    byteTruncated: false,
    entryTruncated: false,
    transcriptBytes: 180 * 1024,
    loadedBytes: 180 * 1024,
    canLoadMore: false,
    entries: fullEntries,
  });
  await flush();
  const treeFull = renderDetail();
  assert.equal(collectAll(treeFull, (n) => n.props.testID === "subagent-trace-truncated-banner").length, 0);
  const traceSectionFull = collectAll(treeFull, (n) => n.type === "SectionTitleFrame" && n.props.title === "subagentTrace")[0];
  assert.equal(traceSectionFull?.props.meta, "154");
  const resetBtn = collectAll(treeFull, (n) => n.props.testID === "subagent-reset-window")[0];
  assert.ok(resetBtn);

  // Clicking "Latest 120 only" resets back to lightweight default window (and zero-extra-key RPC payload)
  queryStore.clear();
  (resetBtn.props.onPress as () => void)();
  renderDetail();
  await flush();
  assert.deepEqual(recordedReadInputs.at(-1), { agentId: "agent-1", childConversationId: childId });
  const treeReset = renderDetail();
  assert.equal(collectAll(treeReset, (n) => n.props.testID === "subagent-trace-truncated-banner").length, 1);
  assert.equal(collectAll(treeReset, (n) => n.props.testID === "subagent-reset-window").length, 0);

  // 3. Scenario: > 512 KiB log progressive "Load earlier" updates full summary stats & clears banner
  resetInstances();
  resetQueries();
  readResponder = async (input) => {
    if (input.maxBytes === 4 * 1024 * 1024) {
      return {
        summary: makeSummary({ status: "running", stepCount: 60, toolCallCount: 60, outputTokens: 30_000 }),
        prompt: "Large brief",
        finalReply: null,
        truncated: false,
        totalEntries: 121,
        byteTruncated: false,
        entryTruncated: false,
        transcriptBytes: 1_200 * 1024,
        loadedBytes: 1_200 * 1024,
        canLoadMore: false,
        entries: Array.from({ length: 121 }, (_, idx): SubagentEntry => ({
          kind: "thinking",
          stepIndex: idx + 1,
          createdAt: null,
          text: `thought-${idx + 1}`,
        })),
      };
    }
    return {
      summary: makeSummary({ status: "running", stepCount: 25, toolCallCount: 25, outputTokens: 12_500 }),
      prompt: "Large brief",
      finalReply: null,
      truncated: true,
      totalEntries: 50,
      byteTruncated: true,
      entryTruncated: false,
      transcriptBytes: 1_200 * 1024,
      loadedBytes: 512 * 1024,
      canLoadMore: true,
      entries: Array.from({ length: 50 }, (_, idx): SubagentEntry => ({
        kind: "thinking",
        stepIndex: idx + 1,
        createdAt: null,
        text: `tail-${idx + 1}`,
      })),
    };
  };

  renderDetail(makeSummary({ status: "running", stepCount: 25, toolCallCount: 25, outputTokens: 12_500 }));
  await flush();
  assert.equal(lastRefetchInterval, 3_000);
  const treeByteDefault = renderDetail(makeSummary({ status: "running", stepCount: 25, toolCallCount: 25, outputTokens: 12_500 }));
  const byteBanner = collectAll(treeByteDefault, (n) => n.props.testID === "subagent-trace-truncated-banner");
  assert.ok(collectText(byteBanner).includes('subagentTruncatedBytes:{"shown":50,"loaded":"512 KiB","totalSize":"1.2 MiB"}'));
  const earlierBtn = collectAll(treeByteDefault, (n) => n.props.testID === "subagent-load-earlier")[0];
  assert.ok(earlierBtn);
  (earlierBtn.props.onPress as () => void)();
  renderDetail(makeSummary({ status: "running", stepCount: 25, toolCallCount: 25, outputTokens: 12_500 }));
  await flush();
  assert.deepEqual(recordedReadInputs.at(-1), {
    agentId: "agent-1",
    childConversationId: childId,
    maxEntries: 360,
    maxBytes: 4 * 1024 * 1024,
  });
  const treeByteExpanded = renderDetail(makeSummary({ status: "running", stepCount: 25, toolCallCount: 25, outputTokens: 12_500 }));
  assert.equal(lastRefetchInterval, 5_000, "running expanded detail view must relax polling to 5_000 ms");
  assert.equal(collectAll(treeByteExpanded, (n) => n.props.testID === "subagent-trace-truncated-banner").length, 0);
  const badgeLabels = collectAll(treeByteExpanded, (n) => n.type === "BadgeFrame").map((n) => String(n.props.label ?? ""));
  assert.ok(badgeLabels.some((label) => label.includes('subagentSteps:{"count":60}')), "header steps must reflect full summary");
  assert.ok(badgeLabels.some((label) => label.includes('subagentTokens:{"amount":"30.0k"}')), "header tokens must reflect full summary");

  // 4. Scenario: > 2,000 entries hard cap (canLoadMore: false) shows honest cap banner with NO dead load buttons + reset button
  resetInstances();
  resetQueries();
  readResponder = async (input) => {
    if (input.maxEntries === 2_000) {
      return {
        summary: makeSummary(),
        prompt: null,
        finalReply: null,
        truncated: true,
        totalEntries: 2_350,
        byteTruncated: false,
        entryTruncated: true,
        transcriptBytes: 300 * 1024,
        loadedBytes: 300 * 1024,
        canLoadMore: false,
        entries: Array.from({ length: 2_000 }, (_, idx): SubagentEntry => ({
          kind: "thinking",
          stepIndex: idx + 1,
          createdAt: null,
          text: `t-${idx}`,
        })),
      };
    }
    return {
      summary: makeSummary(),
      prompt: null,
      finalReply: null,
      truncated: true,
      totalEntries: 2_350,
      byteTruncated: false,
      entryTruncated: true,
      transcriptBytes: 300 * 1024,
      loadedBytes: 300 * 1024,
      canLoadMore: true,
      entries: Array.from({ length: 120 }, (_, idx): SubagentEntry => ({
        kind: "thinking",
        stepIndex: idx + 1,
        createdAt: null,
        text: `t-${idx}`,
      })),
    };
  };
  renderDetail();
  await flush();
  const capInitTree = renderDetail();
  (collectAll(capInitTree, (n) => n.props.testID === "subagent-load-all")[0]!.props.onPress as () => void)();
  renderDetail();
  await flush();
  const capMaxTree = renderDetail();
  const capBanner = collectAll(capMaxTree, (n) => n.props.testID === "subagent-trace-truncated-banner");
  assert.equal(capBanner.length, 1);
  assert.ok(collectText(capBanner).includes('subagentTruncatedCapEntries:{"shown":2000,"total":2350}'));
  assert.equal(collectAll(capMaxTree, (n) => n.props.testID === "subagent-load-earlier").length, 0);
  assert.equal(collectAll(capMaxTree, (n) => n.props.testID === "subagent-load-all").length, 0);
  assert.equal(collectAll(capMaxTree, (n) => n.props.testID === "subagent-reset-window").length, 1);

  // 5. Scenario: Single truncated tool_call expands full output on click (keeping busy button while in-flight), and shows gentle 16 KiB cap note if still truncated
  resetInstances();
  resetQueries();
  const deferredFullOutput = Promise.withResolvers<SubagentDetail>();
  readResponder = async (input) => {
    if (input.fullToolOutput === true) {
      return deferredFullOutput.promise;
    }
    return {
      summary: makeSummary({ stepCount: 2, toolCallCount: 2 }),
      prompt: null,
      finalReply: null,
      truncated: false,
      totalEntries: 2,
      byteTruncated: false,
      entryTruncated: false,
      transcriptBytes: 30_000,
      loadedBytes: 30_000,
      canLoadMore: false,
      entries: [
        {
          kind: "tool_call",
          stepIndex: 1,
          createdAt: null,
          name: "run_command",
          summary: "medium cmd",
          output: "TRUNCATED_1200…",
          outputTruncated: true,
          status: "completed",
        },
        {
          kind: "tool_call",
          stepIndex: 2,
          createdAt: null,
          name: "run_command",
          summary: "giant cmd",
          output: "TRUNCATED_GIANT…",
          outputTruncated: true,
          status: "completed",
        },
      ],
    };
  };
  renderDetail(makeSummary({ stepCount: 2, toolCallCount: 2 }));
  await flush();
  const toolTreeCollapsed = renderDetail(makeSummary({ stepCount: 2, toolCallCount: 2 }));
  assert.equal(collectAll(toolTreeCollapsed, (n) => n.props.testID === "subagent-trace-truncated-banner").length, 0);
  // Expand both tool_call Pressables
  const pressables = collectAll(toolTreeCollapsed, (n) => n.type === "Pressable");
  assert.equal(pressables.length, 2);
  (pressables[0]!.props.onPress as () => void)();
  (pressables[1]!.props.onPress as () => void)();

  const toolTreeExpanded = renderDetail(makeSummary({ stepCount: 2, toolCallCount: 2 }));
  const fullOutButtons = collectAll(toolTreeExpanded, (n) => n.props.testID === "subagent-load-full-output");
  assert.equal(fullOutButtons.length, 2);
  // Click "Expand full output" -> while in-flight, button stays visible with busy=true and no premature 16 KiB cap note flashes
  (fullOutButtons[0]!.props.onPress as () => void)();
  const toolTreeLoadingFull = renderDetail(makeSummary({ stepCount: 2, toolCallCount: 2 }));
  const loadingFullOutBtns = collectAll(toolTreeLoadingFull, (n) => n.props.testID === "subagent-load-full-output");
  assert.equal(loadingFullOutBtns.length, 2);
  assert.equal(loadingFullOutBtns[0]?.props.busy, true);
  assert.equal(collectAll(toolTreeLoadingFull, (n) => n.props.testID === "subagent-tool-output-capped").length, 0);

  deferredFullOutput.resolve({
    summary: makeSummary({ stepCount: 2, toolCallCount: 2 }),
    prompt: null,
    finalReply: null,
    truncated: false,
    totalEntries: 2,
    byteTruncated: false,
    entryTruncated: false,
    transcriptBytes: 30_000,
    loadedBytes: 30_000,
    canLoadMore: false,
    entries: [
      {
        kind: "tool_call",
        stepIndex: 1,
        createdAt: null,
        name: "run_command",
        summary: "medium cmd",
        output: "FULL_MEDIUM_OUTPUT",
        outputTruncated: false,
        status: "completed",
      },
      {
        kind: "tool_call",
        stepIndex: 2,
        createdAt: null,
        name: "run_command",
        summary: "giant cmd",
        output: "CAPPED_16K_OUTPUT…",
        outputTruncated: true,
        status: "completed",
      },
    ],
  });
  await flush();
  assert.deepEqual(recordedReadInputs.at(-1), {
    agentId: "agent-1",
    childConversationId: childId,
    fullToolOutput: true,
  });
  const toolTreeAfterFull = renderDetail(makeSummary({ stepCount: 2, toolCallCount: 2 }));
  assert.equal(collectAll(toolTreeAfterFull, (n) => n.props.testID === "subagent-load-full-output").length, 0);
  const cappedHints = collectAll(toolTreeAfterFull, (n) => n.props.testID === "subagent-tool-output-capped");
  assert.equal(cappedHints.length, 1, "only the >16 KiB tool output should show the 16 KiB cap note");
  assert.ok(collectText(toolTreeAfterFull).includes("FULL_MEDIUM_OUTPUT"));
  assert.equal(collectAll(toolTreeAfterFull, (n) => n.props.testID === "subagent-reset-window").length, 1);

  // 6. Scenario: Legacy peer response omitting all optional metadata fields falls back cleanly
  resetInstances();
  resetQueries();
  readResponder = async () => ({
    summary: makeSummary(),
    prompt: null,
    finalReply: null,
    truncated: true,
    entries: [{ kind: "thinking", stepIndex: 1, createdAt: null, text: "legacy" }],
  });
  renderDetail();
  await flush();
  const legacyTree = renderDetail();
  const legacyBanner = collectAll(legacyTree, (n) => n.props.testID === "subagent-trace-truncated-banner");
  assert.equal(legacyBanner.length, 1);
  assert.ok(collectText(legacyBanner).includes("subagentTruncated"));

  // 7. Scenario: 16 MiB byte hard cap (canLoadMore: false) hides load buttons, shows reset, and switching childConversationId resets back to default zero-extra-key RPC
  resetInstances();
  resetQueries();
  const secondChildId = uuidFor(602);
  readResponder = async (input) => {
    if (input.childConversationId === secondChildId) {
      return {
        summary: makeSummary({ conversationId: secondChildId, role: "next-worker" }),
        prompt: null,
        finalReply: null,
        truncated: false,
        totalEntries: 1,
        byteTruncated: false,
        entryTruncated: false,
        transcriptBytes: 512,
        loadedBytes: 512,
        canLoadMore: false,
        entries: [{ kind: "thinking", stepIndex: 1, createdAt: null, text: "second" }],
      };
    }
    return {
      summary: makeSummary(),
      prompt: null,
      finalReply: null,
      truncated: true,
      totalEntries: 400,
      byteTruncated: true,
      entryTruncated: false,
      transcriptBytes: 20 * 1024 * 1024,
      loadedBytes: 16 * 1024 * 1024,
      canLoadMore: false,
      entries: [{ kind: "thinking", stepIndex: 1, createdAt: null, text: "at-cap" }],
    };
  };
  renderDetail();
  await flush();
  const byteCapTree = renderDetail();
  const byteCapBanner = collectAll(byteCapTree, (n) => n.props.testID === "subagent-trace-truncated-banner");
  assert.equal(byteCapBanner.length, 1);
  assert.ok(collectText(byteCapBanner).includes('subagentTruncatedCapBytes:{"shown":1,"loaded":"16 MiB","totalSize":"20 MiB"}'));
  assert.equal(collectAll(byteCapTree, (n) => n.props.testID === "subagent-load-earlier").length, 0);
  assert.equal(collectAll(byteCapTree, (n) => n.props.testID === "subagent-load-all").length, 0);
  assert.equal(collectAll(byteCapTree, (n) => n.props.testID === "subagent-reset-window").length, 1);

  // Switch conversationId -> traceWindow resets back to default without extra RPC fields
  renderDetail(makeSummary({ conversationId: secondChildId, role: "next-worker" }));
  await flush();
  assert.deepEqual(recordedReadInputs.at(-1), { agentId: "agent-1", childConversationId: secondChildId });

  // 8. Verify bilingual en + zh-CN messages exist for all new trace-loading keys
  const messagesSource = await readFile(path.join(process.cwd(), "plugins/antigravity-accounts/client/messages.ts"), "utf8");
  for (const key of [
    "subagentTruncatedEntries",
    "subagentTruncatedBytes",
    "subagentTruncatedCapEntries",
    "subagentTruncatedCapBytes",
    "subagentTruncatedCapFallback",
    "subagentLoadEarlier",
    "subagentLoadAll",
    "subagentResetWindow",
    "subagentLoadFullOutput",
    "subagentToolOutputCapped",
  ]) {
    const matches = messagesSource.match(new RegExp(`\\b${key}:`, "g")) ?? [];
    assert.equal(matches.length, 2, `expected en and zh-CN translations for ${key}`);
  }
});

function findLoneSurrogate(text: string): number {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xDC00 && next <= 0xDFFF) {
        i += 1;
        continue;
      }
      return i;
    }
    if (code >= 0xDC00 && code <= 0xDFFF) {
      return i;
    }
  }
  return -1;
}

function assertNoLoneSurrogates(value: unknown, trail = "$"): void {
  if (typeof value === "string") {
    const badIdx = findLoneSurrogate(value);
    assert.equal(
      badIdx,
      -1,
      `Found lone UTF-16 surrogate U+${badIdx >= 0 ? value.charCodeAt(badIdx).toString(16).toUpperCase() : ""} at ${trail}[${badIdx}]`,
    );
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => assertNoLoneSurrogates(item, `${trail}[${idx}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      assertNoLoneSurrogates(entry, `${trail}.${key}`);
    }
  }
}

test(
  "Contract A regression: UTF-16 4-byte emoji straddling every character, byte, and metadata truncation boundary never emits lone surrogates and always satisfies Zod schemas",
  { skip: process.platform !== "linux" },
  async (t) => {
    // Direct unit checks on sliceCodeUnitsSafe and extractSwarmWorkers across surrogate boundaries
    assert.equal(sliceCodeUnitsSafe("a🧪b", 2), "a");
    assert.equal(sliceCodeUnitsSafe("a🧪b", 3), "a🧪");
    assert.equal(sliceCodeUnitsSafe("🧪", 1), "");
    assert.equal(sliceCodeUnitsSafe("🧪", 0), "");

    const swarmWorkerId = uuidFor(702);
    const parsedSwarm = extractSwarmWorkers(
      JSON.stringify({
        added: [
          {
            conversationId: swarmWorkerId,
            name: `${"W".repeat(159)}🚀extra`,
            brief: `${"B".repeat(7_999)}🧪extra`,
            model: `${"M".repeat(159)}🧪extra`,
            state: `${"S".repeat(63)}🚀extra`,
          },
        ],
      }),
      "add",
    );
    assert.equal(parsedSwarm.length, 1);
    assertNoLoneSurrogates(parsedSwarm, "extractSwarmWorkers");
    assert.equal(parsedSwarm[0]!.name?.length, 159);
    assert.equal(parsedSwarm[0]!.brief?.length, 7_999);
    assert.equal(parsedSwarm[0]!.model?.length, 159);
    assert.equal(parsedSwarm[0]!.state?.length, 63);

    const root = await mkdtemp(path.join(os.tmpdir(), "paseo-agy-surrogate-"));
    t.after(() => rm(root, { recursive: true, force: true }));

    const gemini = path.join(root, "gemini");
    const brain = path.join(gemini, "antigravity-cli", "brain");
    await mkdir(brain, { recursive: true });

    const rootConv = uuidFor(700);
    const emojiChild = uuidFor(701);

    // Every metadata field places a 4-byte emoji exactly across its max code-unit boundary
    const roleAt200 = `${"R".repeat(199)}🚀role-tail`;
    const typeAt120 = `${"T".repeat(119)}🧪type-tail`;
    const modelAt160 = `${"M".repeat(159)}🚀model-tail`;
    const createdAt80 = `${"C".repeat(79)}🧪ts-tail`;
    const toolNameAt160 = `${"N".repeat(159)}🧪tool-tail`;

    await writeJsonLines(path.join(brain, rootConv, ".system_generated", "logs", "transcript.jsonl"), [
      {
        type: "PLANNER_RESPONSE",
        step_index: 1,
        status: "DONE",
        created_at: createdAt80,
        tool_calls: [
          {
            name: "invoke_subagent",
            args: {
              Role: JSON.stringify(roleAt200),
              TypeName: JSON.stringify(typeAt120),
              Model: JSON.stringify(modelAt160),
              Prompt: JSON.stringify(`${"P".repeat(198)}🧪prompt-preview-tail`),
            },
          },
          {
            name: "swarm",
            args: {
              action: '"add"',
              name: JSON.stringify(`${"W".repeat(159)}🚀worker`),
              brief: JSON.stringify(`${"B".repeat(7_999)}🧪brief`),
            },
          },
        ],
      },
      { type: "GENERIC", content: `Created the following subagent:\n{\n  "conversationId": "${emojiChild}"\n}` },
      {
        type: "GENERIC",
        content: JSON.stringify({
          added: [
            {
              conversationId: swarmWorkerId,
              name: `${"W".repeat(159)}🚀worker`,
              brief: `${"B".repeat(7_999)}🧪brief`,
              model: `${"M".repeat(159)}🚀model`,
              state: `${"S".repeat(63)}🧪state`,
            },
          ],
        }),
      },
    ]);

    // Craft a child transcript with 4-byte emoji straddling EVERY single boundary:
    // - prompt / message at 200 chars (promptPreview) AND 16,384 UTF-8 bytes
    // - thinking at 220 chars (latestThinkingSnippet) AND 16,384 UTF-8 bytes
    // - tool summary at 320 chars (summarizeToolCall) and 400 chars
    // - tool output at 1,200 chars (default) AND 16,384 chars (fullToolOutput)
    // - reply / finalReply at 240 chars (latestActivity) AND 32,768 UTF-8 bytes
    const promptStraddling200And16k = `${"p".repeat(198)}🧪${"q".repeat(16_180)}🚀prompt-end`;
    const thinkingStraddling220And16k = `${"t".repeat(218)}🧪${"u".repeat(16_161)}🚀thinking-end`;
    const summaryStraddling320 = `${"s".repeat(318)}🧪summary-tail`;
    const outputStraddling1200 = `${"o".repeat(1_198)}🧪output-1200-tail`;
    const outputStraddling16384 = `${"x".repeat(16_382)}🚀output-16384-tail`;
    const replyStraddling240And32k = `${"r".repeat(238)}🚀${"y".repeat(32_524)}🧪reply-end`;

    await writeJsonLines(path.join(brain, emojiChild, ".system_generated", "logs", "transcript.jsonl"), [
      {
        type: "USER_REQUEST",
        step_index: 0,
        created_at: createdAt80,
        content: `<USER_REQUEST>${promptStraddling200And16k}</USER_REQUEST>`,
      },
      {
        type: "PLANNER_RESPONSE",
        step_index: 1,
        status: "DONE",
        created_at: createdAt80,
        model: modelAt160,
        thinking: thinkingStraddling220And16k,
        tool_calls: [
          {
            name: toolNameAt160,
            args: { Query: JSON.stringify(summaryStraddling320) },
          },
          {
            name: "run_command",
            args: { CommandLine: JSON.stringify(`${"c".repeat(318)}🚀cmd-tail`) },
          },
        ],
      },
      { type: "GENERIC", content: outputStraddling1200 },
      { type: "GENERIC", content: outputStraddling16384 },
      {
        type: "PLANNER_RESPONSE",
        step_index: 2,
        status: "DONE",
        created_at: createdAt80,
        model: modelAt160,
        tool_calls: [],
        content: replyStraddling240And32k,
      },
    ]);

    const harness = createHarness(brain, path.join(root, "data"), gemini, {
      main: mockAgent("main", rootConv),
    });

    // Validate listSubagents output against Zod schema + zero lone surrogates across every string
    const listing = listSubagents.output.parse(await harness.list("main"));
    assertNoLoneSurrogates(listing, "subagents.list");

    // Validate readSubagent (default 1,200-char tool output limit)
    const detailDefault = subagentDetail.parse(
      await harness.read({ agentId: "main", childConversationId: emojiChild }),
    );
    assertNoLoneSurrogates(detailDefault, "subagents.read(default)");

    const defaultTools = detailDefault.entries.filter(
      (entry): entry is Extract<SubagentEntry, { kind: "tool_call" }> => entry.kind === "tool_call",
    );
    assert.equal(defaultTools.length, 2);
    assert.equal(defaultTools[0]!.outputTruncated, true);
    assert.equal(defaultTools[0]!.output, `${"o".repeat(1_198)}…`);
    assert.equal(defaultTools[0]!.summary, `${"s".repeat(318)}…`);
    assert.equal(defaultTools[0]!.name, "N".repeat(159));
    assert.equal(detailDefault.summary.role, "R".repeat(199));
    assert.equal(detailDefault.summary.typeName, "T".repeat(119));
    assert.equal(detailDefault.summary.model, "M".repeat(159));
    assert.equal(detailDefault.summary.createdAt, "C".repeat(79));
    assert.equal(detailDefault.summary.promptPreview, `${"p".repeat(198)}…`);
    assert.equal(detailDefault.summary.latestActivity, `${"r".repeat(238)}…`);

    // Validate readSubagent (fullToolOutput: 16,384-char tool output limit)
    const detailFull = subagentDetail.parse(
      await harness.read({
        agentId: "main",
        childConversationId: emojiChild,
        maxEntries: MAX_SUBAGENT_FULL_ENTRIES,
        maxBytes: MAX_SUBAGENT_READ_BYTES,
        fullToolOutput: true,
      }),
    );
    assertNoLoneSurrogates(detailFull, "subagents.read(fullToolOutput)");
    const fullTools = detailFull.entries.filter(
      (entry): entry is Extract<SubagentEntry, { kind: "tool_call" }> => entry.kind === "tool_call",
    );
    assert.equal(fullTools[0]!.output, outputStraddling1200);
    assert.equal(fullTools[0]!.outputTruncated, false);
    assert.equal(fullTools[1]!.outputTruncated, true);
    assert.equal(fullTools[1]!.output, `${"x".repeat(16_382)}…`);

    // Closing reply and finalReply remain byte-identical after UTF-8 slicing so dedup still matches
    const replyEntry = detailFull.entries.find((e): e is Extract<SubagentEntry, { kind: "reply" }> => e.kind === "reply");
    assert.ok(replyEntry);
    assert.equal(replyEntry.text, detailFull.finalReply);

    // Budget trimmer also preserves UTF-16 surrogate integrity when trimming 4-byte emoji
    const emojiBudgetEntries: SubagentEntry[] = [
      { kind: "tool_call", stepIndex: 1, createdAt: null, name: "run", summary: `${"S".repeat(100)}🚀`, output: "🧪".repeat(800), outputTruncated: false, status: "completed" },
      { kind: "thinking", stepIndex: 2, createdAt: null, text: "🚀".repeat(800) },
      { kind: "reply", stepIndex: 3, createdAt: null, text: "latest intact 🎯" },
    ];
    const budgeted = enforceEntriesTextBudget(emojiBudgetEntries, 1_500);
    assertNoLoneSurrogates(budgeted, "enforceEntriesTextBudget");
    assert.equal(budgeted[2]?.kind === "reply" ? budgeted[2].text : null, "latest intact 🎯");
  },
);

test("Contract B regression: SubagentDetailPane switching summary.conversationId on the same component instance (without changing key) emits exactly one pure 2-key RPC and never leaks previous child's placeholderData", async () => {
  const clientFile = path.join(process.cwd(), "plugins/antigravity-accounts/client/subagents.tsx");
  const source = await readFile(clientFile, "utf8");
  const { code } = await transform(source, {
    loader: "tsx",
    jsx: "automatic",
    format: "cjs",
    target: "es2022",
  });

  const sharedAccounts = await import("../plugins/antigravity-accounts/shared/accounts");
  const sharedSubagents = await import("../plugins/antigravity-accounts/shared/subagents");
  const { createRequire } = await import("node:module");
  const realZod = createRequire(path.join(process.cwd(), "plugins/antigravity-accounts/package.json"))("zod");

  const noop = () => null;
  const MockButton = Object.assign(() => null, { displayName: "Button" });
  const MockSkeleton = Object.assign(() => null, { displayName: "Skeleton" });
  const MockSectionTitle = Object.assign(
    (props: { title?: string; meta?: string | null; trailing?: unknown }) => ({
      type: "SectionTitleFrame",
      props: { title: props.title, meta: props.meta, children: props.trailing },
    }),
    { displayName: "SectionTitle" },
  );
  const MockCard = Object.assign(
    (props: { children?: unknown }) => ({ type: "CardFrame", props: { children: props.children } }),
    { displayName: "Card" },
  );

  // Faithful post-commit React hook scheduler: effects run ONLY when flushEffects() is called after render
  type EffectSlot = { deps?: readonly unknown[]; cleanup?: (() => void) | void };
  type HookState = { states: unknown[]; refs: Array<{ current: unknown }>; effects: EffectSlot[] };
  const instances = new Map<string, HookState>();
  const pendingEffects: Array<{ instKey: string; idx: number; fn: () => (() => void) | void; deps?: readonly unknown[] }> = [];
  let activeInstance = "same-instance";
  let stateIdx = 0;
  let refIdx = 0;
  let effectIdx = 0;

  function beginInstance(name: string) {
    activeInstance = name;
    stateIdx = 0;
    refIdx = 0;
    effectIdx = 0;
    if (!instances.has(name)) instances.set(name, { states: [], refs: [], effects: [] });
  }
  function depsChanged(prev?: readonly unknown[], next?: readonly unknown[]): boolean {
    if (!prev || !next || prev.length !== next.length) return true;
    for (let i = 0; i < next.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  }
  function flushEffects() {
    while (pendingEffects.length > 0) {
      const job = pendingEffects.shift()!;
      const state = instances.get(job.instKey);
      if (!state) continue;
      const prev = state.effects[job.idx];
      if (typeof prev?.cleanup === "function") prev.cleanup();
      const cleanup = job.fn();
      state.effects[job.idx] = { deps: job.deps, cleanup };
    }
  }

  type QueryEntry = { data: unknown; isFetching: boolean; error: Error | null; promise: Promise<unknown> | null };
  const queryStore = new Map<string, QueryEntry>();
  let previousQueryData: unknown = undefined;
  const recordedReadInputs: Array<Record<string, unknown>> = [];
  let readResponder: (input: Record<string, unknown>) => Promise<SubagentDetail> = async () => {
    throw new Error("readResponder not configured");
  };

  const reactMock = {
    jsx: (type: unknown, props: unknown, key?: unknown) => ({ type, props, key }),
    jsxs: (type: unknown, props: unknown, key?: unknown) => ({ type, props, key }),
    Fragment: "Fragment",
    useCallback: (fn: unknown) => fn,
    useRef: (initial: unknown) => {
      const state = instances.get(activeInstance)!;
      const idx = refIdx++;
      if (!state.refs[idx]) state.refs[idx] = { current: initial };
      return state.refs[idx];
    },
    useState: (initial: unknown) => {
      const instKey = activeInstance;
      const state = instances.get(instKey)!;
      const idx = stateIdx++;
      if (!(idx in state.states)) {
        state.states[idx] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      }
      const setState = (next: unknown) => {
        const cur = instances.get(instKey)!;
        cur.states[idx] = typeof next === "function" ? (next as (prev: unknown) => unknown)(cur.states[idx]) : next;
      };
      return [state.states[idx], setState];
    },
    useEffect: (fn: () => (() => void) | void, deps?: readonly unknown[]) => {
      const instKey = activeInstance;
      const state = instances.get(instKey)!;
      const idx = effectIdx++;
      const prev = state.effects[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        pendingEffects.push({ instKey, idx, fn, deps });
      }
    },
  };

  const mod = { exports: {} as Record<string, unknown> };
  runInNewContext(
    code,
    {
      module: mod,
      exports: mod.exports,
      Set,
      Map,
      Date,
      Math,
      Number,
      Array,
      Object,
      require(id: string) {
        if (id === "zod") return realZod;
        if (id === "react" || id === "react/jsx-runtime") return reactMock;
        if (id === "react-native") {
          return {
            Pressable: "Pressable",
            ScrollView: "ScrollView",
            Text: "Text",
            View: "View",
            useWindowDimensions: () => ({ width: 360, height: 800 }),
          };
        }
        if (id === "@tanstack/react-query") {
          return {
            useQuery: (opts: {
              queryKey: readonly unknown[];
              queryFn: () => Promise<unknown>;
              placeholderData?: (prev: unknown) => unknown;
            }) => {
              const key = JSON.stringify(opts.queryKey);
              let entry = queryStore.get(key);
              if (!entry) {
                entry = { data: undefined, isFetching: true, error: null, promise: null };
                queryStore.set(key, entry);
                entry.promise = Promise.resolve(opts.queryFn())
                  .then((data) => {
                    entry!.data = data;
                    entry!.isFetching = false;
                    previousQueryData = data;
                    return data;
                  })
                  .catch((err) => {
                    entry!.error = err as Error;
                    entry!.isFetching = false;
                  });
              }
              const effectiveData =
                entry.data !== undefined
                  ? entry.data
                  : opts.placeholderData
                    ? opts.placeholderData(previousQueryData)
                    : undefined;
              return {
                data: effectiveData,
                isPending: effectiveData === undefined && entry.isFetching,
                isFetching: entry.isFetching,
                isPlaceholderData: entry.data === undefined && effectiveData !== undefined,
                error: entry.error,
                refetch: async () => entry!.promise,
              };
            },
          };
        }
        if (id === "@getpaseo/plugin/client") {
          return {
            useAgent: () => "idle",
            useRpc: () => async (input: Record<string, unknown>) => {
              recordedReadInputs.push(JSON.parse(JSON.stringify(input)));
              return readResponder(input);
            },
            useTabState: (_t: unknown, _s: unknown, def: unknown) => [def, noop],
            useTranslation: () => ({ t: (key: string) => key }),
          };
        }
        if (id === "@getpaseo/plugin/client/ui") {
          return {
            ComposerPill: noop,
            copyText: async () => {},
            Icon: "Icon",
            Markdown: "Markdown",
            Modal: Object.assign(() => null, { Content: () => null }),
            Select: "Select",
            useToast: () => ({ show: noop, error: noop }),
          };
        }
        if (id === "../shared/accounts") return sharedAccounts;
        if (id === "../shared/subagents") return sharedSubagents;
        if (id === "./messages") return { messages: {} };
        if (id === "./quotas") return { useAccounts: () => ({ data: undefined, error: null, isError: false }) };
        if (id === "./ui-kit") {
          return {
            Badge: noop,
            Button: MockButton,
            Card: MockCard,
            Divider: noop,
            Dot: noop,
            EmptyState: noop,
            IconButton: noop,
            Notice: noop,
            PanelHeader: noop,
            PopoverShell: noop,
            SectionTitle: MockSectionTitle,
            Skeleton: MockSkeleton,
            font: { heading: {}, body: {}, small: {}, caption: {}, label: {} },
            kit: () => ({
              c: { fg: "#111", muted: "#666", faint: "#999", accent: "#06f", lineSoft: "#ddd", raised: "#fff", inset: "#f5f5f5", well: "#eee", bg: "#fff", hover: "#eee", press: "#ddd" },
              tone: () => ({ fg: "#9a6700", soft: "#fff8e1", line: "#e5c158" }),
            }),
            mono: () => ({}),
            motion: () => ({}),
            radius: { xs: 4, sm: 6, md: 8, lg: 12 },
            space: { xs: 4, sm: 6, md: 8, lg: 12, xl: 16 },
            tabular: {},
          };
        }
        throw new Error(`Unexpected import: ${id}`);
      },
    },
    { filename: clientFile, timeout: 2_000 },
  );

  const { SubagentDetailPane } = mod.exports as {
    SubagentDetailPane: (props: Record<string, unknown>) => unknown;
  };

  interface RenderedNode {
    type: unknown;
    props: Record<string, unknown>;
    children: RenderedNode[];
  }
  function renderNode(node: unknown, pathKey = "same-instance"): RenderedNode[] {
    if (node == null || typeof node === "boolean") return [];
    if (typeof node === "string" || typeof node === "number") {
      return [{ type: "#text", props: { text: String(node) }, children: [] }];
    }
    if (Array.isArray(node)) {
      return node.flatMap((child, idx) => renderNode(child, `${pathKey}[${idx}]`));
    }
    if (typeof node === "object" && "type" in node && "props" in node) {
      const el = node as { type: unknown; key?: string | number | null; props: Record<string, unknown> };
      const nodeKey = el.key != null ? `${pathKey}:${String(el.key)}` : pathKey;
      if (typeof el.type === "function" && el.type !== MockButton && el.type !== MockSkeleton) {
        beginInstance(nodeKey);
        return renderNode((el.type as (p: Record<string, unknown>) => unknown)(el.props), nodeKey);
      }
      return [{ type: el.type, props: el.props, children: renderNode(el.props.children, nodeKey) }];
    }
    return [];
  }
  function collectAll(nodes: RenderedNode[], predicate: (n: RenderedNode) => boolean, out: RenderedNode[] = []): RenderedNode[] {
    for (const node of nodes) {
      if (predicate(node)) out.push(node);
      collectAll(node.children, predicate, out);
    }
    return out;
  }
  function collectText(nodes: RenderedNode[]): string {
    return collectAll(nodes, (n) => n.type === "#text")
      .map((n) => String(n.props.text ?? ""))
      .join(" ");
  }
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  const theme = {
    colors: {
      surface0: "#fff",
      surface1: "#f8f8f8",
      foreground: "#111",
      foregroundMuted: "#666",
      accent: "#06f",
      statusSuccess: "#16a34a",
      statusWarning: "#d97706",
      statusDanger: "#dc2626",
    },
  };

  const childAId = uuidFor(711);
  const childBId = uuidFor(712);
  const makeChildSummary = (id: string, role: string, promptPreview: string): SubagentDetail["summary"] => ({
    conversationId: id,
    parentConversationId: uuidFor(710),
    depth: 1,
    kind: "swarm",
    role,
    typeName: "swarm",
    model: "gemini-4-carbon-high",
    status: "stopped",
    stepCount: 28,
    toolCallCount: 127,
    outputTokens: 41_100,
    createdAt: "2026-12-25T10:00:00Z",
    updatedAt: "2026-12-25T10:15:00Z",
    promptPreview,
    latestActivity: "done",
  });

  const summaryA = makeChildSummary(childAId, "worker-alpha", "ALPHA_PREVIEW");
  const summaryB = makeChildSummary(childBId, "worker-beta", "BETA_PREVIEW");
  const longPromptA = `CHILD_A_LONG_PROMPT ${"A".repeat(420)}`;
  const deferredB = Promise.withResolvers<SubagentDetail>();

  readResponder = async (input) => {
    if (input.childConversationId === childAId) {
      if (input.maxEntries === 2_000) {
        return {
          summary: summaryA,
          prompt: longPromptA,
          finalReply: "CHILD_A_FINAL_REPLY",
          truncated: false,
          totalEntries: 2,
          byteTruncated: false,
          entryTruncated: false,
          transcriptBytes: 50_000,
          loadedBytes: 50_000,
          canLoadMore: false,
          entries: [
            { kind: "thinking", stepIndex: 1, createdAt: null, text: "CHILD_A_TRACE_ENTRY" },
            { kind: "reply", stepIndex: 2, createdAt: null, text: "CHILD_A_FINAL_REPLY" },
          ],
        };
      }
      return {
        summary: summaryA,
        prompt: longPromptA,
        finalReply: "CHILD_A_FINAL_REPLY",
        truncated: true,
        totalEntries: 156,
        byteTruncated: false,
        entryTruncated: true,
        transcriptBytes: 50_000,
        loadedBytes: 50_000,
        canLoadMore: true,
        entries: [
          { kind: "thinking", stepIndex: 1, createdAt: null, text: "CHILD_A_TRACE_ENTRY" },
          { kind: "reply", stepIndex: 2, createdAt: null, text: "CHILD_A_FINAL_REPLY" },
        ],
      };
    }
    if (input.childConversationId === childBId && input.maxEntries === 360) {
      return {
        summary: summaryB,
        prompt: "CHILD_B_PROMPT",
        finalReply: "CHILD_B_FINAL_REPLY",
        truncated: false,
        totalEntries: 150,
        byteTruncated: false,
        entryTruncated: false,
        transcriptBytes: 40_000,
        loadedBytes: 40_000,
        canLoadMore: false,
        entries: [{ kind: "thinking", stepIndex: 1, createdAt: null, text: "CHILD_B_EARLIER_TRACE" }],
      };
    }
    return deferredB.promise;
  };

  // Render on the EXACT same instance path ("same-instance") without ever changing key
  const renderSameInstance = (summary: SubagentDetail["summary"]) =>
    renderNode(
      {
        type: SubagentDetailPane,
        props: { theme, hostId: "h1", agentId: "agent-1", summary, compact: true },
      },
      "same-instance",
    );

  // 1. Mount Child A, expand its prompt, and expand its trace window to full (2,000 / 16 MiB / fullToolOutput: true)
  renderSameInstance(summaryA);
  flushEffects();
  await flush();
  const treeADefault = renderSameInstance(summaryA);
  flushEffects();
  const expandPromptBtnA = collectAll(treeADefault, (n) => n.type === MockButton && n.props.label === "subagentExpand")[0];
  assert.ok(expandPromptBtnA);
  (expandPromptBtnA.props.onPress as () => void)();
  const loadAllBtnA = collectAll(treeADefault, (n) => n.props.testID === "subagent-load-all")[0];
  assert.ok(loadAllBtnA);
  (loadAllBtnA.props.onPress as () => void)();

  renderSameInstance(summaryA);
  flushEffects();
  await flush();
  const treeAFull = renderSameInstance(summaryA);
  flushEffects();
  assert.ok(collectText(treeAFull).includes("CHILD_A_FINAL_REPLY"));
  assert.ok(collectText(treeAFull).includes("CHILD_A_TRACE_ENTRY"));
  assert.equal(collectAll(treeAFull, (n) => n.type === MockButton && n.props.label === "subagentCollapse").length, 1);

  // 2. Switch directly to Child B on the EXACT same component instance (no key change, before effects flush!)
  const treeBFirstFrame = renderSameInstance(summaryB);

  const callsForB = recordedReadInputs.filter((input) => input.childConversationId === childBId);
  assert.equal(callsForB.length, 1, "switching to Child B without key change must fire exactly one RPC");
  assert.deepEqual(Object.keys(callsForB[0]!), ["agentId", "childConversationId"]);
  assert.deepEqual(callsForB[0], { agentId: "agent-1", childConversationId: childBId });

  // While Child B is pending on first frame, Child A's placeholderData MUST NOT leak into the rendered tree
  const firstFrameText = collectText(treeBFirstFrame);
  assert.ok(firstFrameText.includes("worker-beta"));
  assert.ok(!firstFrameText.includes("CHILD_A_LONG_PROMPT"), "must not leak Child A prompt");
  assert.ok(!firstFrameText.includes("CHILD_A_FINAL_REPLY"), "must not leak Child A finalReply");
  assert.ok(!firstFrameText.includes("CHILD_A_TRACE_ENTRY"), "must not leak Child A trace entries");
  assert.ok(collectAll(treeBFirstFrame, (n) => n.type === MockSkeleton).length > 0, "must show loading skeletons instead of Child A trace");
  assert.equal(collectAll(treeBFirstFrame, (n) => n.props.testID === "subagent-reset-window").length, 0);

  // Post-commit effects flush and re-render must NOT issue a second RPC for Child B
  flushEffects();
  renderSameInstance(summaryB);
  flushEffects();
  assert.equal(
    recordedReadInputs.filter((input) => input.childConversationId === childBId).length,
    1,
    "post-commit effect flush must not trigger a duplicate RPC for Child B",
  );

  // 3. Resolve Child B (truncated) and click "Load earlier" -> advances from DEFAULT (120 -> 360), not Child A's 2,000
  deferredB.resolve({
    summary: summaryB,
    prompt: "CHILD_B_PROMPT",
    finalReply: null,
    truncated: true,
    totalEntries: 150,
    byteTruncated: false,
    entryTruncated: true,
    transcriptBytes: 40_000,
    loadedBytes: 40_000,
    canLoadMore: true,
    entries: [{ kind: "thinking", stepIndex: 1, createdAt: null, text: "CHILD_B_INITIAL_TRACE" }],
  });
  await flush();
  const treeBLoaded = renderSameInstance(summaryB);
  flushEffects();
  assert.ok(collectText(treeBLoaded).includes("CHILD_B_INITIAL_TRACE"));
  const loadEarlierBtnB = collectAll(treeBLoaded, (n) => n.props.testID === "subagent-load-earlier")[0];
  assert.ok(loadEarlierBtnB);
  (loadEarlierBtnB.props.onPress as () => void)();
  renderSameInstance(summaryB);
  flushEffects();
  await flush();
  assert.deepEqual(recordedReadInputs.at(-1), {
    agentId: "agent-1",
    childConversationId: childBId,
    maxEntries: 360,
    maxBytes: 4 * 1024 * 1024,
  });

  // 4. Switching back B -> A on the same instance also starts fresh with pure 2-key payload and no Child B leak
  queryStore.clear();
  const countABeforeReturn = recordedReadInputs.filter((input) => input.childConversationId === childAId).length;
  const treeAReturnFirstFrame = renderSameInstance(summaryA);
  const callsAAfterReturn = recordedReadInputs.filter((input) => input.childConversationId === childAId).slice(countABeforeReturn);
  assert.equal(callsAAfterReturn.length, 1);
  assert.deepEqual(Object.keys(callsAAfterReturn[0]!), ["agentId", "childConversationId"]);
  assert.ok(!collectText(treeAReturnFirstFrame).includes("CHILD_B_EARLIER_TRACE"));
});
