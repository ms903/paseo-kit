import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readColabCommand, StatusError } from "../plugins/colab-status/server/command";
import { createColabSampler, parseStatus } from "../plugins/colab-status/server/sampler";

const ep = "private-endpoint";
const one = {
  account: "ultra", balance: 42.75, rate_per_hour: 3.5,
  sessions: [{ endpoint: ep, session: "train-01", managed: true }, { endpoint: "external", session: "?", managed: false }],
  leases: [
    { endpoint: "released", session: "train-01", gpu: "T4" },
    { endpoint: ep, session: "train-01", gpu: "A100", high_mem: true, created_at: 10, owner: "private-owner" },
    { endpoint: null, session: "still-starting", gpu: "H100" },
  ],
};
const two = { account: "pro", balance: 0, rate_per_hour: 0, sessions: [], leases: [] };

test("Colab counts live endpoints, matches metadata by endpoint, and only exposes display fields", () => {
  const snapshot = parseStatus(JSON.stringify([one, two]), 20000);
  assert.deepEqual(snapshot.accounts[0], {
    name: "ultra", balance: 42.75, rate: 3.5, usageAt: 20000, machinesAt: 20000, issue: null,
    machines: [
      { name: "train-01", managed: true, accelerator: "A100", highMemory: true, startedAt: 10000 },
      { name: null, managed: false, accelerator: null, highMemory: false, startedAt: null },
    ],
  });
  assert.equal(snapshot.accounts[1].balance, 0);
  assert.deepEqual(snapshot.accounts[1].machines, []);
  assert.doesNotMatch(JSON.stringify(snapshot), /private-|still-starting|released|external/);
});

test("Colab only joins an unbound lease by name and does not count the same endpoint twice", () => {
  const machine = { endpoint: "ep", session: "worker", managed: true };
  const account = { ...two, sessions: [machine, machine], leases: [{ endpoint: null, session: "worker", tpu: "V6E1" }] };
  const seen = parseStatus(JSON.stringify([account]), 1).accounts[0];
  assert.deepEqual(seen.machines?.map(entry => entry.accelerator), ["V6E1"]);
});

test("Colab retains the age of each last successful measure when only one source fails", () => {
  const old = parseStatus(JSON.stringify([one, two]), 10000);
  const current = parseStatus(JSON.stringify([
    { ...one, sessions: undefined, balance: 15, error: "private-diagnostic" },
    { account: "pro", sessions: [], error: "pro: run colab-ctl setup-auth -a pro" },
  ]), 20000, old);
  assert.deepEqual(current.accounts.map(a => [a.balance, a.usageAt, a.machines?.length, a.machinesAt, a.issue]), [
    [15, 20000, 2, 10000, "unavailable"], [0, 10000, 0, 20000, "auth"],
  ]);
  assert.doesNotMatch(JSON.stringify(current), /private-diagnostic|setup-auth/);
  const missing = parseStatus('[{"account":"ultra","error":"unreadable"}]', 20000);
  assert.equal(missing.accounts[0].machines, null);
  assert.equal(missing.accounts[0].balance, null);
});

test("Colab coalesces requests, limits manual refreshes and expires stale readings", async () => {
  let time = 1000;
  let reads = 0;
  let output = JSON.stringify([one, two]);
  const sampler = createColabSampler(async () => { reads++; return output; }, () => time);
  const initial = sampler.read();
  assert.equal(sampler.read(true), initial);
  const last = await initial;
  time += 4999;
  assert.equal(await sampler.read(true), last);
  time++;
  output = "not json";
  const stale = await sampler.read(true);
  assert.equal(reads, 2);
  assert.equal(stale.issue, "invalid");
  assert.equal(stale.accounts[0].usageAt, 1000);
  time += 54_999;
  assert.equal(await sampler.read(), stale);
  time += 3_600_000;
  const expired = await sampler.read();
  assert.equal(expired.accounts[0].balance, null);
  assert.equal(expired.accounts[0].machines, null);
  assert.equal(reads, 3);
  sampler.stop();
});

test("Colab rejects malformed inventory without converting it to an empty inventory", () => {
  for (const text of ["[]", "{}", JSON.stringify([one, one]), JSON.stringify([{ account: "/tmp/private" }])]) {
    assert.throws(() => parseStatus(text, 100), StatusError);
  }
  const bad = { ...one, sessions: [{ session: "bad", managed: false }] };
  const row = parseStatus(JSON.stringify([bad]), 100).accounts[0];
  assert.equal(row.machines, null);
  assert.equal(row.balance, one.balance);
  assert.equal(row.issue, "unavailable");
});

test("Colab invokes only status, accepts upstream exit 1 JSON, bounds output and aborts slow commands",
  { skip: process.platform !== "linux" }, async (t) => {
    const home = await mkdtemp(join(tmpdir(), "kit-colab-status-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    const bin = join(home, ".local", "bin");
    const cli = join(bin, "colab-ctl");
    await mkdir(bin, { recursive: true });
    const install = (script: string) => writeFile(cli, "#!/bin/sh\n" + script, { mode: 0o700 });
    const env = { ...process.env, COLAB_CTL_HOME: home, PATH: "/usr/bin:/bin" };
    const signal = new AbortController().signal;
    await assert.rejects(readColabCommand(signal, { ...env, PATH: bin }), { issue: "missing" });
    await install('test "$#" -eq 3 && test "$*" = "status --all --json" || exit 2\nprintf \'[{"account":"pro","error":"unavailable"}]\'\nprintf private >&2\nexit 1\n');
    assert.equal(JSON.parse(await readColabCommand(signal, env))[0].account, "pro");
    const other = { ...env, COLAB_CTL_HOME: join(home, "other"), PATH: bin };
    assert.equal(JSON.parse(await readColabCommand(signal, other))[0].account, "pro");
    await install("head -c 1100000 /dev/zero\n");
    await assert.rejects(readColabCommand(signal, env), { issue: "invalid" });
    await install("sleep 10 &\nwait\n");
    await assert.rejects(readColabCommand(signal, env, 100), { issue: "timeout" });
    const controller = new AbortController();
    const active = readColabCommand(controller.signal, env);
    controller.abort();
    await assert.rejects(active, { issue: "unavailable" });
  });
