// Preview fixtures stay on the six preview routes. Home, Jobs, Profile and the job page never import them.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createRenderer, visibleText } from "./render.mjs";

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
const LIVE_PAGES = [
  "features/home",
  "features/board",
  "features/profile",
  "features/application",
];
const FIXTURE_MARKERS = ["preview-review-", "Cedar Analytics", "Harbor Notes", "previewToday", "previewJobs"];

let live;

before(async () => {
  live = await createRenderer({ samples: false });
});

after(async () => {
  await live?.close();
});

function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full) : [full];
  });
}

test("preview fixtures are unreachable from Home, Jobs, Profile, and the job page", () => {
  for (const folder of LIVE_PAGES) {
    for (const file of filesUnder(path.join(src, folder))) {
      if (!/\.(ts|tsx)$/.test(file)) continue;
      const text = readFileSync(file, "utf8");
      assert.equal(text.includes("previewJobs"), false, file);
      assert.equal(text.includes("previewToday"), false, file);
      assert.equal(text.includes("PREVIEW_JOBS"), false, file);
      assert.equal(text.includes("Cedar Analytics"), false, file);
    }
  }
});

test("Home, Jobs, Profile and a job page show no preview label or preview company", () => {
  for (const page of ["/", "/jobs", "/profile", "/jobs/12"]) {
    const text = visibleText(live.html(page));
    assert.doesNotMatch(text, /Preview, sample data/, page);
    assert.doesNotMatch(live.html(page), /preview-frame/, page);
    for (const marker of FIXTURE_MARKERS) {
      assert.equal(text.includes(marker), false, `${page} ${marker}`);
    }
  }
});
