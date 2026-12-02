import assert from "node:assert/strict";
import { test } from "node:test";
import { balanceShares, trendCoordinates, trendHeight } from "../plugins/colab-status/client/chart-data";
import type { ColabAccount, ColabStatus } from "../plugins/colab-status/shared/status";

function row(name: string, balance: number | null): ColabAccount {
  return { name, balance, rate: null, usageAt: 1, machines: null, machinesAt: null, issue: null };
}
function status(...accounts: ColabAccount[]): ColabStatus {
  return { accounts, checkedAt: 1, issue: null };
}

test("account balance segments are exact shares and keep their swatches when reordered", () => {
  const pro = row("pro", 11.25);
  const ultra = row("ultra", 33.75);
  const split = balanceShares(status(pro, ultra));
  assert.deepEqual(split.map(s => s.share), [.25, .75]);
  assert.notEqual(split[0].colorIndex, split[1].colorIndex);
  assert.deepEqual(balanceShares(status(ultra, pro)), [...split].reverse());
  assert.deepEqual(balanceShares(status(pro, row("ultra", 0))).map(s => s.share), [1, 0]);
});

test("the balance bar requires a fresh known non-negative distribution", () => {
  const pro = row("pro", 3);
  assert.deepEqual(balanceShares(status(pro)), []);
  for (const value of [null, -1, NaN, Infinity]) assert.deepEqual(balanceShares(status(pro, row("ultra", value))), []);
  assert.deepEqual(balanceShares(status(row("pro", 0), row("ultra", 0))), []);
  assert.deepEqual(balanceShares(status(pro, { ...row("ultra", 5), usageAt: 0 })), []);
  assert.deepEqual(balanceShares({ ...status(pro, row("ultra", 5)), issue: "timeout" }), []);
  assert.equal(balanceShares(status(pro, { ...row("ultra", 5), issue: "unavailable" })).length, 2);
});

test("sparkline geometry respects observation time and zero baseline without magnifying small changes", () => {
  const p = trendCoordinates([{ at: 1, rate: 20 }, { at: 3, rate: 20.1 }, { at: 9, rate: 20.1 }]);
  assert.equal(p[1].x - p[0].x, (p[2].x - p[0].x) / 4);
  assert.ok(p[0].y > p[1].y && p[0].y - p[1].y < 1);
  assert.equal(p[1].y, p[2].y);
  const zero = trendCoordinates([{ at: 1, rate: 0 }, { at: 2, rate: 0 }, { at: 3, rate: 0 }]);
  assert.deepEqual(zero.map(a => a.y), [trendHeight - 3, trendHeight - 3, trendHeight - 3]);
});

test("the sparkline omits absent, unordered, or invalid observations", () => {
  const p = { at: 1, rate: 5 };
  assert.deepEqual(trendCoordinates([p, { ...p, at: 2 }]), []);
  for (const end of [{ at: 0, rate: 2 }, { at: 2, rate: 3 }, { at: 3, rate: NaN }, { at: 3, rate: -1 }]) {
    assert.deepEqual(trendCoordinates([p, { ...p, at: 2 }, end]), []);
  }
});
