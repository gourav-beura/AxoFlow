import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import jobsSample from "../../../packages/api/samples/jobs.json" with { type: "json" };
import { createRenderer, visibleText } from "./render.mjs";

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

test("Today keeps real counts and preview sections apart, and the cap ring is preview", async () => {
  const html = await live.component("/src/features/today/TodayView.tsx", "TodayView", {
    jobs: jobsSample.jobs,
    pull,
    scoring: jobsSample.scoring,
    fills: [],
  }, "/today");
  const text = visibleText(html);
  assert.match(text, /Your jobs/);
  assert.match(text, /Applied today/);
  assert.match(text, /The Found count includes them/);
  assert.match(text, /Preview, sample data/);
  assert.match(text, /Preview cap/);
  assert.match(text, /Cedar Analytics/);
  assert.doesNotMatch(text, /Run now/);
  assert.match(html, /data-pipeline/);
  assert.match(html, /today-fun-label/);
  assert.match(text, /Applied today/);
  assert.match(text, /Need you/);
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
