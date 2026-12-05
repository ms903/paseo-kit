import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Attribution } from "../plugins/antigravity-accounts/server/attribution";
import { AccountStore } from "../plugins/antigravity-accounts/server/accounts";
import { writeObject } from "../plugins/antigravity-accounts/server/files";
import { accountData } from "../plugins/ccusage-stats/server/antigravity-attribution";

test("actual account writer and attribution writer remain readable by usage attribution", async () => {
  const home = await mkdtemp(join(tmpdir(), "rev4-contract-")), previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  const directory = join(home, "plugin-data", "antigravity-accounts");
  const session = "10000000-0000-4000-8000-000000000001";
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeObject(join(directory, "kit-state.json"), { version: 1, accounts: [{ id: "default", label: "System account", note: "", quota: null, legacy: false }], defaultId: "default" });
    const state = await new AccountStore({ data: directory } as never).read();
    assert.equal(state.accounts[0].label, "System account");
    await new Attribution(directory).record(session, "default", 123);
    const read = await accountData();
    assert.deepEqual(read.byId.get(session), [{ accountId: "default", since: 123 }]);
    assert.equal(read.labels.get("default"), state.accounts[0].label);
  } finally { if (previous === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous; await rm(home, { recursive: true, force: true }); }
});

// Parse source rather than matching comments or strings that only resemble imports.
test("all ten plugins retain Chinese metadata, license notices and local source imports", async (t) => {
  const { readdir, readFile } = await import("node:fs/promises");
  const { resolve, relative, isAbsolute, extname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { createRequire } = await import("node:module");
  const ts: typeof import("../plugins/ccusage-stats/node_modules/typescript") = createRequire(new URL("../plugins/ccusage-stats/package.json", import.meta.url))("typescript");
  const plugins = fileURLToPath(new URL("../plugins/", import.meta.url));
  const directories = (await readdir(plugins, { withFileTypes: true })).filter(entry => entry.isDirectory());
  assert.equal(directories.length, 10);
  for (const directory of directories) {
    await t.test(directory.name, async () => {
      const root = join(plugins, directory.name);
      const manifest = JSON.parse(await readFile(join(root, "paseo-plugin.json"), "utf8"));
      for (const key of ["name", "description"]) {
        assert.equal(typeof manifest.translations?.["zh-CN"]?.[key], "string", `${directory.name}: Chinese ${key}`);
        assert.ok(manifest.translations["zh-CN"][key].trim(), `${directory.name}: empty Chinese ${key}`);
      }
      for (const name of ["LICENSE", "NOTICE"]) assert.match(await readFile(join(root, name), "utf8"), /\S/, `${directory.name}/${name}`);
      const sources: string[] = [];
      async function collect(folder: string) {
        for (const entry of await readdir(folder, { withFileTypes: true })) {
          const file = join(folder, entry.name);
          if (entry.isDirectory()) await collect(file);
          else if (/\.(?:[cm]?[jt]s|[jt]sx)$/.test(entry.name)) sources.push(file);
        }
      }
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (entry.isFile() && /^index\./.test(entry.name) && /\.(?:[cm]?[jt]s|[jt]sx)$/.test(entry.name)) sources.push(join(root, entry.name));
        if (entry.isDirectory() && ["client", "server", "shared"].includes(entry.name)) await collect(join(root, entry.name));
      }
      assert.ok(sources.length, `${directory.name}: no source files scanned`);
      let references = 0;
      for (const file of sources) {
        const source = ts.createSourceFile(file, await readFile(file, "utf8"), ts.ScriptTarget.Latest, true,
          extname(file) === ".tsx" || extname(file) === ".jsx" ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        function check(literal: import("../plugins/ccusage-stats/node_modules/typescript").Node | undefined) {
          if (!literal || !ts.isStringLiteralLike(literal) || !literal.text.startsWith(".")) return;
          references++;
          const target = resolve(file, "..", literal.text), path = relative(root, target);
          assert.ok(path !== ".." && !path.startsWith("../") && !isAbsolute(path), `${file}: import ${literal.text} escapes ${root}`);
        }
        function visit(node: import("../plugins/ccusage-stats/node_modules/typescript").Node) {
          if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) check(node.moduleSpecifier);
          else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) check(node.moduleReference.expression);
          else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === "require")) check(node.arguments[0]);
          ts.forEachChild(node, visit);
        }
        visit(source);
      }
      t.diagnostic(`${directory.name}: ${sources.length} source files, ${references} relative references, 0 escapes`);
    });
  }
});
