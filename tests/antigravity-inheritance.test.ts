import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import contribute from "../plugins/antigravity-accounts/index.server";
import { AccountStore } from "../plugins/antigravity-accounts/server/accounts";
import { paths, Profiles, isAgyAcpCommand } from "../plugins/antigravity-accounts/server/profiles";
import { ACCOUNT, CREATED_MODEL, INITIAL_ROUTE, LAUNCH_HOME, LEGACY_RUNTIME, MANUAL_ACCOUNT, PENDING, SYSTEM } from "../plugins/antigravity-accounts/shared/accounts";

test("the first provider open binds implicit AGY children, aliases and grandchildren to the parent's effective account", async t => {
  const home = await mkdtemp(join(tmpdir(), "paseo-inheritance-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const previous = process.env.PASEO_HOME;
  const previousGemini = process.env.GEMINI_DIR;
  process.env.PASEO_HOME = home;
  process.env.GEMINI_DIR = join(home, "fixture-gemini");
  t.after(() => { if (previous === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous; });
  t.after(() => { if (previousGemini === undefined) delete process.env.GEMINI_DIR; else process.env.GEMINI_DIR = previousGemini; });
  const { data, gemini } = paths(home, join(home, "fixture-gemini"));
  const profiles = new Profiles(data, gemini);
  const accounts = new AccountStore(profiles);
  await accounts.edit({ action: "add", label: "Account 2" });
  const second = (await accounts.read()).accounts.find(a => a.id !== SYSTEM)!.id;
  const tokenDir = join(profiles.home(second), ".gemini", "antigravity-cli");
  await mkdir(tokenDir, { recursive: true, mode: 0o700 });
  await writeFile(join(tokenDir, "token.json"), "test-only", { mode: 0o600 });
  const settingsFile = join(tokenDir, "settings.json");
  const nativeSettings = JSON.stringify({ other: true, orchestrator: { planner: "native-planner", executor: "native-executor" } });
  await writeFile(settingsFile, nativeSettings, { mode: 0o600 });
  // Old Kit overrides must no longer overwrite settings managed by AGY.
  await writeFile(join(tokenDir, "..", "..", "..", "orchestrator.json"), JSON.stringify({
    choice: { planner: "old-kit-planner", executor: null },
  }), { mode: 0o600 });
  await writeFile(join(home, "config.json"), JSON.stringify({ agents: { providers: {
    "research-carbon": { extends: "antigravity/gemini-4-carbon" },
    "agy-acp": { extends: "acp", command: ["/opt/bin/agy", "acp"] },
    "agy-env": { extends: "acp", command: ["/usr/bin/env", "AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1", "agy", "acp"] },
    "agy-env-opts": { extends: "acp", command: ["env", "-i", "-u", "GEMINI_API_KEY", "--", "FOO=bar", "/opt/bin/agy", "acp", "--stdio"] },
    "agy-win": { extends: "acp", command: ["C:\\Tools\\agy.exe", "acp"] },
    "agy-cmd": { extends: "acp", command: ["agy.cmd", "acp"] },
    "other-acp": { extends: "acp", command: ["/opt/bin/unrelated", "acp"] },
    "env-other": { extends: "acp", command: ["/usr/bin/env", "AGY=1", "codex", "acp"] },
    "env-unset-agy": { extends: "acp", command: ["env", "-u", "agy", "other", "acp"] },
    "agy-no-acp": { extends: "acp", command: ["env", "AGY_MODE=acp", "agy", "--version"] },
    "loop-a": { extends: "loop-b" }, "loop-b": { extends: "loop-a" },
  } } }));
  type Agent = {
    id: string;
    provider: string;
    metadata: Record<string, unknown>;
    labels: Record<string, string>;
    model: string;
    internal?: boolean;
    archivedAt?: string | null;
    persistence?: { provider: string; sessionId: string } | null;
    runtimeInfo?: { provider: string; sessionId: string | null };
  };
  type Request = { agentId: string; provider: string; config: { provider: string; model: string }; reason: string; purpose: string;
    env: Record<string, string>; metadata: Agent["metadata"]; labels: Agent["labels"] };
  const agents = new Map<string, Agent>();
  const timelines = new Map<string, { entries: Array<{ item: Record<string, unknown> }> }>();
  const context = { paseo: { agents: { ref(id: string) { return {
    address: { serverId: "local", agentId: id }, refresh: async () => (agents.has(id) ? { agent: agents.get(id) } : null),
    setMetadata: async (patch: Record<string, unknown>) => Object.assign(agents.get(id)!.metadata, patch),
    timeline: {
      refetch: async () => timelines.get(id) ?? { entries: [] },
    },
  }; } } } };
  const hooks = new Map<string, (event: unknown, ctx: typeof context) => Promise<unknown>>();
  const handlers = new Map<string, Function>();
  const off = contribute({
    registerSettings: () => ({}), registerUsageSource() {}, handle(contract: { name: string }, handler: Function) { handlers.set(contract.name, handler); },
    addHook(name: string, handler: NonNullable<ReturnType<typeof hooks.get>>) { hooks.set(name, handler); return () => {}; },
    on(name: string) { throw new Error(`Deprecated server.on(${name}) should not be used`); },
    before(name: string) { throw new Error(`Deprecated server.before(${name}) should not be used`); },
  } as unknown as Parameters<typeof contribute>[0]);
  t.after(off);
  for (const name of [
    "agent.create.before",
    "agent.open.before",
    "agent.create.after",
    "agent.turn.before",
    "agent.turn.after",
    "agent.close.after",
    "agent.archive.after",
  ]) {
    assert.ok(hooks.has(name), `Expected addHook(${name}) to be registered`);
  }
  async function open(id: string, parent?: Agent, selected?: string, provider = "research-carbon", parentHost = "local") {
    const req: Request = { agentId: id, provider, config: { provider, model: "gemini-4-carbon" }, env: {}, reason: "create",
      purpose: "interactive", labels: {}, metadata: selected ? { [ACCOUNT]: selected } : {} };
    const created = (await hooks.get("agent.create.before")!({ request: req }, context) as Request | undefined) ?? req;
    const labels = parent ? { "paseo.parent-agent-id": parent.id, "paseo.parent-server-id": parentHost } : {};
    Object.assign(created.labels, labels);
    const launched = (await hooks.get("agent.open.before")!({ request: created }, context) as Request | undefined) ?? created;
    const a = { id, provider, metadata: created.metadata, labels: created.labels, model: req.config.model };
    agents.set(id, a);
    return { agent: a, profile: launched.env[LAUNCH_HOME] };
  }
  const signin = profiles.home(second);
  const parent = await open("parent", undefined, second);
  assert.equal(parent.profile, signin);
  await assert.rejects(handlers.get("accounts.sign-out")!({ accountId: second }, context), /Wait/);
  await assert.rejects(handlers.get("accounts.edit")!({ action: "remove", accountId: second }, context), /Wait/);
  parent.agent.metadata[PENDING] = SYSTEM;
  const implicit = await open("child", parent.agent);
  assert.equal(implicit.profile, signin);
  const grand = await open("grand", implicit.agent, undefined, "agy-acp");
  assert.equal(grand.profile, signin);
  const createdPromise = hooks.get("agent.create.after")!({ agent: implicit.agent }, context);
  assert.ok(createdPromise instanceof Promise);
  await createdPromise;
  assert.equal(implicit.agent.metadata[ACCOUNT], second);
  assert.equal(implicit.agent.metadata[INITIAL_ROUTE], null);
  parent.agent.metadata[ACCOUNT] = SYSTEM;
  const resumed = await hooks.get("agent.open.before")!({ request: { ...implicit.agent, agentId: "child", reason: "resume",
    purpose: "interactive", env: {}, config: { provider: implicit.agent.provider, model: implicit.agent.model } } }, context) as Request | undefined;
  assert.equal(resumed?.env[LAUNCH_HOME], signin);
  const closePromise = hooks.get("agent.close.after")!({ agent: implicit.agent }, context);
  assert.ok(closePromise instanceof Promise);
  await closePromise;
  const archivePromise = hooks.get("agent.archive.after")!({ agent: implicit.agent, archivedAt: "2026-12-14T00:00:00Z" }, context);
  assert.ok(archivePromise instanceof Promise);
  await archivePromise;
  parent.agent.metadata[ACCOUNT] = second;
  assert.equal((await open("override", parent.agent, SYSTEM)).profile, undefined);
  assert.equal((await open("another-root")).profile, undefined);
  assert.equal((await open("remote", parent.agent, undefined, "agy-acp", "different-daemon")).profile, undefined);
  assert.equal((await open("explicit-auto", parent.agent, "auto")).profile, undefined);
  const other = await open("other", parent.agent, undefined, "other-acp");
  assert.deepEqual(other.agent.metadata, {});
  assert.equal((await open("other-parent", other.agent)).profile, undefined);
  assert.equal(await profiles.manages("loop-a"), false);
  assert.equal(await readFile(settingsFile, "utf8"), nativeSettings);

  // Wrapper command recognition for env / .exe / .cmd ACP aliases
  assert.equal(await profiles.manages("agy-env"), true);
  assert.equal(await profiles.manages("agy-env-opts"), true);
  assert.equal(await profiles.manages("agy-win"), true);
  assert.equal(await profiles.manages("agy-cmd"), true);
  assert.equal(await profiles.manages("env-other"), false);
  assert.equal(await profiles.manages("env-unset-agy"), false);
  assert.equal(await profiles.manages("agy-no-acp"), false);
  assert.equal(isAgyAcpCommand(["/usr/bin/env", "FOO=1", "agy", "acp"]), true);
  assert.equal(isAgyAcpCommand(["env", "-u", "agy", "other", "acp"]), false);

  // agent.create.before strips residual antigravity-accounts.* metadata on non-AGY providers while preserving unrelated keys
  const pollutedCodexReq: Request = {
    agentId: "codex-polluted",
    provider: "codex",
    config: { provider: "codex", model: "gpt-5" },
    env: {},
    reason: "create",
    purpose: "interactive",
    labels: {},
    metadata: {
      [ACCOUNT]: second,
      [PENDING]: SYSTEM,
      [LEGACY_RUNTIME]: second,
      [INITIAL_ROUTE]: "default",
      [CREATED_MODEL]: "gemini-4-carbon",
      [MANUAL_ACCOUNT]: true,
      "linear.issue": "LIN-42",
    },
  };
  const cleanedCodex = await hooks.get("agent.create.before")!({ request: pollutedCodexReq }, context) as Request | undefined;
  assert.ok(cleanedCodex);
  assert.deepEqual(cleanedCodex.metadata, { "linear.issue": "LIN-42" });

  // Clean non-AGY creation returns unchanged
  const cleanGrokReq: Request = {
    agentId: "grok-clean",
    provider: "grok",
    config: { provider: "grok", model: "grok-4" },
    env: {},
    reason: "create",
    purpose: "interactive",
    labels: {},
    metadata: { "linear.issue": "LIN-43" },
  };
  assert.equal(await hooks.get("agent.create.before")!({ request: cleanGrokReq }, context), undefined);

  // tools.tasks returns quiet { steps: [] } for missing, internal, and non-AGY sessions, while still allowing archived AGY sessions
  agents.set("codex-session", { id: "codex-session", provider: "codex", metadata: {}, labels: {}, model: "gpt-5" });
  agents.set("internal-agy", { id: "internal-agy", provider: "antigravity", internal: true, metadata: {}, labels: {}, model: "gemini-4-neon" });
  agents.set("archived-agy", {
    id: "archived-agy",
    provider: "antigravity",
    archivedAt: "2026-12-14T00:00:00Z",
    metadata: {},
    labels: {},
    model: "gemini-4-neon",
  });
  timelines.set("archived-agy", {
    entries: [
      {
        item: {
          type: "tool_call",
          name: "update_steps",
          callId: "call-archived",
          status: "completed",
          detail: {
            type: "unknown",
            input: { steps: JSON.stringify([{ title: "Archived step", status: "done" }]) },
            output: "OK",
          },
        },
      },
    ],
  });
  assert.deepEqual(await handlers.get("tools.tasks")!({ agentId: "missing-session" }, context), { steps: [] });
  assert.deepEqual(await handlers.get("tools.tasks")!({ agentId: "codex-session" }, context), { steps: [] });
  assert.deepEqual(await handlers.get("tools.tasks")!({ agentId: "internal-agy" }, context), { steps: [] });
  assert.deepEqual(await handlers.get("tools.tasks")!({ agentId: "archived-agy" }, context), {
    steps: [{ title: "Archived step", status: "done" }],
  });
});
