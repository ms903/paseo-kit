import assert from "node:assert/strict";
import { test } from "node:test";
import { createColabSampler, parseStatus } from "../plugins/colab-status/server/sampler";
import { StatusError } from "../plugins/colab-status/server/command";

const minute = 60_000;
const row = (account: string, rate: number) => ({ account, balance: 10, rate_per_hour: rate, sessions: [] });

test("Colab stores actual aggregate rates across reordered accounts and replaces readings in a single minute", async () => {
  let at = minute;
  let calls = 0;
  let rows = [row("ultra", 2), row("pro", 1.5)];
  const sampler = createColabSampler(async () => { calls++; return JSON.stringify(rows); }, () => at);
  const first = await sampler.read();
  assert.deepEqual(first.rateHistory, [{ at: minute, rate: 3.5 }]);

  at += 2_000;
  assert.equal(await sampler.read(true), first);
  assert.equal(calls, 1);

  at += 4_000;
  rows = [row("pro", 0), row("ultra", 0)];
  const withinMinute = await sampler.read(true);
  assert.deepEqual(withinMinute.rateHistory, [{ at, rate: 0 }]);
  assert.equal(first.rateHistory?.[0].rate, 3.5);
  const earlier = at;
  at += 2 * minute;
  rows = [row("ultra", 1), row("pro", 0)];
  assert.deepEqual((await sampler.read()).rateHistory, [{ at: earlier, rate: 0 }, { at, rate: 1 }]);
  assert.equal(calls, 3);
});

test("an unavailable reading breaks a series even if the table has a last-known rate", async () => {
  let at = minute;
  let output = JSON.stringify([row("ultra", 2), row("pro", 3)]);
  let fail = false;
  const sampler = createColabSampler(async () => {
    if (fail) throw new StatusError("timeout");
    return output;
  }, () => at);
  await sampler.read();
  at += minute;
  output = JSON.stringify([row("ultra", 1), { account: "pro", sessions: [] }]);
  const incomplete = await sampler.read();
  assert.equal(incomplete.accounts[1].rate, 3);
  assert.deepEqual(incomplete.rateHistory, []);

  at += minute;
  // A failure to list machines has no bearing on a fresh CU/h value.
  output = JSON.stringify([{ ...row("ultra", 2), sessions: null }, row("pro", 0)]);
  assert.deepEqual((await sampler.read()).rateHistory, [{ at, rate: 2 }]);
  at += minute;
  fail = true;
  const timeout = await sampler.read();
  assert.equal(timeout.issue, "timeout");
  assert.deepEqual(timeout.rateHistory, []);

  at += minute;
  fail = false;
  assert.deepEqual((await sampler.read()).rateHistory, [{ at, rate: 2 }]);
});

test("Colab resets history on account changes, a long pause or a backward clock", async () => {
  let at = minute;
  let rows = [row("pro", 9)];
  const sampler = createColabSampler(async () => JSON.stringify(rows), () => at);
  await sampler.read();
  rows = [row("ultra", 9)];
  at += minute;
  assert.deepEqual((await sampler.read()).rateHistory, [{ at, rate: 9 }]);
  at += 20 * minute;
  rows = [row("ultra", 12)];
  assert.deepEqual((await sampler.read()).rateHistory, [{ at, rate: 12 }]);
  at -= 19 * minute;
  rows = [row("ultra", 3)];
  assert.deepEqual((await sampler.read()).rateHistory, [{ at, rate: 3 }]);
});

test("Colab keeps at most 24 observed points per host without filling time gaps", () => {
  let result = parseStatus(JSON.stringify([row("pro", 0)]), 0);
  for (let i = 1; i <= 30; i++) {
    result = parseStatus(JSON.stringify([row("pro", i)]), i * 2 * minute, result);
  }
  assert.equal(result.rateHistory?.length, 24);
  assert.deepEqual(result.rateHistory?.[0], { at: 14 * minute, rate: 7 });
  assert.deepEqual(result.rateHistory?.at(-1), { at: 60 * minute, rate: 30 });
  assert.deepEqual(parseStatus(JSON.stringify([row("pro", 0)]), minute).rateHistory, [{ at: minute, rate: 0 }]);
});

test("a negative account rate is excluded even if the aggregate would be positive", () => {
  const result = parseStatus(JSON.stringify([row("pro", 10), row("ultra", -2)]), minute);
  assert.deepEqual(result.rateHistory, []);
});
