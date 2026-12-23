// AC9 for the toolbar heading: focus moves when the route changes, and not when data arrives or a job's name changes.
// The effects do not run on the server, so the test reads the one effect that moves focus and checks its dependencies.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(new URL("../src/features/shell/Shell.tsx", import.meta.url), "utf8");

function focusEffectDependencies() {
  const match = /useEffect\(\(\) => \{\s*headingRef\.current\?\.focus\(\);\s*\}, \[([^\]]*)\]\);/.exec(source);
  assert.ok(match, "the focus effect is present");
  return match[1].split(",").map((name) => name.trim()).filter((name) => name !== "");
}

test("the heading takes focus only when the route changes", () => {
  assert.deepEqual(focusEffectDependencies(), ["pathname"]);
});

test("the document title effect does not move focus, and the heading is the only focus target", () => {
  assert.equal((source.match(/headingRef\.current\?\.focus\(\)/g) ?? []).length, 1);
});
