import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { AccountStore, sessionChoice } from "../plugins/antigravity-accounts/server/accounts";
import { Profiles } from "../plugins/antigravity-accounts/server/profiles";
import { quotaSource } from "../plugins/antigravity-accounts/server/quota";
import { answerText, compactTool, questionOf } from "../plugins/antigravity-accounts/shared/tools";
import { ACCOUNT, LAUNCH_HOME, LEGACY_RUNTIME, PENDING, SYSTEM } from "../plugins/antigravity-accounts/shared/accounts";

test("imports saved accounts and quota dates and reports the daemon's system account", async () => {
  const root = await mkdtemp(join(tmpdir(), "paseo-kit-agy-"));
  try {
    const data = join(root, "antigravity-accounts");
    await mkdir(data);
    const profile = "a01234567";
    const observedAt = "2026-04-17T01:02:03Z";
    await writeFile(join(data, "accounts.json"), JSON.stringify({
      version: 1, systemLabel: "Primary", defaultAccountId: profile, order: [profile, SYSTEM],
      accounts: [{ id: profile, label: "Secondary", note: "Test" }],
    }));
    await writeFile(join(data, "status.json"), JSON.stringify({
      default: { checkedAt: observedAt, plan: { name: "Fixture Ultra" }, quota: [{
        name: "Gemini", buckets: [
          { id: "five", name: "5 Hours", window: "5h", remainingFraction: 0.75, resetTime: null },
        ],
      }] },
    }));
    const profiles = new Profiles(data, join(root, "gemini"));
    const store = new AccountStore(profiles);
    assert.equal((await store.view(await store.read())).entries[0].availability, "unverified");
    assert.equal(await store.preferred(undefined), SYSTEM);
    await assert.rejects(store.selectable(profile), /Sign in/);
    const source = quotaSource(store);
    assert.deepEqual((await source.discover({ kind: "global" })).map(({ label }) => label), ["Secondary", "Primary"]);
    const saved = await source.fetch({ id: SYSTEM });
    assert.equal(saved.status, "available");
    if (saved.status === "available") {
      assert.equal(saved.observedAt, observedAt);
      assert.equal(saved.windows[0].usedPct, 25);
    }
    assert.equal((await source.fetch({ id: profile })).status, "unavailable");
    const scope = { kind: "session", provider: "antigravity", env: { [LAUNCH_HOME]: profiles.home(profile) } } as const;
    assert.deepEqual((await source.discover(scope)).map(({ label }) => label), ["Secondary"]);
    assert.deepEqual(await source.discover({ ...scope, provider: "codex" }), []);

    const home = profiles.home(profile);
    await mkdir(join(home, ".gemini", "antigravity-cli"), { recursive: true });
    const auth = join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token");
    const wrong = join(root, "outside");
    await writeFile(wrong, "synthetic fixture", { mode: 0o600 });
    await symlink(wrong, auth);
    assert.equal(await profiles.ready(profile), false);
    await rm(auth);
    await writeFile(auth, "synthetic fixture", { mode: 0o600 });
    assert.equal(await profiles.ready(profile), true);
    await store.edit({ action: "rename", accountId: profile, label: "Backup", note: "" });
    assert.equal((await new AccountStore(profiles).read()).accounts[0].label, "Backup");
    assert.equal(await store.preferred(undefined), profile);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("keeps a queued account separate from the effective migrated binding", () => {
  assert.deepEqual(sessionChoice({
    [ACCOUNT]: SYSTEM, [PENDING]: { accountId: "a02468ace" },
    [LEGACY_RUNTIME]: { forAccount: SYSTEM, accountId: "a12345678" },
  }), { effective: "a12345678", next: "a02468ace" });
});

test("adapts AGY questions and task states without taking over a different tool's input", () => {
  const item = {
    name: "ask_question", callId: "question-1", status: "running", detail: { type: "unknown", input: {
      questions: JSON.stringify([
        { question: "Transport?", options: ["[Recommended] Local", "Remote"] },
        { question: "Which parts?", options: ["Cache", "Tracking"], is_multi_select: true },
      ]),
    } },
  };
  const card = questionOf(item);
  assert.ok(card);
  assert.equal(answerText(card.questions, [[0], [0, 1]], ["", "Layout"]), "1. Local\n2. Cache; Tracking; Layout");
  assert.equal(questionOf({ ...item, detail: { type: "unknown", input: {
    questions: [{ question: "Other provider", header: "Category", options: [{ label: "Option" }] }],
  } } }), null);
  const task = compactTool({ name: "update_steps", callId: "steps", status: "completed", detail: { type: "unknown",
    input: { steps: [{ title: "Done", status: "done" }] } } });
  assert.deepEqual(task?.steps, [{ title: "Done", status: "done" }]);
});

test("Orchestrator presets pick only installed model variants", async () => {
  const { selectPreset, supportsVariant } = await import("../plugins/antigravity-accounts/shared/orchestrator");
  const models = ["gemini-4-neon-xhigh", "gemini-4-hydrogen-medium", "gemini-4-carbon-high"];
  assert.deepEqual(selectPreset(models, "quality"), { planner: "gemini-4-neon-xhigh", executor: null });
  assert.deepEqual(selectPreset(models, "balanced"), { planner: "gemini-4-carbon-high", executor: "gemini-4-hydrogen-medium" });
  assert.equal(selectPreset(["unrelated"], "quality"), null);
  assert.equal(supportsVariant(models, "antigravity/gemini-4-hydrogen"), true);
  assert.equal(supportsVariant(models, "gemini-4-hydrogen-high"), false);
});
