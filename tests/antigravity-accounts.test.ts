import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { AccountStore, sessionChoice } from "../plugins/antigravity-accounts/server/accounts";
import { LoginSessions } from "../plugins/antigravity-accounts/server/login";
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

const loginFixture = String.raw`
const { writeFileSync } = require("node:fs");
const [file, mode] = process.argv.slice(1);
const link = "https://accounts.google.com/o/oauth2/auth?client_id=fixture&" +
  "redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=test-state&access_type=offline";
const boundary = link.indexOf("&access_type");
process.stdout.write(link.slice(0, boundary));
setTimeout(() => process.stdout.write(link.slice(boundary) + "\n"), 30);

process.stdin.setEncoding("utf8");
process.stdin.on("end", () => process.exit(6));
let input = "";
process.stdin.on("data", (chunk) => {
  input += chunk;
  if (!input.includes("\n")) return;
  if (input.trim() !== "fixture/code+~value") return process.exit(7);
  setTimeout(() => {
    if (mode === "reject") {
      process.stderr.write('couldn\'t log in: token exchange failed: oauth2: "invalid_grant" fixture/code+~value\n');
      process.exit(8);
    }
    if (mode === "dns") {
      process.stderr.write('couldn\'t log in: token exchange failed: proxyconnect tcp: dial tcp: lookup proxy.fixture on [::1]:53: connection refused\n');
      process.exit(1);
    }
    if (mode === "sign-in") writeFileSync(file, "synthetic isolated sign-in", { mode: 0o600 });
    process.exit(0);
  }, 60);
});
`;

class LoginFixtureProfiles extends Profiles {
  constructor(data: string, private readonly scenario: "sign-in" | "no-write" | "reject" | "dns") {
    super(data, join(data, "gemini"));
  }

  token(profile: string) {
    return join(this.home(profile), ".gemini", "antigravity-cli", "antigravity-oauth-token");
  }

  override async prepareLogin(profile: string) {
    const file = this.token(profile);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    return [process.execPath, "-e", loginFixture, file, this.scenario];
  }
}

test("finishes a split Google prompt with the matching HTTPS callback and keeps stdin open", async () => {
  const root = await mkdtemp(join(tmpdir(), "paseo-agy-login-submit-"));
  const profiles = new LoginFixtureProfiles(root, "sign-in");
  const logins = new LoginSessions(profiles);
  try {
    const profile = "a012a6789";
    const pending = await logins.start(profile);
    assert.equal(new URL(pending.url).searchParams.get("access_type"), "offline");
    const callback = new URL("https://antigravity.google/oauth-callback");
    callback.searchParams.set("code", "fixture/code+~value");
    callback.searchParams.set("state", "other-attempt");
    assert.deepEqual(await logins.finish(pending.id, callback.href), { ok: false, issue: "different-attempt" });
    callback.searchParams.set("state", "test-state");
    assert.equal(await logins.finish(pending.id, callback.href), undefined);
    assert.equal(await profiles.ready(profile), true);
  } finally {
    logins.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("reports sign-in failures without exposing output or treating an unchanged login file as success", async () => {
  const root = await mkdtemp(join(tmpdir(), "paseo-agy-login-error-"));
  const profile = "a012a6789";
  try {
    for (const [scenario, issue] of [["no-write", "credentials-not-saved"], ["reject", "code-rejected"], ["dns", "dns"]] as const) {
      const profiles = new LoginFixtureProfiles(join(root, scenario), scenario);
      const logins = new LoginSessions(profiles);
      try {
        const pending = await logins.start(profile);
        await writeFile(profiles.token(profile), "previous isolated sign-in", { mode: 0o600 });
        assert.deepEqual(await logins.finish(pending.id, "fixture%2Fcode%2B~value"), { ok: false, issue });
        await assert.rejects(logins.finish(pending.id, "fixture/code+~value"), /expired/);
        assert.equal(await profiles.ready(profile), true);
      } finally {
        logins.stop();
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
