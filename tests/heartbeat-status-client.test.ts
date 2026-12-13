import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { activityStore, watchActivity } from "../plugins/heartbeat-status/client/activity-store";
import { defaultLayout, layoutPreset, layoutSettings, presets } from "../plugins/heartbeat-status/shared/layout";

test("the sidebar uses Paseo's running-bot badge and an independently switchable heartbeat badge", async () => {
  const bundle = await build({ entryPoints: ["plugins/heartbeat-status/client/sidebar.tsx"], bundle: true, write: false,
    format: "cjs", external: ["@getpaseo/plugin/*", "react", "react/*", "react-native", "../shared/layout", "./activity-store"] });
  const rows = new Map<string, { count: number; heartbeat: boolean }>();
  const layout = { ...defaultLayout };
  const jsx = (type: string, props: any) => ({ type, props });
  const modules: Record<string, unknown> = {
    "@getpaseo/plugin/client/ui": { WorkspaceRowBadge: "WorkspaceRowBadge" },
    "@getpaseo/plugin/client": {
      defineTranslations: (dictionary: unknown) => dictionary,
      useTranslation: ({ resources }: { resources: Record<string, Record<string, string>> }) => ({
        t: (key: string, params?: { count: number }) => resources["zh-CN"][key].replace("{{count}}", String(params?.count)),
      }),
      useSettings: () => ({ status: "ready", values: layout }),
    },
    "./activity-store": { activityStore: { hosts: new Map([["host", { rows }]]) } },
    "../shared/layout": { defaultLayout, layoutSettings },
    react: { useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read() },
    "react-native": { View: "View" }, "react/jsx-runtime": { jsx, jsxs: jsx },
  };
  const context = { module: { exports: {} as any }, require: (name: string) => modules[name] };
  runInNewContext(bundle.outputFiles[0].text, context);
  function badges() {
    const component = context.module.exports.WorkspaceBadge({ host: { id: "host" }, workspaceId: "work" });
    const rendered = component.type(component.props);
    const children = rendered?.type === "View" ? rendered.props.children : rendered ? [rendered] : [];
    return Array.from(children, ({ type, props }: ReturnType<typeof jsx>) => [type, props.icon, props.tone, props.label]);
  }
  const bot = (n: number) => ["WorkspaceRowBadge", "Bot", "info", n + " 个子 Agent 运行中"];
  const beat = ["WorkspaceRowBadge", "Activity", "success", "心跳"];
  assert.deepEqual(badges(), []);
  rows.set("work", { count: 1, heartbeat: false });
  assert.deepEqual(badges(), [bot(1)]);
  rows.set("work", { count: 2, heartbeat: true });
  assert.deepEqual(badges(), [bot(2), beat]);
  layout.showHeartbeat = false;
  assert.deepEqual(badges(), [bot(2)]);
  layout.showActivity = false;
  assert.deepEqual(badges(), []);
  layout.showHeartbeat = true;
  assert.deepEqual(badges(), [beat]);
});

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

test("a failed inventory leaves a live cross-workspace child visible and completion clears it", async () => {
  type Node = import("../plugins/heartbeat-status/shared/live-activity").LiveAgent;
  let update!: (host: string, nodes: ReadonlyMap<string, Node>) => void;
  const stop = watchActivity(async () => { throw Error("inventory timed out"); }, publish => { update = publish; return () => {}; });
  try {
    const child = { id: "b", workspaceId: "verification", parentId: "a", running: true };
    const nodes = new Map<string, Node>([["a", { id: "a", workspaceId: "planning", running: false }], ["b", child]]);
    update("fixture", nodes);
    await settle();
    assert.equal(activityStore.hosts.get("fixture")?.rows.get("planning")?.count, 1);
    nodes.set("b", { ...child, running: false });
    update("fixture", nodes);
    assert.equal(activityStore.hosts.get("fixture")?.rows.size, 0);
  } finally { stop(); }
});

test("RowContent renders Paseo 0.21 waiting state with localized label and clock icon, promoting to running when subagents are active", async () => {
  const bundle = await build({
    entryPoints: ["plugins/heartbeat-status/client/sidebar.tsx"],
    bundle: true,
    write: false,
    format: "cjs",
    external: ["@getpaseo/plugin/*", "react", "react/*", "react-native", "../shared/layout", "./activity-store", "./running-ring"],
  });
  let locale: "en" | "zh-CN" = "zh-CN";
  const jsx = (type: unknown, props: any) => ({ type, props });
  const modules: Record<string, unknown> = {
    "@getpaseo/plugin/client/ui": { FlatList: "FlatList", Icon: "Icon", ProjectIcon: "ProjectIcon", WorkspaceRowBadge: "WorkspaceRowBadge" },
    "@getpaseo/plugin/client": {
      defineTranslations: (dictionary: unknown) => dictionary,
      useTranslation: ({ resources }: { resources: Record<string, Record<string, string>> }) => ({
        t: (key: string, params?: { count?: number }) => resources[locale][key].replace("{{count}}", String(params?.count ?? "")),
      }),
      useSettings: () => ({ status: "ready", values: defaultLayout }),
    },
    "./activity-store": { activityStore: { hosts: new Map() } },
    "./running-ring": { RunningRing: "RunningRing" },
    "../shared/layout": { defaultLayout, layoutSettings },
    react: { useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read() },
    "react-native": { View: "View", Text: "Text", Pressable: "Pressable" },
    "react/jsx-runtime": { jsx, jsxs: jsx },
  };
  const context = { module: { exports: {} as any }, require: (name: string) => modules[name] };
  runInNewContext(bundle.outputFiles[0].text, context);
  const theme = {
    colors: {
      surface0: "#000", surface1: "#111", surface2: "#222", border: "#333",
      foreground: "#fff", foregroundMuted: "#aaa", accent: "#3b82f6", accentForeground: "#fff",
      statusSuccess: "#22c55e", statusWarning: "#f59e0b", statusDanger: "#ef4444",
    },
  };
  const waitingZh = context.module.exports.RowContent({ title: "Job", details: [], indicator: "waiting", theme, layout: defaultLayout });
  const badgeZh = waitingZh.props.children[0];
  assert.equal(badgeZh.props.accessibilityLabel, "等待中");
  assert.equal(badgeZh.props.children.type, "Icon");
  assert.equal(badgeZh.props.children.props.name, "Clock");

  locale = "en";
  const waitingEn = context.module.exports.RowContent({ title: "Job", details: [], indicator: "waiting", theme, layout: defaultLayout });
  assert.equal(waitingEn.props.children[0].props.accessibilityLabel, "Waiting");

  const waitingWithSubagent = context.module.exports.RowContent({
    title: "Job", details: [], indicator: "waiting",
    activity: { workspaceId: "w", count: 1, heartbeat: false }, theme, layout: defaultLayout,
  });
  assert.equal(waitingWithSubagent.props.children[0].props.accessibilityLabel, "Running");
  assert.equal(waitingWithSubagent.props.children[0].props.children.type, "RunningRing");
});
