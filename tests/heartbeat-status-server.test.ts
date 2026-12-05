import assert from "node:assert/strict";
import { test } from "node:test";
import contribute from "../plugins/heartbeat-status/index.server";
import { workspaceActivity } from "../plugins/heartbeat-status/server/activity";
import { activityRpc } from "../plugins/heartbeat-status/shared/activity";
import { recoveryOwner } from "../plugins/heartbeat-status/shared/recovery/settings";

test("workspaceActivity reads live empty inventory and reuses its snapshot", async () => {
  let calls = 0;
  const activity = workspaceActivity();
  const paseo = { agents: { list: async () => { calls++; return { entries: [], pageInfo: {} }; } } };
  try {
    const result = await activity.read(paseo as never);
    assert.deepEqual(result, { hostId: null, workspaces: [], signals: [] });
    assert.equal(await activity.read(paseo as never), result);
    assert.equal(calls, 1);
  } finally { await activity.dispose(); }
});

test("active recovery owner reports settings and legacy takeover independently", async () => {
  const handlers = new Map<unknown, Function>();
  let enabled = false;
  const dispose = contribute({ registerSettings: () => ({ read: async () => ({ status: "ready", values: { enabled } }) }),
    handle: (rpc: unknown, handler: Function) => handlers.set(rpc, handler) } as never);
  try {
    assert.ok(handlers.has(activityRpc));
    for (const legacy of [undefined, { enabled: true }, { enabled: false }]) {
      for (enabled of [false, true]) {
        const result = await handlers.get(recoveryOwner)!({}, { paseo: { config: { get: async () => ({ config: { plugins: { "tab-recovery": legacy } } }) } } });
        assert.deepEqual(result, { enabled, legacy: !!legacy && legacy.enabled !== false });
      }
    }
  } finally { await dispose(); }
});
