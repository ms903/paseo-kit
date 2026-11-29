import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { activityStore, watchActivity } from "../plugins/heartbeat-status/client/activity-store";
import { defaultLayout, layoutPreset, layoutSettings, presets } from "../plugins/heartbeat-status/shared/layout";

test("each installation owns its host snapshot, including through reload and a late response", async () => {
  const row = { workspaceId: "same", count: 2, heartbeat: true };
  const stopA = watchActivity(async () => ({ hostId: "a", workspaces: [row] }));
  const stopB = watchActivity(async () => ({ hostId: "b", workspaces: [{ ...row, count: 1 }] }));
  await settle();
  assert.equal(activityStore.hosts.get("a")?.rows.get("same")?.count, 2);
  assert.equal(activityStore.hosts.get("b")?.rows.get("same")?.count, 1);
  let resolveOld!: (value: { hostId: string; workspaces: typeof row[] }) => void;
  const slow = watchActivity(() => new Promise(resolve => { resolveOld = resolve; }));
  const newer = watchActivity(async () => ({ hostId: "a", workspaces: [] }));
  await settle();
  resolveOld({ hostId: "a", workspaces: [row] });
  await settle();
  slow(); stopA();
  assert.equal(activityStore.hosts.get("a")?.rows.size, 0);
  newer(); stopB();
  assert.equal(activityStore.hosts.size, 0);
  const stopLate = watchActivity(async () => { await settle(); return { hostId: "a", workspaces: [row] }; });
  stopLate();
  await settle();
  assert.equal(activityStore.hosts.size, 0);
});

test("device workspace preferences validate independent layout and content controls", () => {
  assert.equal(layoutPreset(defaultLayout), "standard");
  assert.equal(layoutPreset({ ...defaultLayout, ...presets.compact, showBranch: true }), "compact");
  assert.equal(layoutPreset({ ...defaultLayout, fontSize: 22 }), "custom");
  assert.equal(layoutSettings.scope, "device");
  assert.equal(defaultLayout.showActivity, true);
  assert.equal(defaultLayout.showHeartbeat, true);
  assert.equal(layoutSettings.schema.safeParse({ lineSpacing: -1 }).success, false);
  assert.equal(layoutSettings.schema.safeParse({ fontSize: 40 }).success, false);
  const custom = layoutSettings.schema.parse({ groupGap: 24, rowGap: 0, fontSize: 18, lineSpacing: 8,
    showBranch: true, showPath: true, showLabels: true, showActivity: false, showHeartbeat: true });
  assert.deepEqual([custom.groupGap, custom.rowGap, custom.fontSize, custom.showActivity, custom.showHeartbeat], [24, 0, 18, false, true]);
});
