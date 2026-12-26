// The build setting under plain Node (no Vite, so import.meta.env is undefined): reading it must not throw, and the
// API is the default.
import assert from "node:assert/strict";
import { test } from "node:test";
import { SAMPLE_DATA, SAMPLE_SETTING } from "../src/api/config.ts";

test("reading the build setting under plain Node does not throw, and the API is the default", () => {
  assert.equal(SAMPLE_SETTING, "samples");
  assert.equal(SAMPLE_DATA, false);
});
