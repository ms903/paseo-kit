import assert from "node:assert/strict";
import { test } from "node:test";
import { groupQuotaWindows, quotaChoiceLabel } from "../plugins/antigravity-accounts/client/quota-windows";
import type { Quota } from "../plugins/antigravity-accounts/shared/accounts";

function bucket(pool: string, period: string, remaining: number | null): Quota["windows"][number] {
  return { pool, period, remaining, id: period, label: period, resetAt: null };
}
const windows = [
  bucket("Gemini Models", "weekly", .76), bucket("Third-party models", "weekly", .67),
  bucket("Gemini Models", "5h", null), bucket("Third-party models", "5h", 0),
];

test("a known model shows its own reported windows, in comparable order", () => {
  assert.deepEqual(groupQuotaWindows(windows, "openai/o3").map(({ label, buckets }) =>
    [label, buckets.map(b => b.period)]), [["Claude / GPT", ["5h", "weekly"]]]);
  assert.equal(quotaChoiceLabel(windows, "gemini-carbon", "en-US"), "5H — · 7D 76%");
  assert.deepEqual(groupQuotaWindows(windows.slice(0, 1), "claude-opus"), []);
  assert.equal(quotaChoiceLabel(windows.slice(0, 1), "gpt-5", "en-US"), "");
  assert.equal(windows[0].period, "weekly");
});

test("an unspecified family labels each pool's limiting known window and preserves zero and unknown", () => {
  assert.equal(quotaChoiceLabel(windows, "orchestrator", "en-US"), "Gemini 7D 76% · Claude / GPT 5H 0%");
  assert.equal(quotaChoiceLabel(windows.filter(w => w.pool === "Gemini Models"), null, "en-US"), "Gemini 7D 76%");
  assert.equal(quotaChoiceLabel(windows, null, "en-US"), quotaChoiceLabel(windows, "orchestrator", "en-US"));
  const custom = [bucket("Gemini Pro", "daily", .15), bucket("Gemini Flash", "weekly", null)];
  assert.equal(quotaChoiceLabel(custom, undefined, "en-US"), "Gemini Pro 1D 15% · Gemini Flash —");
  assert.equal(quotaChoiceLabel([], "gemini", "en-US"), "");
});
