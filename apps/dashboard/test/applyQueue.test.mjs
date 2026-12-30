// The apply queue on the screens (ADR-0060): the card's Apply and Take back, a press that fails, two answers out of
// order, and what Home, the board and the job page say about a queued job. Every job here is invented.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
  lastFinished: { at: "2026-12-24T18:31:00.000Z", boardsRead: 1021, boards: 1068, newJobs: null },
  againAt: null,
  nextAt: "2026-12-25T00:00:00.000Z",
  leftOutByLocation: 0,
  leftOutByOther: 0,
  notShown: 0,
};
const SCORING = { state: "idle", sent: 0, waiting: 0, stale: 0, nextAt: null };
const WARNING = "AxoFlow can't submit applications yet, so nothing is sent.";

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

const list = (jobs) => ({ jobs, pull: PULL, scoring: SCORING, writing: { on: true } });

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
  assert.equal(link.closest("article").querySelector(".jc-co").textContent, "co1");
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
  assert.match(page.doc.body.querySelector(".jc-h").textContent, /Queued/);
  assert.match(page.doc.body.querySelector(".jc-f").textContent, /Not applied yet/);
  assert.match(content(page), new RegExp(`1 job queued\\. ${WARNING}`));
  assert.equal(said(page), "Queued. Nothing is sent.");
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

// The hidden words are positioned absolutely. Unless the scroller is their containing block, it does not clip them and
// they lengthen the whole document past the tab bar.
test("the page's scroller holds what is positioned inside it", () => {
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  assert.match(/\n#content \{([^}]*)\}/.exec(css)[1], /position: relative;/);
});

test("leaving Home during a press keeps the move", async () => {
  const page = await open([job("1")]);
  await page.click(apply(page, "1"));
  await page.go("Jobs");
  assert.equal(sent(page, "/api/jobs/1/queue")[0].init.signal.aborted, false);
  await page.answer("/api/jobs/1/queue", 200, queued("1"));
  await page.go("Home");
  assert.ok(takeBack(page, "1"));
  await page.unmount();
});

test("a press that fails while another page is open says nothing there or later", async () => {
  const page = await open([job("1")]);
  await page.click(apply(page, "1"));
  await page.go("Jobs");
  await page.answer("/api/jobs/1/queue", 500, { code: "internal", message: "no" });
  assert.equal(toast(page), null);
  await page.go("Home");
  assert.equal(toast(page), null);
  await page.unmount();
});

test("Home opened again during a press says that it failed, and reads the list again", async () => {
  const page = await open([job("1")]);
  await page.click(apply(page, "1"));
  await page.go("Jobs");
  await page.go("Home");
  assert.equal(page.button("Adding to Backend Engineer at co1").textContent, "Adding");
  // The lists asked for so far are answered, so that the one read after the failure can be told apart.
  while (page.requests.some((request) => request.url === "/api/jobs" && !request.done)) {
    await page.answer("/api/jobs", 200, list([job("1")]));
  }
  await page.answer("/api/jobs/1/queue", 500, { code: "internal", message: "no" });
  assert.match(toast(page).textContent, /Couldn't queue co1\. Try again\./);
  assert.ok(page.requests.some((request) => request.url === "/api/jobs" && !request.done));
  await page.unmount();
});

test("two presses that fail are both named until dismissed or the next press", async () => {
  const page = await open([job("1"), job("2")]);
  await page.click(apply(page, "1"));
  await page.click(apply(page, "2"));
  await page.answer("/api/jobs/1/queue", 500, { code: "internal", message: "no" });
  await page.answer("/api/jobs/2/queue", 500, { code: "internal", message: "no" });
  assert.match(toast(page).textContent, /Couldn't queue co1\..*Couldn't queue co2\./);
  await page.click(apply(page, "1"));
  assert.equal(toast(page), null);
  await page.unmount();
});

test("a second job queued before the first answered is announced too", async () => {
  const page = await open([job("1"), job("2")]);
  await page.click(apply(page, "1"));
  await page.click(apply(page, "2"));
  await page.answer("/api/jobs/1/queue", 200, queued("1"));
  const first = page.doc.body.querySelector("[data-said]").querySelector("span");
  await page.answer("/api/jobs/2/queue", 200, queued("2"));
  const second = page.doc.body.querySelector("[data-said]").querySelector("span");
  assert.equal(said(page), "Queued. Nothing is sent.");
  // A new node is what a live region announces when the words are the same.
  assert.notEqual(second, first);
  await page.unmount();
});

test("forgetting the account's pages forgets the presses, one in the air too", async () => {
  const live = await app.renderer.load("/src/components/liveResource.ts");
  const page = await open([job("1"), job("2")]);
  await page.click(apply(page, "1"));
  await page.answer("/api/jobs/1/queue", 200, queued("1"));
  await page.click(apply(page, "2"));
  await page.act(() => { live.forgetCachedPages(); });
  assert.equal(apply(page, "1").textContent, "Apply");
  assert.equal(apply(page, "2").getAttribute("aria-disabled"), "false");
  await page.answer("/api/jobs/2/queue", 200, queued("2"));
  assert.equal(apply(page, "2").textContent, "Apply");
  await page.unmount();
});

test("only a held Enter or Space is cancelled on a card's button", async () => {
  const page = await open([job("1")]);
  const cancelled = (key, repeat) => {
    let prevented = false;
    page.props(apply(page, "1")).onKeyDown({ key, repeat, preventDefault: () => { prevented = true; } });
    return prevented;
  };
  for (const key of ["Enter", " "]) assert.equal(cancelled(key, true), true);
  for (const key of ["Tab", "ArrowDown", "PageDown"]) assert.equal(cancelled(key, true), false);
  assert.equal(cancelled("Enter", false), false);
  await page.unmount();
});

test("Dismiss from the keyboard brings the job into view; a pointer does not move the page", async () => {
  for (const [detail, expected] of [[0, [undefined]], [1, [{ preventScroll: true }]]]) {
    const page = await open([job("1")]);
    await page.click(apply(page, "1"));
    await page.answer("/api/jobs/1/queue", 500, { code: "internal", message: "no" });
    const link = page.doc.body.querySelector('a[data-job="1"]');
    const focus = link.focus.bind(link);
    const asked = [];
    link.focus = (options) => { asked.push(options); focus(options); };
    const dismiss = page.button("Dismiss");
    dismiss.focus();
    await page.act(() => { page.props(dismiss).onClick({ detail }); });
    assert.equal(page.doc.activeElement, link);
    assert.deepEqual(asked, expected);
    await page.unmount();
  }
});

test("pressing Apply moves no card, under either sort", async () => {
  const jobs = [
    job("1", { foundAt: new Date(2026, 11, 22, 12).toISOString() }),
    job("2", { foundAt: new Date(2026, 11, 21, 12).toISOString() }),
    job("3"),
  ];
  for (const url of ["/", "/?sort=new"]) {
    const page = await open(jobs, url);
    const before = cards(page);
    assert.equal(before.length, 3);
    const last = before.at(-1);
    await page.click(apply(page, last));
    const moved = queued(last, { foundAt: jobs.find((item) => item.id === last).foundAt });
    await page.answer(`/api/jobs/${last}/queue`, 200, moved);
    assert.deepEqual(cards(page), before);
    await page.answer("/api/jobs", 200, list(jobs.map((item) => (item.id === last ? moved : item))));
    assert.ok(takeBack(page, last));
    assert.deepEqual(cards(page), before);
    await page.unmount();
  }
});

test("a job that is not held has its status and no button", async () => {
  const page = await open([job("1", { applyQueue: "not_offered" })]);
  assert.equal(apply(page, "1"), undefined);
  assert.match(content(page), /Found/);
  await page.unmount();
});

const UNLISTED = "Your last search didn't list it. The posting may have closed, or your answers changed.";

test("Home warns only a queued job the last search did not list", async () => {
  const others = [
    queued("1"),
    job("2", { stage: "shortlisted", applyQueue: "started" }),
    job("3", { applyQueue: "can_add" }),
    job("4", { applyQueue: "not_offered" }),
  ];
  const page = await open(others);
  assert.equal(cards(page).length, 4);
  assert.equal(content(page).split(UNLISTED).length - 1, 0);
  await page.unmount();

  const warned = await open([...others, queued("5", { applyQueue: "queued_unlisted" })]);
  assert.equal(cards(warned).length, 5);
  assert.equal(content(warned).split(UNLISTED).length - 1, 1);
  await warned.unmount();
});

test("a queued job does not count as a match of the latest search", async () => {
  const page = await open([queued("1")]);
  assert.match(content(page), /No open jobs match your answers\./);
  await page.unmount();
});

test("the list view, the board and the job page say Queued and that nothing is applied", async () => {
  const table = await open([queued("1")], "/?view=list");
  assert.match(content(table), /Queued ?Not applied yet/);
  assert.ok(takeBack(table, "1"), "list row offers Take back for a queued job");
  await table.unmount();

  const board = await open([queued("1"), job("2", { stage: "shortlisted", applyQueue: "not_offered" })], "/jobs");
  const preparing = board.doc.body.querySelector('[data-column="Preparing"]').textContent;
  assert.match(preparing, /Queued ?Not applied yet/);
  assert.match(preparing, /Shortlisted/);
  assert.equal(takeBack(board, "1"), undefined);
  await board.unmount();

  const page = await app.mount("/jobs/1");
  await page.answer("/api/jobs/1", 200, { ...applicationFound, job: queued("1") });
  assert.match(content(page), new RegExp(`Queued\\. ${WARNING} You can take it back\\.`));
  assert.match(page.doc.getElementById("toolbar").textContent, /Queued/);
  assert.doesNotMatch(page.doc.getElementById("toolbar").textContent, /Shortlisted/);
  await page.unmount();
});

test("a sample build shows the chips and words, with no button and nothing sent", async () => {
  const page = await samples.mount("/");
  assert.match(content(page), /Queued/);
  assert.match(content(page), /Not applied yet/);
  const headers = page.doc.body.querySelectorAll(".jc-h").map((header) => header.textContent);
  assert.equal(headers.some((text) => text.includes("Found")), true, "a sample found card names Found in the header");
  assert.equal(page.doc.body.querySelectorAll("button").filter((b) => /^(Apply|Take back)/.test(b.textContent)).length, 0);
  assert.equal(page.requests.length, 0);
  await page.unmount();
});
