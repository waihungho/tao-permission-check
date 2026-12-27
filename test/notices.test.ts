import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { noticesFor, packagesIn } from "../scripts/notices.ts";

const KNOWN = ["@noble/hashes", "@polkadot-api/metadata-builders", "@polkadot-api/substrate-bindings", "@polkadot-api/utils", "@scure/base", "scale-ts"];

test("bundled packages are found from the build's own file list", () => {
  assert.deepEqual(packagesIn([{ inputs: { "src/main.ts": {}, "node_modules/scale-ts/dist/x.js": {}, "node_modules/@scure/base/a/b.js": {}, "node_modules/@scure/base/c.js": {} } }]), ["node_modules/@scure/base", "node_modules/scale-ts"]);
});

test("each notice carries the package, a copyright line and the licence text", () => {
  const text = noticesFor(KNOWN.map((k) => `node_modules/${k}`));
  for (const k of KNOWN) assert.ok(text.includes(`${k}@`), k);
  assert.equal(text.match(/^Copyright \(c\)/gm)!.length, KNOWN.length);
  assert.equal(text.match(/Permission is hereby granted/g)!.length, KNOWN.length);
});

test("a licence nobody reviewed, or a missing licence text, stops the build", () => {
  const dir = mkdtempSync(join(tmpdir(), "tao-notices-"));
  try {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", version: "1.0.0", license: "GPL-3.0" }));
    assert.throws(() => noticesFor([dir]), /has not been reviewed/);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", version: "1.0.0", license: "MIT" }));
    assert.throws(() => noticesFor([dir]), /ships no licence text/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
