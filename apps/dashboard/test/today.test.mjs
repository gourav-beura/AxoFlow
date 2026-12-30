import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import jobsSample from "../../../packages/api/samples/jobs.json" with { type: "json" };
import { createRenderer, visibleText } from "./render.mjs";
import { columnForJob } from "../src/components/jobColumn.ts";

const css = readFileSync(new URL("../src/features/today/today.css", import.meta.url), "utf8");

let live;

before(async () => {
  live = await createRenderer({ samples: false });
});

after(async () => {
  await live?.close();
});

const pull = {
  ...jobsSample.pull,
  notShown: 4,
};

function countColumn(jobs, column) {
  return jobs.filter((job) => columnForJob(job) === column).length;
}

test("Today keeps real counts and preview sections apart, and the cap ring is preview", async () => {
  const html = await live.component("/src/features/today/TodayView.tsx", "TodayView", {
    jobs: jobsSample.jobs,
    pull,
    scoring: jobsSample.scoring,
    fills: [{ jobId: "j_001", company: "A", title: "B", state: "filling", reason: null, position: 1, filled: 1, total: 2, startedAt: "2026-12-30T12:00:00Z", step: "filling", round: 1, verdict: null, problem: null, failed: [] }],
  }, "/today");
  const text = visibleText(html);
  const needYou = countColumn(jobsSample.jobs, "Needs you");
  const found = countColumn(jobsSample.jobs, "Found") + pull.notShown;
  const dateText = new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  assert.match(text, /Your jobs/);
  assert.match(text, new RegExp(dateText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(text, /Applied today\s+0/);
  assert.match(text, new RegExp(`Need you\\s+${String(needYou)}`));
  assert.match(text, /Filling now\s+1/);
  assert.match(text, /The Found count includes them/);
  assert.match(html, new RegExp(`aria-label="Found: ${String(found)}"`));
  assert.match(text, /Preview, sample data/);
  assert.match(text, /Preview cap/);
  assert.match(text, /Cedar Analytics/);
  assert.doesNotMatch(text, /Run now/);
  assert.match(html, /data-pipeline/);
  for (const column of ["Found", "Preparing", "Needs you", "Ready", "Applied", "Replies"]) {
    assert.match(html, new RegExp(`class="today-fun-label">${column}<`));
    assert.match(html, /class="today-fun-bar"/);
    assert.match(html, /class="today-fun-n"/);
  }
  assert.match(html, /aria-pressed="true"/);
  assert.match(html, /aria-label="Mon 2"/);
});

test("Today counts a job submitted on the local day as applied today", async () => {
  const submitted = jobsSample.jobs.find((job) => job.submittedAt !== null);
  assert.ok(submitted);
  const jobs = jobsSample.jobs.map((job) =>
    job.id === submitted.id ? { ...job, submittedAt: new Date().toISOString() } : job);
  const html = await live.component("/src/features/today/TodayView.tsx", "TodayView", {
    jobs,
    pull: jobsSample.pull,
    scoring: jobsSample.scoring,
    fills: [],
  }, "/today");
  assert.match(visibleText(html), /Applied today\s+1/);
});

test("Today loading and empty states keep the preview label", async () => {
  const loading = live.html("/today");
  assert.match(visibleText(loading), /Preview, sample data/);
  assert.doesNotMatch(visibleText(loading), /Pipeline right now/);
  assert.doesNotMatch(loading, /preview-page/);

  const empty = await live.component("/src/features/today/TodayView.tsx", "TodayView", {
    jobs: [],
    pull: { ...jobsSample.pull, notShown: 0 },
    scoring: jobsSample.scoring,
    fills: [],
  }, "/today");
  assert.match(visibleText(empty), /No jobs yet/);
  assert.match(visibleText(empty), /Preview cap/);
});

test("Today pipeline labels have their own wrapping column and stack at 390px", () => {
  assert.match(css, /\.today-fun \{[^}]*grid-template-columns:\s*minmax\(7\.5rem, 11rem\) minmax\(0, 1fr\) auto;/);
  assert.match(css, /\.today-fun-label \{[^}]*overflow-wrap:\s*anywhere;/);
  assert.match(css, /@media \(max-width: 390px\) \{\s*\.today-fun \{\s*grid-template-columns:\s*minmax\(0, 1fr\) auto;/);
  assert.match(css, /\.today-fun-label \{\s*grid-column:\s*1 \/ -1;/);
});

test("Today error state keeps the preview label and Retry", async () => {
  const failed = await live.component("/src/features/today/TodayPage.tsx", "TodayStateView", {
    state: { status: "failed", failure: "failed" },
    retry: () => undefined,
  }, "/today");
  assert.match(visibleText(failed), /Preview, sample data/);
  assert.match(visibleText(failed), /Couldn't load this page/);
  assert.match(failed, />Retry</);
});
