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
