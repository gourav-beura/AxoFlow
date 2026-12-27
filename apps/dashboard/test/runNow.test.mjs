// "Run now" on Home (docs/adr/0063-run-now.md): the press, the searching state, the wait, the result and the failure.
// Every job and company here is invented.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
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

const IDLE = { state: "idle", sent: 0, waiting: 0, stale: 0, nextAt: null };
const NEXT = "2026-12-26T18:00:00.000Z";
const LATER = "2026-12-26T16:30:00.000Z";

// The list's "pull" for an account with saved titles, unless a test says otherwise.
const PULL = (more = {}) => ({
  on: true,
  titlesSaved: true,
  searched: true,
  running: null,
  lastFinished: null,
  againAt: null,
  nextAt: NEXT,
  leftOutByLocation: 0,
  leftOutByOther: 0,
  notShown: 0,
  ...more,
});

async function open(pull = PULL(), url = "/") {
  const page = await app.mount(url);
  await page.answer("/api/jobs", 200, { jobs: [], pull, scoring: IDLE, writing: { on: true } });
  return page;
}

const runNow = (page) => page.doc.getElementById("content").querySelector(".run-now");
const posts = (page) => page.requests.filter((request) => request.url === "/api/pull/start");

test("Run now is shown beside the search line, sends one press with {}, and says Searching… with the button kept", async () => {
  const page = await open();
  const button = page.button("Run now");
  assert.ok(button, "the button is on Home with no job");
  assert.equal(button.getAttribute("aria-disabled"), "false");
  assert.equal(button.getAttribute("aria-describedby"), null, "nothing says why it is on");
  button.focus();

  await page.click(button);
  assert.equal(posts(page).length, 1);
  assert.equal(posts(page)[0].init.method, "POST");
  assert.equal(posts(page)[0].init.body, "{}");
  assert.equal(page.button("Searching…"), button, "the same button, so the focus stays on it");
  assert.equal(button.getAttribute("aria-disabled"), "true");
  assert.equal(page.doc.activeElement, button);
  await page.click(button);
  assert.equal(posts(page).length, 1, "a press while it is off sends nothing");

  // Accepted: the list is read again at once, and it shows the search that runs.
  await page.answer("/api/pull/start", 204);
  await page.answer("/api/jobs", 200, {
    jobs: [],
    pull: PULL({ running: { boardsRead: 0, boards: 1068 } }),
    scoring: IDLE,
    writing: { on: true },
  });
  assert.equal(page.button("Searching…"), button);
  assert.match(runNow(page).textContent, /This takes about 20 minutes\. You can leave this page\./);
  assert.match(page.doc.getElementById("content").querySelector(".pull-line").textContent, /Looking for jobs: 0 of 1,068 company boards read\./);
  assert.equal(page.doc.activeElement, button);
  assert.equal(runNow(page).querySelector('[aria-live="polite"]').textContent, "Searching for jobs.");
  await page.unmount();
});

test("a search that runs on the schedule is Searching… at once, and the button comes back when it has finished", async () => {
  const page = await open(PULL({ running: { boardsRead: 3, boards: 10 } }));
  const button = page.button("Searching…");
  assert.equal(button.getAttribute("aria-disabled"), "true");
  await page.click(button);
  assert.equal(posts(page).length, 0);
  // The search has finished, and nothing waits for 30 minutes: the button is on again, with no hint.
  await page.tick(30_000);
  await page.answer("/api/jobs", 200, {
    jobs: [],
    pull: PULL({ lastFinished: { at: LATER, boardsRead: 10, boards: 10, newJobs: null } }),
    scoring: IDLE,
    writing: { on: true },
  });
  assert.equal(page.button("Run now").getAttribute("aria-disabled"), "false");
  assert.equal(runNow(page).querySelector(".small"), null);
  await page.unmount();
});

test("the button is off for the 30 minutes after a search, and says when it can be pressed again", async () => {
  const again = "2026-12-26T17:01:00.000Z";
  const page = await open(PULL({ againAt: again, lastFinished: { at: LATER, boardsRead: 10, boards: 10, newJobs: 3 } }));
  const button = page.button("Run now");
  assert.equal(button.getAttribute("aria-disabled"), "true");
  await page.click(button);
  assert.equal(posts(page).length, 0, "a press sent anyway starts nothing");
  const hint = runNow(page).querySelector(".small").textContent;
  assert.match(hint, /^You can search again at (\w+ \d{1,2}, )?\d{1,2}:01 (AM|PM)\.$/);
  assert.equal(button.getAttribute("aria-describedby") !== null, true);
  await page.unmount();
});

test("in the 20 minutes before a scheduled search the wait ends at that search, and says so", async () => {
  const page = await open(PULL({ againAt: NEXT, nextAt: NEXT }));
  const hint = runNow(page).querySelector(".small").textContent;
  assert.match(hint, /^The next search starts at (\w+ \d{1,2}, )?\d{1,2}:00 (AM|PM)\.$/);
  assert.equal(page.button("Run now").getAttribute("aria-disabled"), "true");
  await page.unmount();
});

test("a press that fails says so, is announced, and the list is read again", async () => {
  const page = await open();
  const button = page.button("Run now");
  await page.click(button);
  await page.answer("/api/pull/start", 500, { code: "internal", message: "no" });
  assert.match(runNow(page).querySelector('[role="alert"]').textContent, /^Couldn’t start the search\. Try again\.$/);
  assert.equal(button.getAttribute("aria-disabled"), "false", "the button is on again");
  // The list is read again after the failure, and it still says the search is not running.
  await page.answer("/api/jobs", 200, { jobs: [], pull: PULL(), scoring: IDLE, writing: { on: true } });
  assert.equal(page.button("Run now"), button);
  await page.unmount();
});

test("a press answered 409 fails the same way", async () => {
  const page = await open();
  await page.click(page.button("Run now"));
  await page.answer("/api/pull/start", 409, { code: "search_not_started", message: "A search can't be started right now." });
  assert.ok(runNow(page).querySelector('[role="alert"]'));
  await page.answer("/api/jobs", 200, { jobs: [], pull: PULL(), scoring: IDLE, writing: { on: true } });
  await page.unmount();
});

test("there is no Run now without saved job titles, or on a server that does not search", async () => {
  for (const pull of [PULL({ titlesSaved: false }), PULL({ on: false })]) {
    const page = await open(pull);
    assert.equal(page.button("Run now"), undefined);
    assert.equal(runNow(page), null);
    await page.unmount();
  }
});

test("the sample site has no Run now button", async () => {
  const page = await samples.mount("/");
  assert.equal(page.button("Run now"), undefined);
  await page.unmount();
});

test("a finished search says how many new jobs matched this account, and nothing when the count is not known", async () => {
  for (const [newJobs, said] of [
    [12, "12 new jobs matched."],
    [1, "1 new job matched."],
    [0, "No new jobs matched."],
  ]) {
    const page = await open(PULL({ lastFinished: { at: LATER, boardsRead: 1068, boards: 1068, newJobs } }));
    assert.match(page.doc.getElementById("content").querySelector(".pull-line").textContent, new RegExp(said.replace(".", "\\.")));
    await page.unmount();
  }
  const unknown = await open(PULL({ lastFinished: { at: LATER, boardsRead: 1068, boards: 1068, newJobs: null } }));
  assert.doesNotMatch(unknown.doc.getElementById("content").querySelector(".pull-line").textContent, /matched\./);
  await unknown.unmount();
});
