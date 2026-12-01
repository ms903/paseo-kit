import assert from "node:assert/strict";
import { test } from "node:test";
import { betterPaseoRow } from "../plugins/paseo-latex-companion/client/overlay";

test("recognizes Better Paseo ownership on both sides of the 0.18.2 row ID change", () => {
  for (const key of ["better-paseo/reply/0", JSON.stringify(["better-paseo", 'reply/"a"', "reply/0"])]) {
    assert.equal(betterPaseoRow(key), true);
  }
  for (const key of [null, "", '["better-paseo"', "better-paseo-tools/0", '["tools","better-paseo","0"]']) {
    assert.equal(betterPaseoRow(key), false);
  }
});
