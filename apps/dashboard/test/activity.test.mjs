import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { createRenderer, visibleText } from "./render.mjs";

const css = readFileSync(new URL("../src/features/activity/activity.css", import.meta.url), "utf8");
const pageSrc = readFileSync(new URL("../src/features/activity/ActivityPage.tsx", import.meta.url), "utf8");
const FORBIDDEN = ["Northwind Analytics", "Priya Raman", "Cedar Analytics", "Harbor Notes"];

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

test("Activity shows invented history, the preview label, and no write or job link", async () => {
  const html = live.html("/activity");
  const text = visibleText(html);
  assert.match(text, /Preview, sample data/);
  assert.doesNotMatch(text, /Activity is a preview page/);
  assert.doesNotMatch(text, /calendar and rates come later/);
  assert.match(text, /Activity calendar/);
  assert.match(text, /Applied per day/);
  assert.match(text, /Daily goal/);
  assert.match(text, /From found to interview/);
  assert.match(text, /Outcomes/);
  assert.match(text, /By source/);
  assert.match(text, /By week/);
  assert.match(text, /This page does not record an outcome/);
  assert.doesNotMatch(text, /Run now/);
  assert.doesNotMatch(text, /Ask Axo/);
  assert.doesNotMatch(text, /How it works/);
  assert.doesNotMatch(html, /href="\/jobs\//);
  assert.match(html, /aria-label="Calendar shows"/);
  assert.match(html, /aria-label="Days shown"/);
  assert.match(html, /aria-label="Date range"/);
  assert.match(html, /class="activity-fun-label"/);
  assert.match(html, /class="activity-fun-bar"/);
  assert.match(html, /class="activity-fun-n"/);
  for (const name of FORBIDDEN) {
    assert.equal(text.includes(name), false, name);
  }
  assert.match(await samples.html("/activity"), /Preview, sample data/);
});

test("Activity loading, empty, and error keep the preview label", async () => {
  const loading = await live.component("/src/features/activity/ActivityPage.tsx", "ActivityStateView", {
    state: { status: "loading" },
    retry: () => undefined,
  }, "/activity");
  assert.match(visibleText(loading), /Preview, sample data/);
  assert.doesNotMatch(visibleText(loading), /Activity calendar/);

  const { PREVIEW_ACTIVITY } = await live.load("/src/features/activity/previewActivity.ts");
  const empty = await live.component("/src/features/activity/ActivityPage.tsx", "ActivityStateView", {
    state: { status: "ready", value: { ...PREVIEW_ACTIVITY, days: [], outcomes: [] } },
    retry: () => undefined,
  }, "/activity");
  assert.match(visibleText(empty), /No preview history yet/);
  assert.match(visibleText(empty), /Preview, sample data/);

  const failed = await live.component("/src/features/activity/ActivityPage.tsx", "ActivityStateView", {
    state: { status: "failed", failure: "failed" },
    retry: () => undefined,
  }, "/activity");
  assert.match(visibleText(failed), /Couldn't load this page/);
  assert.match(failed, />Retry</);
  assert.doesNotMatch(visibleText(failed), /Activity calendar/);
});

test("Activity source stays in the feature folder and the page sends no request", () => {
  assert.equal(pageSrc.includes("fetch("), false);
  assert.equal(pageSrc.includes("getJobs"), false);
  assert.match(css, /min-height:\s*44px/);
  assert.match(css, /min-width:\s*44px/);
  assert.match(css, /@media \(max-width: 430px\)/);
  assert.match(css, /activity-fun-label/);
  assert.match(css, /overflow-x:\s*auto/);
  assert.match(css, /touch-action:\s*pan-x pan-y/);
});
