import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import jobsSample from "../../../packages/api/samples/jobs.json" with { type: "json" };
import { createRenderer, visibleText } from "./render.mjs";
const css = readFileSync(new URL("../src/features/today/today.css", import.meta.url), "utf8");

let live;
let samples;

before(async () => {
  live = await createRenderer({ samples: false });
  samples = await createRenderer({ samples: true });
});

after(async () => {
  await live?.close();
  await samples?.close();
});

const pull = {
  ...jobsSample.pull,
  notShown: 4,
};

test("Today keeps real counts and preview sections apart, and the cap ring is preview", async () => {
  const html = await live.component("/src/features/today/TodayView.tsx", "TodayView", {
    jobs: jobsSample.jobs,
    pull,
    scoring: jobsSample.scoring,
    fills: [{ jobId: "j_001", company: "A", title: "B", state: "filling", reason: null, position: 1, filled: 1, total: 2, startedAt: "2026-12-30T12:00:00Z", step: "filling", round: 1, verdict: null, problem: null, failed: [] }],
  }, "/today");
  const text = visibleText(html);
  // Sample stages awaiting_approval, needs_you and with_you are the four Needs you jobs.
  const needYou = 4;
  // Two sample jobs are Found, plus the four not shown.
  const found = 6;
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

test("Today pipeline labels have their own wrapping column and stack at 390px", async () => {
  const html = await live.component("/src/features/today/TodayView.tsx", "TodayView", {
    jobs: jobsSample.jobs,
    pull: jobsSample.pull,
    scoring: jobsSample.scoring,
    fills: [],
  }, "/today");
  for (const column of ["Found", "Preparing", "Needs you", "Ready", "Applied", "Replies"]) {
    const row = new RegExp(
      `class="today-fun-label">${column}</span>\\s*<div class="today-fun-bar"[^>]*>[\\s\\S]*?</div>\\s*<b class="today-fun-n">`,
    );
    assert.match(html, row, `${column} keeps its label, bar and count as separate pieces`);
  }
  assert.match(css, /\.today-fun \{[^}]*grid-template-columns:\s*minmax\(7\.5rem, 11rem\) minmax\(0, 1fr\) auto;/);
  assert.match(css, /\.today-fun-label \{[^}]*overflow-wrap:\s*anywhere;/);
  assert.match(css, /@media \(max-width: 430px\) \{\s*\.today-fun \{\s*grid-template-columns:\s*minmax\(0, 1fr\) auto;/);
  assert.match(css, /\.today-fun-label \{\s*grid-column:\s*1 \/ -1;/);
});

test("Today week bars can shrink so a 320px phone does not scroll sideways", () => {
  assert.match(css, /\.today-bc \{[^}]*min-width:\s*0;/);
  assert.doesNotMatch(css, /\.today-bc \{[^}]*min-width:\s*2\.2rem;/);
});

test("Today uses the prototype xl ring and week-bar sizes", async () => {
  const html = await live.component("/src/features/today/TodayView.tsx", "TodayView", {
    jobs: jobsSample.jobs,
    pull: jobsSample.pull,
    scoring: jobsSample.scoring,
    fills: [],
  }, "/today");
  assert.match(html, /class="ring xl"/);
  assert.match(css, /\.today-page \.ring\.xl \{[^}]*width:\s*116px;[^}]*height:\s*116px;/);
  assert.match(css, /\.today-bars \{[^}]*height:\s*150px;/);
  assert.match(css, /\.today-bt > i \{[^}]*max-width:\s*30px;/);
});

test("the sample site Today uses the sample search and scoring lines, not invented off lines", () => {
  const text = visibleText(samples.html("/today"));
  assert.match(text, /Preview, sample data/);
  assert.doesNotMatch(text, /The company board search is off/);
  assert.doesNotMatch(text, /Match scores are off/);
  assert.match(text, /Last search finished/);
  assert.doesNotMatch(text, /12\/25\/2026, 12:00:00 AM/);
  assert.match(text, /Scoring 1 job, 2 waiting/);
  assert.doesNotMatch(text, /Scoring 1 jobs/);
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
