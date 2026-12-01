import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { AccountStore, sessionChoice } from "../plugins/antigravity-accounts/server/accounts";
import { LoginSessions } from "../plugins/antigravity-accounts/server/login";
import { LiveQuota } from "../plugins/antigravity-accounts/server/live-quota";
import { Orchestrator } from "../plugins/antigravity-accounts/server/orchestrator";
import { Profiles } from "../plugins/antigravity-accounts/server/profiles";
import { quotaSource } from "../plugins/antigravity-accounts/server/quota";
import { pickAccount } from "../plugins/antigravity-accounts/server/routing";
import { compactTool } from "../plugins/antigravity-accounts/shared/tools";
import { account, ACCOUNT, LAUNCH_HOME, LEGACY_RUNTIME, PENDING, SYSTEM } from "../plugins/antigravity-accounts/shared/accounts";
import { defaultRouting } from "../plugins/antigravity-accounts/shared/routing";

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

test("leaves ACP questions to Paseo and still adapts AGY task lists", () => {
  assert.equal(compactTool({ name: "ask_question", callId: "question", status: "running",
    detail: { type: "unknown", input: { questions: [{ question: "Choose", options: ["A", "B"] }] } } }), null);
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
test("reads verified profile quota and plan through agy and shares the reading with native Usage", async () => {
  const root = await mkdtemp(join(tmpdir(), "paseo-agy-quota-"));
  const profile = "a012a6789";
  const executable = join(root, "fixture.cjs");
  const failure = join(root, "fail");
  class QuotaProfiles extends Profiles {
    override async prepareLogin(id: string, args: string[]) {
      assert.equal(id, profile);
      return [process.execPath, executable, failure, ...args];
    }
  }
  const profiles = new QuotaProfiles(root, join(root, "gemini"));
  const store = new AccountStore(profiles);
  const live = new LiveQuota(store, () => false);
  try {
    const home = join(profiles.home(profile), ".gemini", "antigravity-cli");
    await mkdir(home, { recursive: true, mode: 0o700 });
    await writeFile(join(home, "antigravity-oauth-token"), "inert profile marker", { mode: 0o600 });
    await writeFile(join(root, "accounts.json"), JSON.stringify({ accounts: [{ id: profile, label: "Ultra" }] }), { mode: 0o600 });
    await writeFile(executable, String.raw`
const [fail, command, ...args] = process.argv.slice(2);
const fs = require("node:fs");
if (command === "-p") {
  require("node:assert/strict").deepEqual(args, ["/usage", "--output-format", "json"]);
  if (fs.existsSync(fail)) {
    process.stderr.write("dial tcp: lookup oauth2.googleapis.com: no such host\n");
    process.exit(1);
  }
  console.log(JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [
    { name: "Gemini Models", buckets: [
      { id: "weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0, reset_time: "2031-05-05T00:00:00Z" },
      { id: "5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.62, reset_time: "1970-01-01T00:00:00Z" },
      { id: "daily", name: "Daily limit", window: "daily", disabled: true },
    ] },
    { name: "Claude and GPT models", buckets: [
      { id: "weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.91 },
    ] },
  ] } } }));
} else if (command === "acp") {
  require("node:readline").createInterface({input:process.stdin}).on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (method === "initialize") console.log(JSON.stringify({id, result:{
      agentCapabilities:{_meta:{antigravity:{tier:true}}}, authMethods:[{id:"oauth-personal"}],
    }}));
    if (method === "authenticate" && params.methodId === "oauth-personal") console.log(JSON.stringify({id, result:{
      _meta:{antigravity:{tier:{id:"ultra", name:"Google AI Ultra"}}},
    }}));
  });
}
`, { mode: 0o600 });
    const running = live.refresh(profile);
    assert.equal(live.refresh(profile), running);
    const reading = await running;
    assert.equal(reading.issue, undefined);
    assert.equal(reading.quota?.plan, "Google AI Ultra");
    assert.deepEqual(reading.quota?.windows.map(({ remaining }) => remaining), [0, 0.62, 0.91]);
    assert.equal(reading.quota?.windows[1].resetAt, null);
    const report = await quotaSource(store, live).fetch({ id: profile });
    assert.equal(report.status, "available");
    if (report.status === "available") assert.equal(report.windows[0].remainingPct, 0);
    assert.equal((await new AccountStore(profiles).read()).accounts.find(({ id }) => id === profile)?.quota?.source, "agy");
    await writeFile(failure, "", { mode: 0o600 });
    const failed = await live.refresh(profile, true);
    assert.equal(failed.issue, "network");
    assert.equal(failed.quota?.observedAt, reading.quota?.observedAt);
  } finally {
    live.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("routes only to an eligible account with room in the requested model pool", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  const budget = (gemini: number, other: number, reset: string) => ({
    observedAt: new Date(now).toISOString(), plan: null, source: "agy",
    windows: [["Gemini Models", gemini], ["Claude and GPT models", other]].map(([pool, remaining]) => ({
      id: "weekly", pool, label: "Weekly", period: "weekly", remaining, resetAt: reset,
    })),
  });
  const profile = "a01234567";
  const system = account.parse({ id: SYSTEM, availability: "system", label: "Primary", note: "",
    quota: budget(0, 0.96, "2026-11-30T12:00:00Z") });
  const ultra = account.parse({ id: profile, availability: "ready", label: "Ultra", note: "",
    quota: budget(0.84, 0.66, "2026-12-01T12:00:00Z"), models: ["gemini-4-neon-xhigh", "claude-opus-5-5-high"] });
  const entries = [system, ultra];
  assert.equal(pickAccount(entries, "gemini-4-neon", defaultRouting, undefined, undefined, now), profile);
  assert.equal(pickAccount(entries, "claude-opus-5-5-high", { ...defaultRouting, strategy: "quota" }, undefined, undefined, now), SYSTEM);
  assert.equal(pickAccount([system, { ...ultra, manualOnly: true }], "gemini-4-neon", defaultRouting, undefined, undefined, now), undefined);
  assert.equal(pickAccount(entries, "gemini-4-neon", defaultRouting, undefined, 0.2, now), profile);
  assert.equal(pickAccount(entries, "gemini-4-neon", defaultRouting, undefined, 0.2, now + 6 * 60_000), undefined);
});

test("profile Orchestrator inherits global choices, keeps an override, and can inherit again", async () => {
  const root = await mkdtemp(join(tmpdir(), "paseo-agy-orchestrator-"));
  const id = "a01234567";
  const profiles = new Profiles(root, join(root, "global-gemini"));
  const controls = new Orchestrator(profiles);
  try {
    const file = join(profiles.home(id), ".gemini", "antigravity-cli", "settings.json");
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(file, JSON.stringify({ other: true }), { mode: 0o600 });
    await controls.edit(SYSTEM, { planner: "gemini-4-neon-xhigh" });
    await controls.apply(id);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { other: true, orchestrator: { planner: "gemini-4-neon-xhigh" } });
    await controls.edit(id, { planner: "gemini-4-carbon-high" });
    await controls.edit(SYSTEM, { planner: "gemini-4-hydrogen-medium" });
    await controls.apply(id);
    assert.equal((await controls.read(id)).planner, "gemini-4-carbon-high");
    await controls.edit(id, {}, true);
    assert.equal((await controls.read(id)).planner, "gemini-4-hydrogen-medium");
  } finally {
    controls.stop();
    await rm(root, { recursive: true, force: true });
  }
});
test("a slow AGY account keeps its dated quota while another updates, and a late tier cannot hold up Usage", async () => {
  const root = await mkdtemp(join(tmpdir(), "kit-quota-timing-"));
  const slow = "a01234567", fast = "a12345678";
  const gate = join(root, "resume");
  const program = join(root, "fixture.cjs");
  class TwoProfiles extends Profiles {
    override async ready() { return true; }
    override async prepareLogin(id: string, args: string[]) { return [process.execPath, program, id, ...args]; }
  }
  const profiles = new TwoProfiles(root, join(root, "gemini"));
  const store = new AccountStore(profiles);
  const live = new LiveQuota(store, () => false, { warmWaitMs: 35, coldWaitMs: 2000, printMs: 5000, retryMs: 10 });
  const source = quotaSource(store, live);
  try {
    for (const id of [slow, fast]) await mkdir(profiles.home(id), { recursive: true });
    await writeFile(join(root, "accounts.json"), JSON.stringify({ accounts: [{ id: slow, label: "Slow" }, { id: fast, label: "Fast" }] }));
    const previous = { source: "agy" as const, observedAt: "2026-01-01T12:00:00.000Z", plan: "Pro",
      windows: [{ id: "w", pool: "Gemini", label: "Weekly", period: "weekly", remaining: 0.25, resetAt: null }] };
    await store.recordQuota(slow, previous);
    await writeFile(program, `
      const fs = require("node:fs");
      const [id, cmd] = process.argv.slice(2);
      if (cmd === "acp") {
        const timer = setInterval(() => { if(fs.existsSync(${JSON.stringify(gate + "-plan")})) { clearInterval(timer); } }, 20);
      } else {
        const timer = setInterval(() => {
          if (id === ${JSON.stringify(slow)} && !fs.existsSync(${JSON.stringify(gate)})) return;
          clearInterval(timer);
          console.log(JSON.stringify({status:"SUCCESS", command:{name:"usage",data:{groups:[{name:"Gemini",buckets:[
            {id:"w",name:"Weekly",window:"weekly",remaining_fraction:id===${JSON.stringify(slow)} ? 0 : .81}]}]}}}));
        }, 15);
      }`);
    const [warm, cold] = await Promise.all([source.fetch({ id: slow }), source.fetch({ id: fast })]);
    assert.equal(warm.status, "available"); assert.equal(cold.status, "available");
    if (warm.status !== "available" || cold.status !== "available") return;
    assert.equal(warm.windows[0].remainingPct, 25);
    assert.equal(warm.observedAt, previous.observedAt);
    assert.equal(warm.details?.[0].id, "last-refresh");
    assert.equal(cold.windows[0].remainingPct, 81);
    assert.equal(cold.details, undefined);
    await writeFile(gate, "");
    await writeFile(gate + "-plan", "");
    const fresh = await live.refresh(slow);
    assert.equal(fresh.quota?.windows[0].remaining, 0);
    assert.notEqual(fresh.quota?.observedAt, previous.observedAt);
    assert.equal((await live.refresh(fast)).quota?.windows[0].remaining, 0.81);

    // No snapshot yet: return a retryable status within the host budget and let the same read finish.
    await rm(gate);
    await store.recordQuota(slow, null);
    live.invalidate(slow);
    const short = new LiveQuota(store, () => false, { warmWaitMs: 20, coldWaitMs: 40, printMs: 5000, retryMs: 10 });
    try {
      assert.equal((await quotaSource(store, short).fetch({ id: slow })).status, "error");
      await writeFile(gate, "");
      assert.equal((await short.refresh(slow)).quota?.windows[0].remaining, 0);
    } finally { await short.cancel(slow); }
  } finally {
    await Promise.all([live.cancel(fast), live.cancel(slow)]);
    await rm(root, { recursive: true, force: true });
  }
});
