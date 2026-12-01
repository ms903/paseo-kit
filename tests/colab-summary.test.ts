import assert from "node:assert/strict";
import { test } from "node:test";
import { summarize } from "../plugins/colab-status/client/summary";
import type { ColabAccount, ColabStatus } from "../plugins/colab-status/shared/status";

const account: ColabAccount = {
  name: "pro", balance: 0, rate: 0, usageAt: 10, machines: [], machinesAt: 10, issue: null,
};
const status = (...accounts: ColabAccount[]): ColabStatus => ({ checkedAt: 10, accounts, issue: null });

test("the sidebar distinguishes zero, unknown and a known subtotal per metric", () => {
  const known = { ...account, name: "ultra", balance: 35.5, rate: 1.25 };
  const unknown = { ...account, balance: null, rate: null, usageAt: null, machines: null, machinesAt: null, issue: "auth" as const };
  const all = summarize(status(known, account));
  assert.equal(all.balance, 35.5);
  assert.equal(all.count, 0);
  assert.equal(all.partial, false);
  const partial = summarize(status(known, unknown));
  assert.equal(partial.balance, 35.5);
  assert.equal(partial.partialBalance, true);
  assert.equal(partial.rate, 1.25);
  assert.equal(partial.partialRate, true);
  assert.equal(partial.count, 0);
  assert.equal(partial.partialCount, true);
  const inventoryOnly = summarize(status(known, { ...unknown, machines: [], machinesAt: 10 }));
  assert.equal(inventoryOnly.partialCount, false);
  assert.equal(inventoryOnly.partialBalance, true);
  assert.equal(summarize(status(unknown)).balance, null);
  assert.equal(summarize().count, null);
});

test("cached machine inventory is marked even when CU was refreshed", () => {
  const result = summarize(status({ ...account, machinesAt: 5 }));
  assert.equal(result.stale, true);
  assert.equal(result.balance, 0);
  assert.equal(result.count, 0);
});
