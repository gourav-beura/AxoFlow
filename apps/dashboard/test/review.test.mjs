import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import jobsSample from "../../../packages/api/samples/jobs.json" with { type: "json" };
import { createRenderer, visibleText } from "./render.mjs";
import { PREVIEW_JOBS } from "../src/features/review/previewJobs.ts";

let live;

before(async () => {
  live = await createRenderer({ samples: false });
});

after(async () => {
  await live?.close();
});

test("Review loading, empty, error, preview label, invented jobs, and the real waiting line", async () => {
  const loading = live.html("/review");
  assert.match(visibleText(loading), /Preview, sample data/);
  assert.doesNotMatch(visibleText(loading), /Cedar Analytics/);
  assert.doesNotMatch(loading, /preview-page/);

  const loaded = await live.component("/src/features/review/ReviewView.tsx", "ReviewView", {
    waitingCount: 2,
    jobs: PREVIEW_JOBS,
  }, "/review");
  const text = visibleText(loaded);
  assert.match(text, /2 of your jobs are waiting. Open them on the Jobs board/);
  assert.match(text, /Cedar Analytics/);
  assert.match(text, /This page does not approve a letter/);
  assert.doesNotMatch(text, /Run now/);
  const flagged = PREVIEW_JOBS.filter((job) => job.flags.length > 0);
  const batch = PREVIEW_JOBS.filter((job) => job.flags.length === 0);
  for (const job of flagged) {
    assert.match(text, new RegExp(job.company));
  }
  assert.match(loaded, /Look at these one by one/);
  assert.equal(loaded.includes(`Include ${flagged[0].company}`), false);
  assert.match(loaded, new RegExp(`Include ${batch[0].company}`));
  assert.match(loaded, /Change mode/);
  assert.match(loaded, /href="\/controls"/);
  assert.doesNotMatch(loaded, /href="\/jobs\//);
  assert.match(loaded, /aria-label="View brief for Cedar Analytics"/);
  assert.match(loaded, /aria-label="Review Pebble Health"/);

  const empty = await live.component("/src/features/review/ReviewView.tsx", "ReviewView", {
    waitingCount: 0,
    jobs: [],
  }, "/review");
  assert.match(visibleText(empty), /No clean applications are waiting/);
  assert.match(visibleText(empty), /0 of your jobs are waiting/);

  const failed = await live.component("/src/features/review/ReviewPage.tsx", "ReviewStateView", {
    state: { status: "failed", failure: "failed" },
    retry: () => undefined,
  }, "/review");
  assert.match(visibleText(failed), /Couldn't load this page/);
  assert.match(failed, />Retry</);
  assert.doesNotMatch(visibleText(failed), /Cedar Analytics/);
});

test("Review sample jobs are not the API sample companies, and waiting uses Needs you stages", async () => {
  const waiting = jobsSample.jobs.filter((job) =>
    job.stage === "awaiting_approval" || job.stage === "needs_you" || job.stage === "with_you").length;
  const loaded = await live.component("/src/features/review/ReviewView.tsx", "ReviewView", {
    waitingCount: waiting,
    jobs: PREVIEW_JOBS,
  }, "/review");
  assert.doesNotMatch(visibleText(loaded), /Northwind Analytics/);
  assert.match(visibleText(loaded), new RegExp(`${String(waiting)} of your jobs are waiting`));
});

test("Review batch checkboxes keep a 44px press place on a narrow screen", () => {
  const css = readFileSync(new URL("../src/features/review/review.css", import.meta.url), "utf8");
  assert.match(css, /@media \(max-width: 899px\) \{[\s\S]*\.review-tick \{[^}]*width:\s*44px;[^}]*height:\s*44px;/);
});
