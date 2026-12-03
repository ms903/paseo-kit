import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { watchSaveShortcut } from "../plugins/file-download/client/shortcut-settings";
import { downloadSettings } from "../plugins/file-download/shared/settings";
import { historySettings } from "../plugins/tab-recovery/shared/settings";

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

test("registers the shortcut only for an enabled host preference, rejects stale reads and cleans up", async () => {
  const requests: Array<(result: unknown) => void> = [];
  let listener!: { snapshot(): void; update(value: unknown): void };
  let starts = 0, stops = 0, releases = 0;
  const stop = watchSaveShortcut({
    rpc: () => new Promise(resolve => requests.push(resolve as (value: unknown) => void)),
    paseo: { observeEvents: () => ({
      subscribe(observer: typeof listener) { listener = observer; return () => {}; },
      release: async () => { releases++; },
    }) },
  } as any, () => { starts++; return () => { stops++; }; });
  const ready = (i: number, saveShortcut: boolean) => requests[i]({ status: "ready", values: { saveShortcut } });
  const changed = () => listener.update({ type: "status", payload: { status: "plugin_settings_changed", settingsId: "downloads" } });
  assert.deepEqual(downloadSettings.schema.parse({}), { saveShortcut: true });
  changed(); ready(1, false); ready(0, true); await flush();
  assert.equal(starts, 0);
  changed(); ready(2, true); await flush();
  listener.snapshot(); ready(3, true); await flush();
  assert.equal(starts, 1);
  changed(); ready(4, false); await flush();
  assert.equal(stops, 1);
  changed(); stop(); ready(5, true); await flush();
  assert.equal(starts, 1);
  assert.equal(releases, 1);
});

test("partial legacy clients pick up shortcut changes using RPC and stop polling on unload", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let saveShortcut = true, reads = 0, active = 0;
  const stop = watchSaveShortcut({
    rpc: async () => { reads++; return { status: "ready", values: { saveShortcut } }; },
  } as any, () => { active++; return () => { active--; }; });
  await flush();
  assert.equal(active, 1);
  saveShortcut = false; t.mock.timers.tick(5_000); await flush();
  assert.equal(active, 0);
  stop(); t.mock.timers.tick(5_000); await flush();
  assert.equal(reads, 2);
});

test("the closed panel filters within the selected history limit and restores the selected match", async () => {
  let limit = "50";
  assert.equal(historySettings.schema.parse({}).limit, limit);
  const rows = Array.from({ length: 50 }, (_, id) => ({
    id: String(id), title: id === 6 || id === 30 ? "Nightly review" : "Build",
    provider: "Codex", model: "Astra", archivedAt: "2026-01-01T12:00:00Z",
  }));
  const bundle = await build({
    entryPoints: ["plugins/tab-recovery/client/closed-panel.tsx"], bundle: true, write: false,
    platform: "node", format: "cjs", external: ["@getpaseo/plugin", "@getpaseo/plugin/*", "@tanstack/react-query", "react", "react/*", "react-native"],
  });
  const controls = new Map<unknown, any>();
  const jsx = (type: unknown, props: any) => {
    controls.set(type, props);
    return { type, props };
  };
  const state: unknown[] = [];
  let nextHook = 0;
  const restores: string[] = [];
  const modules: Record<string, unknown> = {
    "@getpaseo/plugin": { defineRpc: (c: unknown) => c, defineSettings: (s: unknown) => s },
    "@getpaseo/plugin/client": {
      useSettings: () => ({ status: "ready", values: { limit } }),
      useRpc: ({ name }: { name: string }) => async ({ workspaceId, agentId }: { workspaceId: string; agentId: string }) => {
        assert.equal(name, "agents.restore");
        restores.push(`${workspaceId}/${agentId}`);
      },
    },
    "@getpaseo/plugin/client/react-native": { useToast: () => ({}), FlatList: "FlatList" },
    "@tanstack/react-query": { useQuery: () => ({ data: { agents: rows }, refetch: async () => {} }) },
    react: { useState(initial: unknown) {
      const index = nextHook++;
      if (index === state.length) state.push(initial);
      return [state[index], (value: unknown) => { state[index] = value; }];
    } }, "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": { View: "View", Text: "Text", TextInput: "TextInput", Pressable: "Pressable" },
  };
  const context = { module: { exports: {} as any }, require: (name: string) => modules[name] };
  runInNewContext(bundle.outputFiles[0].text, context);
  function render() {
    nextHook = 0;
    controls.clear();
    const outer = context.module.exports.ClosedAgentsPanel({ theme: { colors: {} }, host: { id: "h" }, layout: {}, workspaceId: "work" });
    outer.type(outer.props);
    return controls.get("FlatList");
  }
  for (limit of ["50", "10", "25", "50"]) {
    assert.deepEqual(render().data, rows.slice(0, Number(limit)));
  }
  limit = "10";
  controls.get("TextInput").onChangeText(" AsTrA   NIGHTLY ");
  const filtered = render();
  assert.deepEqual(filtered.data, [rows[6]]);
  const result = filtered.renderItem({ item: filtered.data[0] });
  result.type(result.props).props.onPress();
  await flush();
  assert.deepEqual(restores, ["work/6"]);
  render();
  controls.get("Pressable").onPress();
  assert.deepEqual(render().data, rows.slice(0, 10));
});

test("the file command remains usable with the shortcut off and an enabled shortcut leaves editor saves alone", async () => {
  const bundle = await build({
    entryPoints: ["plugins/file-download/index.client.tsx"], bundle: true, write: false, format: "cjs",
    external: ["@getpaseo/plugin", "react-native", "./client/downloads", "./client/settings-screen", "./client/history-panel", "./client/notice-host"],
  });
  let keydown: ((event: any) => void) | undefined;
  let observer!: { snapshot(): void };
  let enabled = false;
  let shortcutCalls = 0;
  const paths: string[] = [];
  const commands: Record<string, any> = {};
  const modules: Record<string, unknown> = {
    "react-native": { Platform: { OS: "web" } },
    "@getpaseo/plugin/client": {}, // Older hosts use the English titles.
    "@getpaseo/plugin": { defineSettings: (s: unknown) => s, settingsRpc: () => ({ read: { name: "read" } }) },
    "./client/downloads": {
      createHostCheck: () => () => true, downloadFocusedFile: () => { shortcutCalls++; return true; },
      downloadFile: (_rpc: unknown, _id: string, path: string) => { paths.push(path); },
    },
    "./client/history-panel": { createHistoryPanel: () => () => {} }, "./client/notice-host": {}, "./client/settings-screen": {},
  };
  const context = {
    module: { exports: {} as any }, require: (name: string) => modules[name], navigator: { platform: "Linux" }, Blob,
    window: {
      addEventListener: (_: string, handler: typeof keydown) => { keydown = handler; },
      removeEventListener: () => { keydown = undefined; },
    },
    location: { pathname: "/h/daemon/workspace/w" },
    document: { querySelectorAll: (selector: string) => selector.includes("workspace-file-pane") ? [{
      getClientRects: () => [1], parentElement: { __reactProps$fixture: { children: { props: {
        isPaneFocused: true, isWorkspaceFocused: true,
        content: { paneContextValue: { serverId: "daemon", workspaceId: "w", target: { kind: "file", path: "file.md" } } },
      } } } },
    }] : [] },
  };
  runInNewContext(bundle.outputFiles[0].text, context);
  const host = {
    rpc: async () => ({ status: "ready", values: { saveShortcut: enabled } }),
    paseo: { observeEvents: () => ({
      subscribe(value: typeof observer) { observer = value; return () => {}; }, release: async () => {},
    }) },
    addCommandCenterItem: (command: any) => { commands[command.id] = command; },
    addWorkspacePanel() {}, addSidebarFooterItem() {}, addSettingsScreen() {},
  };
  const dispose = context.module.exports.default(host);
  await flush();
  assert.equal(typeof keydown, "undefined");
  commands["download-current-file"].onSelect({ workspace: { id: "w", hostId: "daemon" }, rpc: () => {} });
  assert.deepEqual(paths, ["file.md"]);

  enabled = true; observer.snapshot(); await flush();
  const press = (target: unknown) => {
    let prevented = false;
    keydown?.({ key: "s", ctrlKey: true, target, preventDefault() { prevented = true; } });
    return prevented;
  };
  assert.equal(press({ tagName: "textarea" }), false);
  assert.equal(press({ isContentEditable: true }), false);
  assert.equal(press({ closest: () => ({ className: "cm-editor" }) }), false);
  assert.equal(shortcutCalls, 0);
  assert.equal(press({ tagName: "div" }), true);
  assert.equal(shortcutCalls, 1);
  dispose();
  assert.equal(typeof keydown, "undefined");

  for (const os of ["android", "ios"]) {
    modules["react-native"] = { Platform: { OS: os } };
    const native = { module: { exports: {} as any }, require: context.require, Blob };
    runInNewContext(bundle.outputFiles[0].text, native);
    const commands: string[] = [];
    const panels: string[] = [];
    const settings: string[] = [];
    const disposeNative = native.module.exports.default({
      ...host,
      rpc() { assert.fail("Native activation must not read the browser shortcut preference"); },
      paseo: { observeEvents() { assert.fail("Native activation must not watch the browser shortcut"); } },
      addCommandCenterItem(command: { id: string }) { commands.push(command.id); },
      addWorkspacePanel(panel: { id: string }) { panels.push(panel.id); },
      addSettingsScreen(screen: { id: string }) { settings.push(screen.id); },
    });
    assert.equal(typeof disposeNative, "function", `Paseo requires a cleanup function on ${os}`);
    assert.deepEqual(commands, ["open-downloads"]);
    assert.deepEqual(panels, ["downloads"]);
    assert.deepEqual(settings, ["downloads"]);
    await disposeNative();
  }
});
