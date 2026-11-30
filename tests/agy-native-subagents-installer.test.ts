import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const helper = fileURLToPath(new URL("../scripts/agy-native-subagents.mjs", import.meta.url));

test("the installer leaves newer daemons and locally modified providers intact", {
  skip: process.platform !== "linux",
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "paseo-native-agy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "dist/server/builtin-plugins/antigravity-provider");
  await mkdir(join(directory, "server"), { recursive: true });
  const entry = join(directory, "index.server.ts");
  const custom = "// locally installed provider\n";
  await writeFile(entry, custom);
  await writeFile(join(directory, "server/provider.ts"), "// custom provider\n");
  for (const [version, error] of [
    ["0.19.0", /Supported npm daemon versions/],
    ["0.18.2", /differs from the supported official build/],
  ] as const) {
    await writeFile(join(root, "package.json"), JSON.stringify({ name: "@getpaseo/server", version }));
    for (const action of ["install", "remove"]) {
      const result = spawnSync(process.execPath, [helper, action, "--server-dir", root], { encoding: "utf8" });
      assert.equal(result.status, 1);
      assert.match(result.stderr, error);
      assert.equal(await readFile(entry, "utf8"), custom);
    }
  }
});
