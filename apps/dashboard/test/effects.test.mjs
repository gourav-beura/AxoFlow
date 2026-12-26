// The four React Bits effects: what they show, when they move, and that they use the app's colours and no new package.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import jobsSample from "../../../packages/api/samples/jobs.json" with { type: "json" };
import { createApp } from "./render.mjs";

const folder = new URL("../src/components/react-bits/", import.meta.url);
const read = (name) => readFileSync(new URL(name, folder), "utf8");
const NAMES = ["Counter", "StarBorder", "SpotlightCard", "ShinyText"];

let app;

before(async () => { app = await createApp(); });
after(async () => { await app.close(); });

test("LICENSE.md names each component, and the effects bring no dependency of their own", () => {
  const license = read("LICENSE.md");
  for (const name of NAMES) assert.match(license, new RegExp(name));
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.deepEqual(Object.keys(manifest.dependencies).sort(), ["pdfjs-dist", "react", "react-dom", "react-router"]);
});

test("their styles use colour tokens only, and nothing draws on a canvas", () => {
  for (const name of readdirSync(folder).filter((file) => file.endsWith(".css"))) {
    assert.doesNotMatch(read(name), /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/, name);
  }
  for (const name of readdirSync(folder).filter((file) => file.endsWith(".tsx"))) {
    assert.doesNotMatch(read(name), /<canvas|getContext|webgl/i, name);
  }
});

test("the live border's light is off under reduced motion and more contrast", () => {
  const css = read("StarBorder.css");
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\)\s*\{\s*\.star-border__light::before\s*\{\s*animation:/);
  assert.match(css, /prefers-reduced-motion: reduce\), \(prefers-contrast: more\)[^{]*\{\s*\.star-border__light\s*\{\s*display: none/);
  assert.match(css, /\[data-reduced-motion="reduce"\] \.star-border__light\s*\{\s*display: none/);
});

test("the counter rolls only when asked by reduced motion's absence, within 400ms and without overshoot", () => {
  const css = read("Counter.css");
  const [, duration, curve] = /animation: counter-up (\d+)ms cubic-bezier\(([^)]*)\)/.exec(css);
  assert.ok(Number(duration) <= 400);
  const [, y1, , y2] = curve.split(",").map(Number);
  assert.ok(y1 <= 1 && y2 <= 1);
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\)\s*\{\s*\.counter__strip--roll/);
});

test("a count is plain text at rest, rolls only when it changes after the first load, and reads as one number", async () => {
  const one = jobsSample.jobs[0];
  const board = (size) => ({ ...jobsSample, jobs: Array.from({ length: size }, (_, i) => ({ ...one, id: `j${String(i)}` })) });
  const page = await app.mount("/jobs");
  const total = () => page.doc.querySelector("div.strip").querySelector("b");
  await page.answer("/api/jobs", 200, board(2));
  assert.equal(total().textContent, "2");
  assert.equal(total().querySelector("span"), null);
  await page.tick(30_000);
  await page.answer("/api/jobs", 200, board(3));
  assert.equal(total().querySelector("span.counter__sr").textContent, "3");
  assert.equal(total().querySelector("span.counter__row").getAttribute("aria-hidden"), "true");
  await page.tick(400);
  assert.equal(total().textContent, "3");
  assert.equal(total().querySelector("span"), null);
  await page.unmount();
});
