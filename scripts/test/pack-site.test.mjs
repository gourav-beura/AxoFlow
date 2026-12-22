import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { environments, packSite } from "../pack-site.mjs";
import { withTempDir } from "./temp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("packSite copies the prototype and writes the release stamp", () => {
  withTempDir((dir) => {
    const out = path.join(dir, "site");
    const packed = packSite({ root, environment: "dev", commit: "abc123", out });
    assert.deepEqual(packed, environments.dev);
    assert.equal(existsSync(path.join(out, "index.html")), true);
    assert.equal(existsSync(path.join(out, "assets/favicon.png")), true);
    assert.deepEqual(JSON.parse(readFileSync(path.join(out, "release.json"), "utf8")), {
      environment: "dev",
      commit: "abc123",
      site: "prototype",
    });
  });
});

test("packSite replaces a previous pack and rejects an unknown environment", () => {
  withTempDir((dir) => {
    const out = path.join(dir, "site");
    packSite({ root, environment: "dev", commit: "one", out });
    packSite({ root, environment: "prod", commit: "two", out });
    assert.equal(JSON.parse(readFileSync(path.join(out, "release.json"), "utf8")).commit, "two");
    assert.throws(() => packSite({ root, environment: "staging", commit: "x", out }), /unknown environment/);
  });
});
