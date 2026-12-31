// Home's "Filling now" (ADR-0062): the order of the rows, their words, Stop, and Show all.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createRenderer, visibleText } from "./render.mjs";

let renderer;
before(async () => { renderer = await createRenderer(); });
after(async () => { await renderer.close(); });

const row = (jobId, state, more = {}) => ({
  jobId, company: `co${jobId}`, title: "Engineer", state, reason: null, position: null, filled: 3, total: 5,
  startedAt: "2026-12-26T12:00:00.000Z",
  step: null, round: 1, verdict: null, problem: null, failed: [], question: false, connected: false, ...more,
});
const list = (rows, choice = "off") => renderer.component(
  "/src/features/home/FillingNow.tsx",
  "FillingList",
  { rows, choice, search: "", stopping: new Set(), onChoose: () => {}, onStop: () => {} },
);

test("rows that need you come first, each with its state, a link to its Live tab, and Stop while open", async () => {
  const html = await list([
    row("1", "waiting", { position: 2 }),
    row("2", "filling"),
    row("3", "done"),
    row("4", "needs_you"),
  ]);
  const text = visibleText(html);
  assert.ok(text.indexOf("co4") < text.indexOf("co1"));
  assert.match(text, /Waiting, 2nd in line/);
  assert.match(text, /Filling 3 of 5/);
  assert.match(text, /Needs you/);
  assert.match(text, /Filled/);
  assert.match(html, /href="\/jobs\/2\?from=home&amp;tab=live"/);
  assert.equal([...html.matchAll(/aria-label="Stop filling /g)].length, 3);
  assert.doesNotMatch(text, /Show all/);
});

test("more than 6 rows show 6 and Show all, and a refused notification is said", async () => {
  const rows = Array.from({ length: 7 }, (_, index) => row(String(index + 1), "filling"));
  const html = await list(rows, "refused");
  assert.equal([...html.matchAll(/<li /g)].length, 6);
  assert.match(visibleText(html), /Show all 7/);
  assert.match(visibleText(html), /refuses notifications/);
  assert.equal(await list([]), "");
});

test("a form that did not pass names each failed field and why, and comes first", async () => {
  const html = await list([
    row("1", "done", { verdict: "approved" }),
    row("2", "done", { verdict: "needs_you", failed: [{ label: "Why us?*", reason: "Too vague." }] }),
    row("3", "filling", { step: "checking" }),
  ]);
  const text = visibleText(html);
  assert.ok(text.indexOf("co2") < text.indexOf("co1"));
  assert.match(text, /Filled and approved/);
  assert.match(text, /Why us\?\* ?Too vague\./);
  assert.match(text, /Checking the answers/);
});
