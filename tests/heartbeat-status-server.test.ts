import assert from "node:assert/strict";
import { test } from "node:test";
import contribute from "../plugins/heartbeat-status/index.server";
import { workspaceActivity } from "../plugins/heartbeat-status/server/activity";
import { resolveLocalListenTarget } from "../plugins/heartbeat-status/server/provider-activity";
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

test("resolveLocalListenTarget accepts loopback, unix sockets, and local NIC IPv4/IPv6 addresses including Tailscale while rejecting remote hosts", () => {
  const nics = {
    lo: [
      { address: "127.0.0.1", netmask: "255.0.0.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: true, cidr: "127.0.0.1/8" },
      { address: "::1", netmask: "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", family: "IPv6", mac: "00:00:00:00:00:00", internal: true, cidr: "::1/128", scopeid: 0 },
    ],
    tailscale0: [
      { address: "100.100.33.2", netmask: "255.255.255.255", family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: "100.100.33.2/32" },
      { address: "fd7a:115c:a1e0::1", netmask: "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", family: "IPv6", mac: "00:00:00:00:00:00", internal: false, cidr: "fd7a:115c:a1e0::1/128", scopeid: 0 },
    ],
    eth0: [
      { address: "fe80::1", netmask: "ffff:ffff:ffff:ffff::", family: "IPv6", mac: "aa:bb:cc:dd:ee:ff", internal: false, cidr: "fe80::1/64", scopeid: 2 },
    ],
  } as unknown as ReturnType<typeof import("node:os").networkInterfaces>;

  assert.equal(resolveLocalListenTarget("6767", nics), "127.0.0.1:6767");
  assert.equal(resolveLocalListenTarget("127.0.0.1:6767", nics), "127.0.0.1:6767");
  assert.equal(resolveLocalListenTarget("0.0.0.0:6767", nics), "127.0.0.1:6767");
  assert.equal(resolveLocalListenTarget("localhost:6767", nics), "127.0.0.1:6767");
  assert.equal(resolveLocalListenTarget("[::1]:6767", nics), "[::1]:6767");
  assert.equal(resolveLocalListenTarget("[::]:6767", nics), "[::1]:6767");
  assert.equal(resolveLocalListenTarget("unix:///tmp/paseo.sock", nics), "unix:///tmp/paseo.sock");
  assert.equal(resolveLocalListenTarget("/tmp/paseo.sock", nics), "/tmp/paseo.sock");

  // Tailscale and local interface IPv4 / IPv6 addresses
  assert.equal(resolveLocalListenTarget("100.100.33.2:6767", nics), "100.100.33.2:6767");
  assert.equal(resolveLocalListenTarget("tcp://100.100.33.2:6767", nics), "100.100.33.2:6767");
  assert.equal(resolveLocalListenTarget("[fd7a:115c:a1e0::1]:6767", nics), "[fd7a:115c:a1e0::1]:6767");
  assert.equal(resolveLocalListenTarget("[FD7A:115C:A1E0:0000::1]:6767", nics), "[FD7A:115C:A1E0:0000::1]:6767");
  assert.equal(resolveLocalListenTarget("[fe80::1%eth0]:6767", nics), "[fe80::1%eth0]:6767");

  // Unassigned remote IPs, foreign hostnames, and invalid ports must be rejected
  assert.equal(resolveLocalListenTarget("100.100.99.99:6767", nics), undefined);
  assert.equal(resolveLocalListenTarget("[2001:db8::1]:6767", nics), undefined);
  assert.equal(resolveLocalListenTarget("evil.example:6767", nics), undefined);
  assert.equal(resolveLocalListenTarget("100.100.33.2:0", nics), undefined);
  assert.equal(resolveLocalListenTarget("100.100.33.2:70000", nics), undefined);
});
