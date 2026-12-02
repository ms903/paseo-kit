import assert from "node:assert/strict";
import { test } from "node:test";
import type { Transfer } from "../plugins/media-studio/client/state";
import { partitionTransfers } from "../plugins/media-studio/client/transfer-queue";

function transfer(id: number, status: Transfer["status"]): Transfer {
  return {
    id: String(id), name: "file-" + id, status, kind: "upload", target: "/renders", total: 100, done: 10,
    startedAt: id, error: null, retryAt: null, resumedFrom: 0, resultPath: null, uploadId: null,
    cancel: null, pause: null, resume: null,
  };
}

test("a long transfer stays visible after six newer completions and recoverable uploads stay out of clearable history", () => {
  const snapshots = [
    ...Array.from({ length: 7 }, (_, index) => transfer(12 - index, "done")),
    transfer(5, "paused"), transfer(4, "running"), transfer(3, "failed"), transfer(2, "retrying"), transfer(1, "canceled"),
  ];
  const { active, attention, finished } = partitionTransfers(snapshots);
  assert.deepEqual(active.map(row => row.id), ["4", "2"]);
  assert.deepEqual(attention.map(row => row.id), ["5", "3"]);
  assert.deepEqual(finished.map(row => row.id), ["12", "11", "10", "9", "8", "7", "6", "1"]);
});

test("resuming binds the saved progress before hashing and coalesces stale pending rows throughout the transfer", { timeout: 5000 }, async () => {
  const { build } = await import("esbuild");
  const { runInNewContext } = await import("node:vm");
  const { resolve } = await import("node:path");
  const bundle = await build({
    stdin: { contents: 'export * from "./transfers"; export {setPluginClient, useTransfers} from "./state";',
      resolveDir: resolve("plugins/media-studio/client") },
    bundle: true, platform: "browser", format: "cjs", external: ["react", "react-native"], write: false,
  });
  const context = {
    module: { exports: {} as any }, navigator: {}, Blob, setTimeout, clearTimeout, btoa,
    require(name: string) {
      if (name === "react-native") return { Platform: { OS: "web" } };
      if (name === "react") return { useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot() };
      throw new Error(name);
    },
  };
  runInNewContext(bundle.outputFiles[0].text, context);
  const api = context.module.exports;
  const file = new File(["x"], "scene.png");
  const pending = { uploadId: "upload-1", name: file.name, dir: "/render", size: 1, receivedBytes: 1,
    lastModified: file.lastModified, updatedAt: new Date().toISOString() };
  const staleList = [pending];
  let begins = 0, releaseBegin!: () => void, firstBegin!: () => void;
  const firstRequest = new Promise<void>(resolve => { firstBegin = resolve; });
  api.setPluginClient({ rpc: async ({ name }: { name: string }) => {
    if (name === "upload.begin") {
      begins++;
      if (begins === 1) await new Promise<void>(resolve => { releaseBegin = resolve; firstBegin(); });
      if (begins === 2) throw new Error("EACCES");
      return { uploadId: pending.uploadId, receivedBytes: 1, received: [[0, 1]] };
    }
    if (name === "upload.finish") return { path: "/render/scene.png" };
    throw new Error("Unexpected " + name);
  }});
  const observed = (status: Transfer["status"]) => {
    const rows: Transfer[] = api.useTransfers();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, status);
    assert.equal(rows[0].uploadId, pending.uploadId);
    assert.equal(rows[0].done, pending.receivedBytes);
    assert.equal(partitionTransfers(rows, staleList).pending.length, 0);
    return rows[0];
  };
  const first = api.resumePending(pending, file);
  observed("running");
  assert.equal((await api.resumePending(pending, file)).length, 0);
  assert.equal(await api.discardPending(pending), false);
  await firstRequest;
  observed("running").pause!();
  releaseBegin();
  await first;
  observed("paused").resume!();
  await new Promise(resolve => setImmediate(resolve));
  observed("failed").resume!();
  await new Promise(resolve => setImmediate(resolve));
  observed("done");
  assert.equal((await api.resumePending(pending, file)).length, 0);
  assert.equal(begins, 3);
});
