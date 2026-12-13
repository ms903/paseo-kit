import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import vm from "node:vm";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PluginWorkspaceLayout, PluginWorkspaceLayoutState } from "@getpaseo/plugin/client";
import { createTransferStore } from "../plugins/file-download/server/transfers";
import { CHUNK_BYTES } from "../plugins/file-download/shared/download";

function makeLayout(state: PluginWorkspaceLayoutState): PluginWorkspaceLayout {
  return {
    workspaceId: "work",
    get: () => state,
  } as unknown as PluginWorkspaceLayout;
}

async function client(picker: boolean) {
  const events: string[] = [],
    written: Uint8Array[] = [];
  let aborted = false;
  let suggestedName: string | undefined;
  const writable = {
    write: async (bytes: Uint8Array) => written.push(bytes),
    close: async () => {
      events.push("saved");
    },
    abort: async () => {
      aborted = true;
    },
  };
  const testWindow = picker
    ? {
        showSaveFilePicker: (options: { suggestedName: string }) => {
          suggestedName = options.suggestedName;
          events.push("picker");
          return Promise.resolve({ createWritable: async () => writable });
        },
      }
    : {};
  const bundle = await build({
    entryPoints: ["plugins/file-download/client/downloads.ts"],
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false,
    plugins: [
      {
        name: "host-api",
        setup(build) {
          build.onResolve(
            { filter: /^(react-native|react|@getpaseo\/plugin)$/ },
            (args) => ({ path: args.path, namespace: "stub" }),
          );
          build.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
            contents:
              args.path === "react-native"
                ? 'export const Platform={OS:"web"}'
                : args.path === "react"
                  ? "export function useSyncExternalStore(subscribe,get){return get()}"
                  : "export function defineRpc(value){return value}",
            loader: "js",
          }));
        },
      },
    ],
  });
  const context = {
    module: { exports: {} },
    exports: {},
    window: testWindow,
    navigator: { platform: "Linux" },
    console,
    setTimeout,
    clearTimeout,
    Uint8Array,
    atob,
    Blob,
    URL,
  };
  context.exports = context.module.exports;
  vm.runInNewContext(bundle.outputFiles[0].text, context);
  return {
    api: context.module.exports as any,
    events,
    written,
    isAborted: () => aborted,
    suggestedName: () => suggestedName,
  };
}

test("streams chunks to disk, invokes picker during the gesture and releases server transfer", async () => {
  const c = await client(true);
  const calls: string[] = [];
  const rpc = async (rpc: any) => {
    calls.push(rpc.name);
    c.events.push(rpc.name);
    if (rpc.name === "download.open")
      return { transferId: "t", name: "x", size: 3 };
    if (rpc.name === "download.read")
      return { base64: "YWJj", nextOffset: 3, done: true };
    return {};
  };
  await c.api.downloadFile(rpc, "w", "/x");
  assert.equal(c.events[0], "picker");
  assert.equal(Buffer.from(c.written[0]).toString(), "abc");
  const record = c.api.useDownloadRecords()[0];
  assert.equal(record.status, "done");
  assert.ok(Number.isFinite(record.completedAt) && record.completedAt >= record.startedAt);
  assert.equal(calls.at(-1), "download.close");
});

test("downloads focused paseo/file tab via workspaceLayout.get() including paths outside the workspace", async () => {
  const leftFile = String.raw`C:\reports\figure.csv`;
  const rightFile = "/exports/figure.csv";
  const left = await client(true);
  const right = await client(true);
  const paths: string[] = [];
  const rpc = async (contract: { name: string }, input: { path: string }) => {
    if (contract.name !== "download.open") return {};
    paths.push(input.path);
    return { transferId: "t", name: "figure.csv", size: 0 };
  };
  const leftLayout = makeLayout({
    panes: [{ id: "p1", kind: "main", tabIds: ["t1", "t2"], activeTabId: "t1" }],
    tabs: [
      { id: "t1", paneId: "p1", panelId: "paseo/file", params: { path: leftFile }, locations: ["workspace"], title: "figure.csv", modified: false },
      { id: "t2", paneId: "p1", panelId: "paseo/file", params: { path: rightFile }, locations: ["workspace"], title: "figure.csv", modified: false },
    ],
    focusedPaneId: "p1",
    focusedTabId: "t1",
    explorer: { visible: false },
  });
  const rightLayout = makeLayout({
    panes: [{ id: "p1", kind: "main", tabIds: ["t1", "t2"], activeTabId: "t2" }],
    tabs: [
      { id: "t1", paneId: "p1", panelId: "paseo/file", params: { path: leftFile }, locations: ["workspace"], title: "figure.csv", modified: false },
      { id: "t2", paneId: "p1", panelId: "paseo/file", params: { path: rightFile }, locations: ["workspace"], title: "figure.csv", modified: false },
    ],
    focusedPaneId: "p1",
    focusedTabId: "t2",
    explorer: { visible: false },
  });
  assert.equal(left.api.downloadFocusedFile(rpc, "work", leftLayout), true);
  assert.equal(right.api.downloadFocusedFile(rpc, "work", rightLayout), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(paths, [leftFile, rightFile]);
  assert.equal(left.suggestedName(), "figure.csv");
  assert.equal(right.suggestedName(), "figure.csv");
});

test("ignores non-file tabs even when a background file tab exists, and supports compact sheets and visible explorer fallback", async () => {
  const c = await client(true);
  const failRpc = () => { throw Error("unexpected RPC"); };

  // Focused tab is an agent tab, background file tab is open in another pane
  const agentFocused = makeLayout({
    panes: [
      { id: "main", kind: "main", tabIds: ["agent-1"], activeTabId: "agent-1" },
      { id: "exp", kind: "explorer", tabIds: ["file-1"], activeTabId: "file-1" },
    ],
    tabs: [
      { id: "agent-1", paneId: "main", panelId: "paseo/agent", params: { agentId: "a1" }, locations: ["workspace"], title: "Agent", modified: false },
      { id: "file-1", paneId: "exp", panelId: "paseo/file", params: { path: "/tmp/under.md" }, locations: ["workspace", "explorer"], title: "under.md", modified: false },
    ],
    focusedPaneId: "main",
    focusedTabId: "agent-1",
    explorer: { visible: true },
  });
  // Focused tab is downloads history panel
  const historyFocused = makeLayout({
    panes: [{ id: "main", kind: "main", tabIds: ["dl"], activeTabId: "dl" }],
    tabs: [{ id: "dl", paneId: "main", panelId: "file-download/downloads", params: {}, locations: ["workspace", "explorer"], title: "Downloads", modified: false }],
    focusedPaneId: "main",
    focusedTabId: "dl",
    explorer: { visible: false },
  });
  // Hidden explorer with no focused main tab
  const hiddenExplorer = makeLayout({
    panes: [],
    tabs: [{ id: "file-1", paneId: "exp", panelId: "paseo/file", params: { path: "/tmp/hidden.md" }, locations: ["explorer"], title: "hidden.md", modified: false }],
    focusedPaneId: null,
    focusedTabId: null,
    explorer: { visible: false },
  });
  for (const layout of [agentFocused, historyFocused, hiddenExplorer]) {
    assert.equal(c.api.downloadFocusedFile(failRpc, "work", layout), false);
  }

  // Compact sheet file preview (`paneId: null`, `focusedTabId` points to the top sheet)
  const fileSheet = makeLayout({
    panes: [{ id: "main", kind: "main", tabIds: ["agent-1"], activeTabId: "agent-1" }],
    tabs: [
      { id: "agent-1", paneId: "main", panelId: "paseo/agent", params: { agentId: "a1" }, locations: ["workspace"], title: "Agent", modified: false },
      { id: "sheet-1", paneId: null, panelId: "paseo/file", params: { path: "/outside/sheet.md" }, locations: ["workspace"], title: "sheet.md", modified: false },
    ],
    focusedPaneId: "main",
    focusedTabId: "sheet-1",
    explorer: { visible: false },
  });
  assert.equal(c.api.downloadFocusedFile(async () => ({ transferId: "t", size: 0 }), "work", fileSheet), true);
  assert.equal(c.suggestedName(), "sheet.md");

  // Visible explorer fallback when no main tab is focused
  const explorerOnly = makeLayout({
    panes: [{ id: "exp", kind: "explorer", tabIds: ["file-1"], activeTabId: "file-1" }],
    tabs: [{ id: "file-1", paneId: "exp", panelId: "paseo/file", params: { path: "/outside/exp.txt" }, locations: ["explorer"], title: "exp.txt", modified: false }],
    focusedPaneId: null,
    focusedTabId: null,
    explorer: { visible: true },
  });
  assert.equal(c.api.getFocusedFilePath(explorerOnly.get()), "/outside/exp.txt");
});

test("an atomic save between chunks aborts the old transfer and a new download reads the updated file", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "paseo-download-"));
  const target = path.join(dir, "report.bin");
  const pending = path.join(dir, "report.tmp");
  const store = createTransferStore();
  try {
    const data = Buffer.alloc(CHUNK_BYTES + 1, 65);
    await writeFile(target, data);
    const transfer = await store.open(target);
    const first = await store.read(transfer.transferId, 0);
    assert.equal(first.nextOffset, CHUNK_BYTES);
    assert.equal(first.done, false);
    data.fill(66);
    await writeFile(pending, data);
    await rename(pending, target);
    await assert.rejects(store.read(transfer.transferId, first.nextOffset), /file changed/i);
    const fresh = await store.open(target);
    assert.equal((await store.read(fresh.transferId, CHUNK_BYTES)).base64, "Qg==");
  } finally {
    store.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("rejects large memory fallback before reading file data and leaves agent-tab save shortcuts alone", async () => {
  const c = await client(false);
  let reads = 0;
  await c.api.downloadFile(
    async (rpc: any) => {
      if (rpc.name === "download.open")
        return { transferId: "t", name: "huge", size: 65 * 1024 ** 2 };
      if (rpc.name === "download.read") reads++;
      return {};
    },
    "w",
    "/huge",
  );
  assert.equal(reads, 0);
  assert.equal(c.api.useDownloadRecords()[0].status, "failed");
  const emptyLayout = makeLayout({
    panes: [],
    tabs: [],
    focusedPaneId: null,
    focusedTabId: null,
    explorer: { visible: false },
  });
  assert.equal(
    c.api.downloadFocusedFile(
      () => {
        throw Error("unexpected RPC");
      },
      "w",
      emptyLayout,
    ),
    false,
  );
});

test("canceling an in-flight download aborts the file sink and closes the server handle", async () => {
  const c = await client(true);
  let release: (value: unknown) => void = () => {};
  let reading = false,
    closed = false;
  const pending = c.api.downloadFile(
    async (rpc: any) => {
      if (rpc.name === "download.open")
        return { transferId: "t", name: "x", size: 3 };
      if (rpc.name === "download.read") {
        reading = true;
        return new Promise((resolve) => {
          release = resolve;
        });
      }
      if (rpc.name === "download.close") closed = true;
      return {};
    },
    "w",
    "/x",
  );
  while (!reading) await new Promise((resolve) => setImmediate(resolve));
  c.api.cancelDownload(c.api.useDownloadRecords()[0].id);
  release({ base64: "YWJj", nextOffset: 3, done: true });
  await pending;
  assert.equal(c.api.useDownloadRecords()[0].status, "canceled");
  assert.equal(c.api.useDownloadRecords()[0].completedAt, null);
  assert.equal(c.written.length, 0);
  assert.equal(c.isAborted(), true);
  assert.equal(closed, true);
});
