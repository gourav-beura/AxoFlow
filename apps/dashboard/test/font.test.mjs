import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("the text is set in Figtree, served with the site", () => {
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  assert.match(css, /--font: "Figtree", -apple-system,/);
  assert.match(css, /url\("\.\/fonts\/figtree-variable\.woff2"\)/);
  assert.ok(readFileSync(new URL("../src/app/fonts/figtree-variable.woff2", import.meta.url)).byteLength > 20000);
});
