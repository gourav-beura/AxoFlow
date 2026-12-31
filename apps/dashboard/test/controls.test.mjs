import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import jobsSample from "../../../packages/api/samples/jobs.json" with { type: "json" };
import { PREVIEW_CONTROLS } from "../src/features/controls/previewControls.ts";
import { createApp, createRenderer, visibleText } from "./render.mjs";

const css = readFileSync(new URL("../src/features/controls/controls.css", import.meta.url), "utf8");

let live;
let samples;
let app;

before(async () => {
  live = await createRenderer({ samples: false });
  samples = await createRenderer({ samples: true });
  app = await createApp();
});

after(async () => {
  await live?.close();
  await samples?.close();
  await app?.close();
});

const loaded = () => live.html("/controls");

test("Controls shows the preview label, two groups, and invented run settings", async () => {
  const html = await loaded();
  const text = visibleText(html);
  assert.match(text, /Preview, sample data/);
  assert.match(text, /These controls change this page only/);
  assert.match(text, /The real run settings did not change/);
  assert.match(html, /<h2 class="h">Run settings<\/h2>/);
  assert.match(html, /<h2 class="h">Mode and appearance<\/h2>/);
  assert.match(text, /Pause all/);
  assert.match(text, /Daily start time/);
  assert.match(text, /Daily cap/);
  assert.match(text, /Dry run/);
  assert.match(text, /Forms are filled but never sent/);
  assert.match(text, /Approval mode by platform/);
  assert.match(text, /Flagged applications always wait for you/);
  assert.match(text, /Greenhouse/);
  assert.match(text, /The worker fills these forms/);
  assert.match(text, /Ashby/);
  assert.match(text, /Lever/);
  assert.match(text, /Workday/);
  assert.match(text, /Guided/);
  assert.match(text, /Appearance/);
  assert.match(text, /Use the theme button in the toolbar/);
  assert.match(html, /href="\/profile"/);
  assert.match(text, /Open/);
  assert.match(text, /12/);
  assert.doesNotMatch(text, /Run now/);
  assert.doesNotMatch(text, /Reset the prototype/);
  assert.doesNotMatch(text, /Prototype speed/);
  assert.match(html, />Approve</);
  assert.match(html, />Automatic</);
  assert.doesNotMatch(html, /aria-label="pause"/i);
  assert.doesNotMatch(html, /aria-label="resume"/i);
  assert.doesNotMatch(html, /aria-label="save"/i);
});

test("Controls loading, empty, and error keep the preview label", async () => {
  const loading = await live.component("/src/features/controls/ControlsPage.tsx", "ControlsStateView", {
    state: { status: "loading" },
    retry: () => undefined,
  }, "/controls");
  assert.match(visibleText(loading), /Preview, sample data/);
  assert.doesNotMatch(visibleText(loading), /Run settings/);

  const empty = await live.component("/src/features/controls/ControlsPage.tsx", "ControlsStateView", {
    state: {
      status: "ready",
      value: { ...PREVIEW_CONTROLS, platforms: [] },
      loadedAt: 0,
      refreshFailed: false,
    },
    retry: () => undefined,
  }, "/controls");
  assert.match(visibleText(empty), /Preview, sample data/);
  assert.match(visibleText(empty), /No preview controls/);

  const failed = await live.component("/src/features/controls/ControlsPage.tsx", "ControlsStateView", {
    state: { status: "failed", failure: "failed" },
    retry: () => undefined,
  }, "/controls");
  assert.match(visibleText(failed), /Preview, sample data/);
  assert.match(visibleText(failed), /Couldn't load this page/);
  assert.match(failed, />Retry</);
  assert.doesNotMatch(visibleText(failed), /Pause all/);
});

test("the sample site Controls page uses the same preview settings", () => {
  const text = visibleText(samples.html("/controls"));
  assert.match(text, /Preview, sample data/);
  assert.match(text, /Run settings/);
  assert.match(text, /Pause all/);
  assert.doesNotMatch(text, /come later/);
});

test("Controls phone rows keep 44px targets and a 16px time field", () => {
  assert.match(css, /@media \(max-width: 899px\) \{[\s\S]*\.controls-page \.list > div \{[^}]*min-height:\s*44px;/);
  assert.match(css, /@media \(max-width: 899px\) \{[\s\S]*\.controls-page \.sw::before \{[^}]*inset:\s*-9px -1px;/);
  assert.match(css, /@media \(max-width: 899px\) \{[\s\S]*\.controls-page \.inp \{[^}]*font-size:\s*16px;/);
  assert.match(css, /\.controls-cap \{[^}]*min-width:/);
});

test("Controls presses stay on the page, say the real setting did not change, and leave Home unpaused", async () => {
  const page = await app.mount("/controls");
  assert.equal(page.requests.length, 0, "Controls requests nothing");
  assert.match(page.doc.body.textContent, /Preview, sample data/);
  assert.equal(page.button("Pause all")?.getAttribute("aria-checked"), "false");
  assert.equal(page.button("Dry run")?.getAttribute("aria-checked"), "true");

  await page.click(page.button("Pause all"));
  assert.equal(page.button("Pause all")?.getAttribute("aria-checked"), "true");
  assert.match(page.doc.body.textContent, /The real run was not paused or resumed/);
  assert.equal(page.requests.length, 0);

  await page.click(page.button("Raise the cap"));
  assert.match(page.doc.body.textContent, /13/);
  assert.match(page.doc.body.textContent, /The real cap did not change/);

  await page.click(page.button("Dry run"));
  assert.equal(page.button("Dry run")?.getAttribute("aria-checked"), "false");
  assert.match(page.doc.body.textContent, /The real dry-run setting did not change/);

  await page.click(page.button("Automatic"));
  assert.equal(page.button("Automatic")?.getAttribute("aria-pressed"), "true");
  assert.match(page.doc.body.textContent, /The real mode did not change/);

  const start = page.doc.body.querySelectorAll("input").find((input) => input.getAttribute("aria-label") === "Daily start time");
  assert.ok(start);
  await page.act(() => { page.props(start).onChange({ target: { value: "10:30" } }); });
  assert.match(page.doc.body.textContent, /The real start time did not change/);
  assert.equal(page.requests.length, 0);

  await page.go("Home");
  await page.answer("/api/jobs", 200, jobsSample);
  assert.doesNotMatch(page.doc.body.textContent, /Paused\. Nothing will run/);
  assert.doesNotMatch(page.doc.body.textContent, /Preview, sample data/);

  await page.go("Controls");
  assert.equal(page.button("Pause all")?.getAttribute("aria-checked"), "false", "a new visit starts unpaused");
  assert.equal(page.requests.every((request) => request.url === "/api/jobs"), true);
  await page.unmount();
});
