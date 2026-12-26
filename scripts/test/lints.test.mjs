import assert from "node:assert/strict";
import { test } from "node:test";
import { runCargo, writeProbe } from "./cargo.mjs";
import { withTempDir } from "./temp.mjs";

test("a crate using the shared lints fails to build with an unsafe block", () => {
  withTempDir((dir) => {
    const manifest = writeProbe(dir, { source: "pub fn read(x: &i32) -> i32 { unsafe { *(x as *const i32) } }\n" });
    const result = runCargo(["check"], manifest);
    assert.equal(result.ok, false);
    assert.match(result.output, /usage of an `unsafe` block/);
  });
});

test("a crate using the shared lints fails clippy with unwrap in library code", () => {
  withTempDir((dir) => {
    const manifest = writeProbe(dir, {
      source: 'pub fn first(values: &[i32]) -> i32 { *values.first().unwrap() }\n',
    });
    const result = runCargo(["clippy"], manifest, ["-D", "warnings"]);
    assert.equal(result.ok, false);
    assert.match(result.output, /unwrap_used|used `unwrap\(\)`/);
  });
});

test("a crate using the shared lints passes when it has no unsafe code or unwrap", () => {
  withTempDir((dir) => {
    const manifest = writeProbe(dir, {
      source: "pub fn first(values: &[i32]) -> Option<i32> { values.first().copied() }\n",
    });
    const result = runCargo(["clippy"], manifest, ["-D", "warnings"]);
    assert.equal(result.ok, true, result.output);
  });
});
