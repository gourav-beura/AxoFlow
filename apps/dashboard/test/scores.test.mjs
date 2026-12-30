// Match scores on Home and the job page (ADR-0058). Every job here is invented.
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
  lastFinished: { at: "2026-12-24T18:31:00.000Z", boardsRead: 1021, boards: 1068, newJobs: null },
  againAt: null,
  nextAt: "2026-12-25T00:00:00.000Z",
  leftOutByLocation: 0,
  leftOutByOther: 0,
  notShown: 0,
};
const IDLE = { state: "idle", sent: 0, waiting: 0, stale: 0, nextAt: null };
const NEXT = new Date(2026, 11, 26, 15, 10).toISOString();

const match = (more = {}) => ({ fits: ["Rust", "Postgres"], gaps: ["Kafka"], concern: "none", stale: false, at: "2026-12-24T12:00:00Z", ...more });
const job = (id, score, more = {}) => ({
  ...applicationFound.job,
  id,
  company: `co${id}`,
  title: "Backend Engineer",
  platform: "greenhouse",
  source: "company board",
  stage: "found",
  location: null,
  remote: null,
  activity: null,
  foundAt: new Date(2026, 11, 20, 12).toISOString(),
  score,
  scoreState: score === null ? "waiting" : "scored",
  match: score === null ? null : match(),
  ...more,
});

// In the API's order: the newest posting first.
const JOBS = [job("a", 3.1), job("b", 4.6), job("c", 4.6), job("d", null), job("e", 4)];

async function open(jobs = JOBS, url = "/", scoring = {}) {
  const page = await app.mount(url);
  await page.answer("/api/jobs", 200, { jobs, pull: PULL, scoring: { ...IDLE, ...scoring }, writing: { on: true } });
  return page;
}

const ids = (page) => page.doc.body.querySelectorAll("a[data-job]").map((link) => link.getAttribute("data-job"));
const text = (page) => page.doc.getElementById("content").textContent;
const spoken = (page) => page.doc.body.querySelector('[aria-live="polite"]').textContent;
const sortField = (page) => page.doc.body.querySelector('[aria-label="Sort"]');
const sortBy = (page, value) => page.act(() => { page.props(sortField(page)).onChange({ target: { value } }); });
const line = (page) => page.doc.body.querySelector(".score-line");

test("the best matches come first, and Newest gives the order of the list, kept in the address", async () => {
  const page = await open();
  assert.deepEqual(ids(page), ["b", "c", "e", "a", "d"]);
  assert.equal(spoken(page), "5 jobs, best match first");
  await sortBy(page, "new");
  assert.deepEqual(ids(page), ["a", "b", "c", "d", "e"]);
  assert.equal(spoken(page), "5 jobs, newest first");
  assert.equal(page.address(), "/?sort=new");
  await page.unmount();

  const again = await open(JOBS, "/?sort=new");
  assert.deepEqual(ids(again), ["a", "b", "c", "d", "e"]);
  const href = again.doc.body.querySelector('a[data-job="a"]').getAttribute("href");
  assert.equal(href, "/jobs/a?from=home&sort=new");
  await again.unmount();
});

test("changing the sort keeps the number of jobs shown", async () => {
  const many = Array.from({ length: 30 }, (_, index) => job(`j${String(index)}`, 3));
  const page = await open(many, "/?n=24");
  await sortBy(page, "new");
  assert.equal(ids(page).length, 24);
  await page.unmount();
});

test("a card shows the ring and the reason, or says it is not scored", async () => {
  const page = await open([
    job("a", 4.6, { match: match({ concern: "location", stale: true }) }),
    job("b", null),
  ]);
  const [first, second] = page.doc.body.querySelectorAll("a[data-job]");
  const ring = first.querySelector(".ring");
  assert.equal(ring.getAttribute("aria-label"), "Match 92 percent");
  assert.equal(ring.textContent, "92%match");
  assert.equal(
    first.querySelector(".jc-why").textContent,
    "Older score. Fits: Rust, Postgres. Not in your profile: Kafka. Check the location.",
  );
  assert.equal(second.querySelector(".ring"), null);
  assert.equal(second.querySelector(".jc-why"), null);
  assert.match(second.textContent, /Not scored/);
  await page.unmount();
});

test("the list has a Match column", async () => {
  const page = await open([job("a", 4), job("b", null)], "/?view=list");
  const headings = page.doc.body.querySelectorAll("th").map((th) => th.textContent);
  assert.deepEqual(headings, ["Select", "Position", "Source", "Match", "Location", "Status", "Found", "Actions"]);
  assert.equal(page.doc.body.querySelector(".ring").textContent, "80%");
  assert.match(text(page), /Not scored/);
  await page.unmount();
});

const time = (value) => new Date(value).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

test("the scoring line says why there are no scores", async () => {
  const cases = [
    [{ state: "off", stale: 2 }, "Match scores are off on this server."],
    [{ state: "working", sent: 25, waiting: 60 }, "Scoring 25 jobs, 60 waiting. This can take a few hours."],
    [{ state: "working", sent: 1, waiting: 0 }, "Scoring 1 job, 0 waiting. This can take a few hours."],
    [{ state: "working", sent: 0, waiting: 3 }, "3 jobs wait to be scored. This can take a few hours."],
    [{ state: "limit_reached", waiting: 14, nextAt: NEXT }, `Today’s $1 limit for match scores is reached. 14 jobs wait until ${time(NEXT)}.`],
    [{ state: "unavailable", nextAt: NEXT }, `Match scores are paused because Claude didn’t answer or refused the request. Next try: ${time(NEXT)}.`],
  ];
  for (const [scoring, said] of cases) {
    const page = await open(JOBS, "/", scoring);
    assert.equal(line(page).textContent, said);
    assert.equal(line(page).querySelector("[aria-live]"), null);
    await page.unmount();
  }
  const none = await open();
  assert.equal(line(none), null);
  await none.unmount();

  const profile = await open(JOBS, "/", { state: "needs_profile", stale: 3 });
  assert.match(line(profile).textContent, /^Save your profile to get match scores\./);
  assert.equal(line(profile).querySelector("a").getAttribute("href"), "/profile");
  assert.equal(profile.button("Update 3 scores"), undefined);
  await profile.unmount();
});

test("Update queues the older scores, says when it failed, and keeps the focus on the line", async () => {
  const page = await open(JOBS, "/", { stale: 18 });
  assert.match(line(page).textContent, /18 scores are from before your profile, answers or the posting changed\./);
  const button = page.button("Update 18 scores");
  button.focus();
  await page.click(button);
  assert.equal(button.getAttribute("aria-disabled"), "true");
  await page.click(button);
  const posts = () => page.requests.filter((request) => request.url === "/api/scores/refresh");
  assert.equal(posts().length, 1);
  assert.equal(posts()[0].init.method, "POST");
  assert.equal(posts()[0].init.body, "{}");

  await page.answer("/api/scores/refresh", 500, { code: "internal", message: "no" });
  // Announced, since the focus stays on the button.
  assert.match(line(page).querySelector('[role="alert"]').textContent, /^Couldn’t update\. Try again\.$/);
  assert.equal(button.getAttribute("aria-disabled"), "false");

  await page.click(button);
  await page.answer("/api/scores/refresh", 204);
  // The list is asked again at once.
  await page.answer("/api/jobs", 200, { jobs: JOBS, pull: PULL, scoring: IDLE, writing: { on: true } });
  assert.equal(page.button("Update 18 scores"), undefined);
  assert.equal(page.doc.activeElement, line(page));
  await page.unmount();
});

test("Update reads the list again when a timed reload was already running", async () => {
  const page = await open(JOBS, "/", { stale: 18 });
  await page.tick(30_000);
  await page.click(page.button("Update 18 scores"));
  await page.answer("/api/scores/refresh", 204);
  // The reload that was sent before the press answers with what was true then, and is not the last word.
  await page.answer("/api/jobs", 200, { jobs: JOBS, pull: PULL, scoring: { ...IDLE, stale: 18 }, writing: { on: true } });
  await page.answer("/api/jobs", 200, { jobs: JOBS, pull: PULL, scoring: IDLE, writing: { on: true } });
  assert.equal(page.button("Update 18 scores"), undefined);
  await page.unmount();
});

test("the line does not call a job that couldn't be scored an older score", async () => {
  const failed = job("f", null, { scoreState: "failed" });
  for (const [stale, said] of [[1, "1 job has"], [3, "3 jobs have"]]) {
    const page = await open([...JOBS, failed], "/", { stale });
    assert.equal(line(page).querySelector(".score-older").querySelector("span").textContent, `${said} an older score or couldn’t be scored.`);
    assert.doesNotMatch(line(page).textContent, /from before your profile/);
    await page.unmount();
  }
});

const APPLICATION = (more, description = "Build services.") => ({
  ...applicationFound,
  job: { ...applicationFound.job, ...more },
  posting: { ...applicationFound.posting, description },
});

async function openJob(application) {
  const page = await app.mount(`/jobs/${application.job.id}`);
  await page.answer(`/api/jobs/${application.job.id}`, 200, application);
  return page;
}

test("the job page says why it matches, above the description", async () => {
  const page = await openJob(APPLICATION({ score: 4.6, scoreState: "scored", match: match({ concern: "pay", stale: true }) }));
  const said = page.doc.body.querySelector(".why").textContent;
  assert.equal(
    said,
    "Why this matchScored 92%.Fits: Rust, Postgres.Not in your profile: Kafka.Check the pay." +
      "This score is older: your profile, answers or the posting changed since.",
  );
  assert.ok(text(page).indexOf("Why this match") < text(page).indexOf("Build services."));
  await page.unmount();
});

test("the job page says why a job has no score", async () => {
  const cases = [
    [APPLICATION({ score: null, scoreState: "waiting", match: null }), "Waiting to be scored."],
    [APPLICATION({ score: null, scoreState: "failed", match: null }), "This job couldn't be scored."],
    [APPLICATION({ score: null, scoreState: "none", match: null }, null), "There is no description to score."],
  ];
  for (const [application, said] of cases) {
    const page = await openJob(application);
    assert.equal(page.doc.body.querySelector(".why").textContent, `Why this match${said}`);
    await page.unmount();
  }
  const other = await openJob(APPLICATION({ score: null, scoreState: "none", match: null }));
  assert.equal(other.doc.body.querySelector(".why"), null);
  await other.unmount();
});

test("the sample site shows sample scores, has no scoring line and sends nothing", async () => {
  const page = await samples.mount("/");
  assert.ok(page.doc.body.querySelector(".ring"));
  assert.equal(line(page), null);
  assert.equal(page.requests.length, 0);
  await page.unmount();
});
