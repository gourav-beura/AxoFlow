// The mascot is the prototype's drawing (design/prototype/mascot.js), and its state says what is really happening.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import jobsSample from "../../../packages/api/samples/jobs.json" with { type: "json" };
import profileSample from "../../../packages/api/samples/profile.json" with { type: "json" };
import readingSample from "../../../packages/api/samples/resume-reading.json" with { type: "json" };
import { createApp } from "./render.mjs";

const STATES = ["idle", "listen", "work", "recall", "talk"];
const source = readFileSync(new URL("../design/prototype/mascot.js", import.meta.url), "utf8");
const prototype = { exports: {} };
new Function("module", source)(prototype);
const { axo, AXO_CSS } = prototype.exports;

const PDF = new File(["%PDF-1.7 invented"], "cv.pdf", { type: "application/pdf" });
const NO_PROFILE = { profile: null, resumeReading: "ready" };
// One job being sent, and the same job paused or in another stage.
const sending = jobsSample.jobs.find((job) => job.stage === "submitting");
const boardOf = (change) => ({ ...jobsSample, jobs: [{ ...sending, ...change }] });

let app;

before(async () => { app = await createApp(); });
after(async () => { await app.close(); });

// Every element with its depth and attributes, so two drawings compare shape by shape.
function shapes(svg) {
  const found = [];
  let depth = 0;
  for (const [, closing, tag, attributes, self] of svg.matchAll(/<(\/?)([a-zA-Z]+)([^>]*?)(\/?)>/g)) {
    if (closing !== "") {
      depth -= 1;
      continue;
    }
    const pairs = [...attributes.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, name, value]) => `${name}=${value}`);
    found.push(`${String(depth)} ${tag} ${pairs.sort().join(" ")}`);
    if (self === "") depth += 1;
  }
  return found;
}

test("the component draws the same shapes as mascot.js in all five states", async () => {
  for (const state of STATES) {
    const html = await app.renderer.component("/src/components/Axolotl.tsx", "Axolotl", { state, size: 72 });
    assert.deepEqual(shapes(html), shapes(axo(state, 72)), state);
  }
});

test("every rule and keyframe of mascot.js is in the component's style sheet", () => {
  const squash = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, "").replace(/;}/g, "}");
  const css = squash(readFileSync(new URL("../src/components/Axolotl.css", import.meta.url), "utf8"));
  const rules = AXO_CSS.split("\n").map((line) => squash(line)).filter((line) => line !== "" && !line.startsWith("@media"));
  assert.ok(rules.length > 30);
  for (const rule of rules) assert.ok(css.includes(rule), rule);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{\.axo\*\{animation:none!important\}\}/);
});

test("when several things happen at once the order is listen, work, recall, talk, idle", async () => {
  const { moodOf } = await app.renderer.load("/src/components/MoodContext.tsx");
  assert.equal(moodOf([]), "idle");
  assert.equal(moodOf(["talk"]), "talk");
  assert.equal(moodOf(["talk", "recall"]), "recall");
  assert.equal(moodOf(["talk", "recall", "work"]), "work");
  assert.equal(moodOf(["talk", "work", "listen", "recall"]), "listen");
});

test("recall on a first load and on Retry, with a 72px mascot beside the one status line", async () => {
  const page = await app.mount("/jobs/j_002");
  const status = () => page.doc.querySelector('[role="status"]');
  assert.equal(page.mood(), "recall");
  assert.equal(status().textContent, "Loading jobs");
  const beside = status().parentNode.querySelector("svg.axo");
  assert.equal(beside.getAttribute("width"), "72");
  assert.equal(status().querySelector("svg"), null, "the mascot is beside the status, not inside it");
  await page.answer("/api/jobs/j_002", 500);
  assert.equal(page.mood(), "idle", "a failed load is not recall");
  await page.click(page.button("Retry"));
  assert.equal(page.mood(), "recall");
  await page.unmount();
});

test("the profile's first load is recall with its own words", async () => {
  const page = await app.mount("/profile");
  assert.equal(page.mood(), "recall");
  assert.equal(page.doc.querySelector('[role="status"]').textContent, "Loading your profile");
  await page.unmount();
});

test("work while a job that is not paused is being submitted, and a background refresh changes nothing", async () => {
  const page = await app.mount("/jobs");
  await page.answer("/api/jobs", 200, boardOf({}));
  assert.equal(page.mood(), "work");
  await page.tick(30_000);
  assert.equal(page.mood(), "work");
  await page.answer("/api/jobs", 200, boardOf({ paused: true }));
  assert.equal(page.mood(), "idle");
  await page.tick(30_000);
  assert.equal(page.mood(), "idle", "the refresh itself is not recall");
  await page.unmount();
});

test("listen over an upload card that can read, work while reading and saving, then talk for 2.2 seconds", async () => {
  const page = await app.mount("/profile");
  await page.answer("/api/profile", 200, NO_PROFILE);
  assert.equal(page.mood(), "idle");
  const card = () => page.doc.querySelector('[aria-labelledby="upload-title"]');
  await page.act(() => { page.props(card()).onDragOver({ preventDefault() {}, dataTransfer: { types: ["Files"] } }); });
  assert.equal(page.mood(), "listen");
  assert.match(card().textContent, /Drop your résumé here/);
  assert.match(card().querySelector("svg.axo").getAttribute("class"), /listen/);
  await page.act(() => { page.props(card()).onDragLeave({ relatedTarget: null, currentTarget: card() }); });
  assert.equal(page.mood(), "idle");

  await page.choose(PDF);
  assert.equal(page.mood(), "work");
  await page.answer("/api/profile/resume", 200, readingSample);
  assert.equal(page.mood(), "talk");
  await page.tick(2199);
  assert.equal(page.mood(), "talk");
  await page.tick(1);
  assert.equal(page.mood(), "idle");

  await page.act(() => { page.props(page.doc.body.querySelector("form")).onSubmit({ preventDefault() {} }); });
  assert.equal(page.mood(), "work");
  await page.answer("/api/profile", 200, profileSample.profile);
  assert.equal(page.mood(), "talk");
  await page.go("Jobs");
  assert.equal(page.mood(), "recall", "leaving the page ends its talk");
  await page.unmount();
});

test("a save while the mascot still talks about the reading talks for 2.2 seconds from the save", async () => {
  const page = await app.mount("/profile");
  await page.answer("/api/profile", 200, NO_PROFILE);
  await page.choose(PDF);
  await page.answer("/api/profile/resume", 200, readingSample);
  await page.tick(2000);
  await page.act(() => { page.props(page.doc.body.querySelector("form")).onSubmit({ preventDefault() {} }); });
  await page.answer("/api/profile", 200, profileSample.profile);
  assert.equal(page.mood(), "talk");
  await page.tick(2199);
  assert.equal(page.mood(), "talk");
  await page.tick(1);
  assert.equal(page.mood(), "idle");
  await page.unmount();
});

test("a server that cannot read does not listen", async () => {
  const page = await app.mount("/profile");
  await page.answer("/api/profile", 200, { profile: null, resumeReading: "not_set_up" });
  const card = page.doc.querySelector('[aria-labelledby="upload-title"]');
  if (card !== null) await page.act(() => { page.props(card).onDragOver({ preventDefault() {}, dataTransfer: { types: ["Files"] } }); });
  assert.equal(page.mood(), "idle");
  await page.unmount();
});
