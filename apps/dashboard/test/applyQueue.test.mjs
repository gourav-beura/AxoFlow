// The apply queue on the screens (ADR-0060): the card's Apply and Take back, a press that fails, two answers out of
// order, and what Home, the board and the job page say about a queued job. Every job here is invented.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import applicationFound from "../../../packages/api/samples/application-found.json" with { type: "json" };
import { createApp } from "./render.mjs";

let app;
let samples;

before(async () => {
  app = await createApp();
  samples = await createApp({ samples: true });
});
after(async () => {
  await samples.close();
  await app.close();
});

const PULL = {
  on: true,
  titlesSaved: true,
  searched: true,
  running: null,
  lastFinished: { at: "2026-12-24T18:31:00.000Z", boardsRead: 1021, boards: 1068 },
  nextAt: "2026-12-25T00:00:00.000Z",
  leftOutByLocation: 0,
  leftOutByOther: 0,
  notShown: 0,
};
const SCORING = { state: "idle", sent: 0, waiting: 0, stale: 0, nextAt: null };
const WARNING = "AxoFlow can't fill in or submit applications yet, so nothing is being applied.";

const job = (id, more = {}) => ({
  ...applicationFound.job,
  id,
  company: `co${id}`,
  title: "Backend Engineer",
  platform: "greenhouse",
  source: "company board",
  stage: "found",
  applyQueue: "can_add",
  location: null,
  remote: null,
  activity: null,
  foundAt: new Date(2026, 11, 20, 12).toISOString(),
  updatedAt: "2026-12-20T12:00:00.000Z",
  ...more,
});
const queued = (id, more = {}) =>
  job(id, { stage: "shortlisted", applyQueue: "queued", updatedAt: "2026-12-21T12:00:00.000Z", ...more });

const list = (jobs) => ({ jobs, pull: PULL, scoring: SCORING });

async function open(jobs, url = "/", from = app) {
  const page = await from.mount(url);
  await page.answer("/api/jobs", 200, list(jobs));
  return page;
}

const content = (page) => page.doc.getElementById("content").textContent;
const apply = (page, id) => page.button(`Apply to Backend Engineer at co${id}`);
const takeBack = (page, id) => page.button(`Take back Backend Engineer at co${id}`);
const sent = (page, suffix) => page.requests.filter((request) => request.url.endsWith(suffix));
const cards = (page) => page.doc.body.querySelectorAll("a[data-job]").map((link) => link.getAttribute("data-job"));
const toast = (page) => page.doc.body.querySelector(".toast");
const said = (page) => page.doc.body.querySelector("[data-said]").textContent;

test("a card that can be added has Apply beside a link that holds no button", async () => {
  const page = await open([job("1")]);
  const link = page.doc.body.querySelector('a[data-job="1"]');
  assert.equal(link.querySelector("button"), null);
  assert.match(link.textContent, /co1/);
  assert.equal(apply(page, "1").textContent, "Apply");
  assert.equal(takeBack(page, "1"), undefined);
  assert.doesNotMatch(content(page), /queued/);
  await page.unmount();
});

test("Apply is busy at once, then the card says Queued, keeps its place and the focus, and is announced once", async () => {
  const page = await open([job("1"), job("2")]);
  const button = apply(page, "1");
  button.focus();
  await page.click(button);
  assert.equal(button.getAttribute("aria-disabled"), "true");
  assert.equal(button.textContent, "Adding");
  await page.click(button);
  const posts = sent(page, "/api/jobs/1/queue");
  assert.equal(posts.length, 1);
  assert.equal(posts[0].init.method, "POST");
  assert.equal(posts[0].init.body, "{}");
  assert.equal(apply(page, "2").getAttribute("aria-disabled"), "false");

  await page.answer("/api/jobs/1/queue", 200, queued("1"));
  assert.equal(takeBack(page, "1"), button);
  assert.equal(button.textContent, "Take back");
  assert.equal(page.doc.activeElement, button);
  assert.match(content(page), /Queued ?Not applied yet/);
  assert.match(content(page), new RegExp(`1 job queued\\. ${WARNING}`));
  assert.equal(said(page), "Queued. Nothing is being applied yet.");
  assert.deepEqual(cards(page), ["1", "2"]);
  assert.equal(toast(page), null);
  await page.unmount();
});

test("the second click of a double click presses nothing", async () => {
  const page = await open([job("1")]);
  const button = apply(page, "1");
  await page.click(button);
  await page.answer("/api/jobs/1/queue", 200, queued("1"));
  await page.act(() => { page.props(button).onClick({ detail: 2 }); });
  assert.equal(sent(page, "/take-back").length, 0);
  await page.unmount();
});

test("Take back returns the card to Apply, and the queue line goes", async () => {
  const page = await open([queued("1")]);
  const button = takeBack(page, "1");
  await page.click(button);
  assert.equal(button.textContent, "Taking back");
  await page.answer("/api/jobs/1/take-back", 200, job("1", { updatedAt: "2026-12-22T12:00:00.000Z" }));
  assert.equal(apply(page, "1").textContent, "Apply");
  assert.doesNotMatch(content(page), /queued/);
  await page.unmount();
});

test("a list request that began before the press does not turn the card back", async () => {
  const page = await open([job("1")]);
  await page.tick(30_000);
  await page.click(apply(page, "1"));
  await page.answer("/api/jobs/1/queue", 200, queued("1"));
  // The reload sent before the press answers with what was true then.
  await page.answer("/api/jobs", 200, list([job("1")]));
  assert.ok(takeBack(page, "1"));
  await page.answer("/api/jobs", 200, list([queued("1")]));
  assert.ok(takeBack(page, "1"));
  await page.unmount();
});

test("a later list is not overruled by an older answer", async () => {
  const page = await open([job("1")]);
  await page.click(apply(page, "1"));
  await page.answer("/api/jobs/1/queue", 200, queued("1"));
  await page.answer("/api/jobs", 200, list([queued("1", { applyQueue: "queued_unlisted" })]));
  assert.match(content(page), /Your last search didn't list it\. The posting may have closed, or your answers changed\./);
  await page.unmount();
});

test("a press that fails leaves the card, names the company until dismissed, and reads the list again", async (t) => {
  // The save gives up after 30 seconds. The test ends that wait when it says so.
  let give;
  const waits = [];
  t.mock.method(AbortSignal, "timeout", (ms) => {
    waits.push(ms);
    const controller = new AbortController();
    give = () => { controller.abort(); };
    return controller.signal;
  });
  for (const status of [500, "silence"]) {
    const page = await open([job("1")]);
    const button = apply(page, "1");
    button.focus();
    await page.click(button);
    assert.equal(waits.at(-1), 30_000);
    if (status === "silence") await page.act(give);
    else await page.answer("/api/jobs/1/queue", status, { code: "internal", message: "no" });
    assert.equal(apply(page, "1").getAttribute("aria-disabled"), "false");
    assert.equal(toast(page).getAttribute("role"), "alert");
    assert.match(toast(page).textContent, /^Couldn't queue co1\. Try again\.Dismiss$/);
    await page.answer("/api/jobs", 200, list([job("1")]));
    assert.ok(toast(page));
    const dismiss = page.button("Dismiss");
    dismiss.focus();
    await page.click(dismiss);
    assert.equal(toast(page), null);
    assert.equal(page.doc.activeElement.getAttribute("data-job"), "1");
    await page.unmount();
  }
});

test("a failed take back says so, and the next press clears the message", async () => {
  const page = await open([queued("1")]);
  await page.click(takeBack(page, "1"));
  await page.answer("/api/jobs/1/take-back", 500, { code: "internal", message: "no" });
  assert.match(toast(page).textContent, /Couldn't take back co1\. Try again\./);
  await page.click(takeBack(page, "1"));
  assert.equal(toast(page), null);
  await page.unmount();
});

test("409 says the job changed and loads the list again", async () => {
  const page = await open([job("1")]);
  await page.click(apply(page, "1"));
  await page.answer("/api/jobs/1/queue", 409, { code: "wrong_stage", message: "no" });
  assert.match(toast(page).textContent, /co1's job has changed\. The list was updated\./);
  await page.answer("/api/jobs", 200, list([job("1", { stage: "skipped", applyQueue: "not_offered" })]));
  assert.equal(apply(page, "1"), undefined);
  await page.unmount();
});

test("taking back a job that is no longer listed removes it, and the focus goes to the heading", async () => {
  const page = await open([queued("1", { applyQueue: "queued_unlisted" })]);
  const button = takeBack(page, "1");
  button.focus();
  await page.click(button);
  await page.answer("/api/jobs/1/take-back", 200, job("1", { applyQueue: "not_offered", updatedAt: "2026-12-22T12:00:00.000Z" }));
  await page.answer("/api/jobs", 200, list([]));
  assert.deepEqual(cards(page), []);
  assert.equal(page.doc.activeElement, page.doc.getElementById("view-heading"));
  await page.unmount();
});

test("leaving Home during a press keeps the move, and says nothing on another page", async () => {
  const page = await open([job("1")]);
  await page.click(apply(page, "1"));
  await page.go("Jobs");
  await page.answer("/api/jobs/1/queue", 500, { code: "internal", message: "no" });
  assert.equal(toast(page), null);
  await page.unmount();
});

test("a job that is not held has its status and no button", async () => {
  const page = await open([job("1", { applyQueue: "not_offered" })]);
  assert.equal(apply(page, "1"), undefined);
  assert.match(content(page), /Found/);
  await page.unmount();
});

test("a queued job does not count as a match of the latest search", async () => {
  const page = await open([queued("1")]);
  assert.match(content(page), /No open jobs match your answers\./);
  await page.unmount();
});

test("the list view, the board and the job page say Queued and that nothing is applied", async () => {
  const table = await open([queued("1")], "/?view=list");
  assert.match(content(table), /Queued ?Not applied yet/);
  assert.equal(takeBack(table, "1"), undefined);
  await table.unmount();

  const board = await open([queued("1"), job("2", { stage: "shortlisted", applyQueue: "not_offered" })], "/jobs");
  const preparing = board.doc.body.querySelector('[data-column="Preparing"]').textContent;
  assert.match(preparing, /Queued ?Not applied yet/);
  assert.match(preparing, /Shortlisted/);
  assert.equal(takeBack(board, "1"), undefined);
  await board.unmount();

  const page = await app.mount("/jobs/1");
  await page.answer("/api/jobs/1", 200, { ...applicationFound, job: queued("1") });
  assert.match(content(page), new RegExp(`Queued\\. ${WARNING} You can take it back on Home\\.`));
  assert.match(page.doc.getElementById("toolbar").textContent, /Queued/);
  assert.doesNotMatch(page.doc.getElementById("toolbar").textContent, /Shortlisted/);
  await page.unmount();
});

test("a sample build shows the chips and words, with no button and nothing sent", async () => {
  const page = await samples.mount("/");
  assert.match(content(page), /Queued ?Not applied yet/);
  assert.match(content(page), /Found/);
  assert.equal(page.doc.body.querySelectorAll("button").filter((b) => /^(Apply|Take back)/.test(b.textContent)).length, 0);
  assert.equal(page.requests.length, 0);
  await page.unmount();
});
