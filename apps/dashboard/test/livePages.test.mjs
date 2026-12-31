// AC1 to AC9, AC11 and the edge cases, run on the real app routes: React's client renders the app into a fake DOM
// (fakeDom.mjs), with a controlled clock for the timers and visibility, and a controlled fetch for every request.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import jobsSample from "../../../packages/api/samples/jobs.json" with { type: "json" };
import applicationFound from "../../../packages/api/samples/application-found.json" with { type: "json" };
import { createRenderer } from "./render.mjs";
import { blurWindow, createFakeWindow, installGlobals, setVisibility } from "./fakeDom.mjs";
import { fakeClock } from "./fakes.mjs";

const HEADING = `${applicationFound.job.company} · ${applicationFound.job.title}`;

let renderer;
let React;
let createRoot;
let app;
let router;
let live;
let originalFetch;
let restoreGlobals;

before(async () => {
  originalFetch = globalThis.fetch;
  renderer = await createRenderer({ samples: false });
  app = await renderer.load("/src/app/App.tsx");
  router = await renderer.load("react-router");
  live = await renderer.load("/src/components/liveResource.ts");
  React = await import("react");
  // react-dom reads the window when it loads, so a window is installed before it is imported.
  restoreGlobals = installGlobals(createFakeWindow(fakeClock()));
  ({ createRoot } = await import("react-dom/client"));
});

after(async () => {
  restoreGlobals();
  globalThis.fetch = originalFetch;
  await renderer.close();
});

// Renders the app at a route. Every request is held until the test answers it, and every timer runs on the clock.
async function mount(url, { strict = false } = {}) {
  live.forgetCachedPages();
  const clock = fakeClock();
  const window = createFakeWindow(clock);
  installGlobals(window);
  const requests = [];
  // At "/" the app also asks for the profile, to open on the upload step when there is none (FirstOpen). These tests are
  // about the job requests, so that one is kept apart and left unanswered. profilePage.test.mjs tests it.
  const profileRequests = [];
  globalThis.fetch = (path, init) =>
    new Promise((resolve, reject) => {
      (path === "/api/profile" ? profileRequests : requests).push({ url: path, init, resolve, reject });
    });
  const doc = window.document;
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container);
  const tree = React.createElement(router.MemoryRouter, { initialEntries: [url] }, React.createElement(app.AppRoutes));
  React.act(() => {
    root.render(strict ? React.createElement(React.StrictMode, null, tree) : tree);
  });
  return {
    clock,
    doc,
    requests,
    async answer(index, status, body) {
      const text = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
      await React.act(async () => {
        requests[index].resolve(new Response(text, { status, headers: { "Content-Type": "application/json" } }));
      });
    },
    async tick(ms) {
      await React.act(async () => { clock.advance(ms); });
    },
    async visibility(state) {
      await React.act(async () => { setVisibility(doc, state); });
    },
    async click(element) {
      await React.act(async () => { element.click(); });
    },
    async unmount() {
      React.act(() => { root.unmount(); });
    },
  };
}

const statusRegion = (doc) => doc.querySelectorAll('[role="status"]')[0];
const statusText = (doc) => statusRegion(doc)?.textContent ?? "";
const heading = (doc) => doc.getElementById("view-heading");
const cards = (doc) => doc.querySelectorAll("a.kc");
const buttonNamed = (doc, name) => doc.querySelectorAll("button").find((button) => button.textContent === name);
const linkNamed = (scope, name) => scope.querySelectorAll("a").find((link) => link.textContent === name);
// The job page's Jobs link is in the toolbar, and only there.
const jobsBack = (doc) => {
  assert.equal(linkNamed(doc.getElementById("content"), "Jobs"), undefined, "no Jobs link in the page content");
  return linkNamed(doc.getElementById("toolbar"), "Jobs");
};
const bodyText = (doc) => doc.body.textContent;

test("the board asks GET /api/jobs from the origin root, with no login added, and shows the jobs it returns", async () => {
  const page = await mount("/jobs");
  assert.equal(page.requests.length, 1);
  assert.equal(page.requests[0].url, "/api/jobs");
  assert.equal(page.requests[0].init.method, "GET");
  const headers = Object.keys(page.requests[0].init.headers ?? {}).map((name) => name.toLowerCase());
  assert.deepEqual(headers, ["accept"]);
  await page.answer(0, 200, jobsSample);
  assert.ok(cards(page.doc).some((card) => card.textContent.includes("Brightline Health")));
  assert.equal(statusText(page.doc), "");
  assert.doesNotMatch(bodyText(page.doc), /Sample data/);
  await page.unmount();
});

test("the first load shows Loading jobs in the status line, with no count, columns or sample job", async () => {
  const page = await mount("/jobs");
  assert.equal(statusText(page.doc), "Loading jobs");
  assert.equal(page.doc.querySelectorAll("section[data-column]").length, 0);
  assert.doesNotMatch(bodyText(page.doc), /\b0 jobs?\b/);
  assert.doesNotMatch(bodyText(page.doc), /Northwind/);
  await page.unmount();
});

test("the status line is one region from the first page, and keeps its node when its text changes", async () => {
  const page = await mount("/controls");
  const region = statusRegion(page.doc);
  assert.ok(region, "the stub preview page already has the status region");
  assert.equal(region.textContent, "");
  await page.click(linkNamed(page.doc.getElementById("tabbar"), "Jobs"));
  assert.equal(statusRegion(page.doc), region, "the same node carries the loading text");
  assert.equal(statusText(page.doc), "Loading jobs");
  await page.unmount();
});

test("the job page asks for GET /api/jobs/{id} with the id as one encoded segment, and names the job", async () => {
  const page = await mount("/jobs/a%20b");
  assert.equal(page.requests[0].url, "/api/jobs/a%20b");
  assert.equal(statusText(page.doc), "Loading jobs");
  assert.ok(jobsBack(page.doc), "the job page keeps its Jobs link while loading");

  const loaded = await mount(`/jobs/${applicationFound.job.id}`);
  await loaded.answer(0, 200, applicationFound);
  assert.equal(heading(loaded.doc).textContent, HEADING);
  assert.equal(loaded.doc.title, `${HEADING} · AxoFlow`);
  assert.equal(statusText(loaded.doc), "");
  await page.unmount();
  await loaded.unmount();
});

test("an answer that does not match the contract is a failed first load, and nothing from it is shown", async () => {
  const page = await mount("/jobs");
  await page.answer(0, 200, { not: "the jobs" });
  assert.ok(bodyText(page.doc).includes("Couldn't load jobs."));
  assert.equal(cards(page.doc).length, 0);
  await page.unmount();
});

test("a 403 on the board and a 404 on the job page each show their message, with Retry", async () => {
  const board = await mount("/jobs");
  await board.answer(0, 403);
  assert.ok(bodyText(board.doc).includes("This login or address is not allowed to use the dashboard."));
  assert.ok(buttonNamed(board.doc, "Retry"));

  const job = await mount("/jobs/j_002");
  await job.answer(0, 404);
  assert.ok(bodyText(job.doc).includes("No job has this id."));
  assert.ok(buttonNamed(job.doc, "Retry"));
  assert.ok(jobsBack(job.doc));
  await board.unmount();
  await job.unmount();
});

test("a failed first load shows Retry; Retry shows Loading jobs at once, asks again, and a success replaces the error", async () => {
  const page = await mount("/jobs");
  await page.answer(0, 500);
  assert.ok(bodyText(page.doc).includes("Couldn't load jobs."));
  // The focus starts on Retry, as it does for a keyboard user, so the test shows where it goes when Retry is pressed.
  buttonNamed(page.doc, "Retry").focus();
  assert.notEqual(page.doc.activeElement, heading(page.doc));
  await page.click(buttonNamed(page.doc, "Retry"));
  assert.equal(page.requests.length, 2, "Retry sends the request again");
  assert.equal(statusText(page.doc), "Loading jobs");
  assert.equal(page.doc.activeElement, heading(page.doc), "the focus goes to the toolbar heading when Retry is pressed");
  await page.answer(1, 200, jobsSample);
  assert.ok(cards(page.doc).length > 0);
  assert.ok(!bodyText(page.doc).includes("Couldn't load jobs."));
  await page.unmount();
});

test("the reload asks every 30 seconds while the tab is visible, asks at once on return, and sends nothing while hidden", async () => {
  const page = await mount("/jobs");
  await page.answer(0, 200, jobsSample);
  await page.tick(29_999);
  assert.equal(page.requests.length, 1);
  await page.tick(1);
  assert.equal(page.requests.length, 2);
  assert.equal(page.requests[1].url, "/api/jobs");
  await page.answer(1, 200, jobsSample);
  await page.visibility("hidden");
  await page.tick(5 * 30_000);
  assert.equal(page.requests.length, 2, "a hidden tab sends no timed request");
  await page.visibility("visible");
  assert.equal(page.requests.length, 3, "the tab asks at once when it is visible again");
  await page.unmount();
});

test("Review reads GET /api/jobs and sends no write", async () => {
  const page = await mount("/review");
  assert.equal(page.requests.length, 1);
  assert.equal(page.requests[0].url, "/api/jobs");
  assert.equal(page.requests[0].init.method, "GET");
  assert.doesNotMatch(bodyText(page.doc), /Cedar Analytics/);
  await page.answer(0, 200, jobsSample);
  const waiting = jobsSample.jobs.filter((job) =>
    job.stage === "awaiting_approval" || job.stage === "needs_you" || job.stage === "with_you").length;
  assert.match(bodyText(page.doc), /Preview, sample data/);
  assert.match(bodyText(page.doc), new RegExp(`${String(waiting)} of your jobs are waiting`));
  assert.match(bodyText(page.doc), /Cedar Analytics/);
  assert.doesNotMatch(bodyText(page.doc), /Northwind Analytics/);
  const before = page.requests.length;
  const tick = page.doc.querySelectorAll("input").find((input) => input.getAttribute("aria-label") === "Include Cedar Analytics");
  await page.click(tick);
  await page.click(page.doc.querySelectorAll("button").find((button) => button.textContent === "10"));
  await page.click(page.doc.querySelectorAll("button").find((button) => button.textContent === "View brief"));
  assert.match(bodyText(page.doc), /Preview brief/);
  await page.click(page.doc.querySelectorAll("button").find((button) => /^Approve /.test(button.textContent)));
  assert.match(bodyText(page.doc), /Preview only/);
  assert.equal(page.requests.length, before, "Review presses send no request");
  assert.equal(page.requests.every((request) => request.init.method === "GET"), true);
  await page.click(linkNamed(page.doc.getElementById("tabbar"), "Jobs"));
  await page.answer(page.requests.length - 1, 200, jobsSample);
  await page.click(linkNamed(page.doc.getElementById("tabbar"), "Review"));
  await page.answer(page.requests.length - 1, 200, jobsSample);
  const again = page.doc.querySelectorAll("input").find((input) => input.getAttribute("aria-label") === "Include Cedar Analytics");
  assert.equal(again?.checked, true, "leaving Review drops the tick");
  assert.doesNotMatch(bodyText(page.doc), /Preview only/);
  await page.unmount();
});

test("Today reads GET /api/jobs and GET /api/fills and sends no write", async () => {
  const page = await mount("/today");
  const urls = page.requests.map((request) => request.url).sort();
  assert.deepEqual(urls, ["/api/fills", "/api/jobs"]);
  assert.equal(page.requests.every((request) => request.init.method === "GET"), true);
  assert.doesNotMatch(bodyText(page.doc), /Pipeline right now/);
  await page.answer(page.requests.findIndex((request) => request.url === "/api/jobs"), 200, jobsSample);
  await page.answer(page.requests.findIndex((request) => request.url === "/api/fills"), 200, { fills: [] });
  assert.match(bodyText(page.doc), /Preview, sample data/);
  assert.match(bodyText(page.doc), /Pipeline right now/);
  const before = page.requests.length;
  await page.click(page.doc.querySelectorAll("button").find((button) => button.textContent.includes("Harbor Notes")));
  assert.match(bodyText(page.doc), /Could you share two times/);
  assert.equal(page.requests.length, before, "choosing a preview reply sends no request");
  await page.click(linkNamed(page.doc.getElementById("tabbar"), "Jobs"));
  await page.answer(page.requests.length - 1, 200, jobsSample);
  await page.click(linkNamed(page.doc.getElementById("tabbar"), "Today"));
  const todayJobs = page.requests.findIndex((request, index) => index >= before && request.url === "/api/jobs");
  const todayFills = page.requests.findIndex((request, index) => index >= before && request.url === "/api/fills");
  await page.answer(todayJobs, 200, jobsSample);
  await page.answer(todayFills, 200, { fills: [] });
  assert.match(bodyText(page.doc), /We have your application/);
  await page.unmount();
});

test("Today shows Retry when fills fail, and does not invent fills", async () => {
  const page = await mount("/today");
  await page.answer(page.requests.findIndex((request) => request.url === "/api/jobs"), 200, jobsSample);
  await page.answer(page.requests.findIndex((request) => request.url === "/api/fills"), 500);
  assert.match(bodyText(page.doc), /Couldn't load this page/);
  assert.ok(buttonNamed(page.doc, "Retry"));
  assert.doesNotMatch(bodyText(page.doc), /Filling now/);
  await page.unmount();
});

test("leaving the page stops its timer and visibility listener, and a stub preview page sends nothing", async () => {
  const page = await mount("/jobs");
  await page.answer(0, 200, jobsSample);
  assert.equal(page.clock.timerCount(), 1, "the interval is the only timer");
  await page.unmount();
  assert.equal(page.clock.timerCount(), 0, "leaving the page clears the timer");
  assert.equal(page.doc.listeners.filter((entry) => entry.type === "visibilitychange").length, 0);
  await page.tick(5 * 30_000);
  assert.equal(page.requests.length, 1, "nothing is requested after the page is left");

  for (const path of ["/sources", "/activity", "/outreach", "/controls"]) {
    const stub = await mount(path);
    await stub.tick(5 * 30_000);
    if (path === "/sources") {
      assert.ok(stub.requests.length > 0, "/sources reads GET /api/jobs");
      assert.equal(stub.requests.every((request) => request.url === "/api/jobs" && request.init.method === "GET"), true, "/sources reads GET /api/jobs and nothing else");
    } else {
      assert.equal(stub.requests.length, 0, `${path} requests nothing`);
      assert.equal(stub.clock.timerCount(), 0, `${path} starts no timer`);
    }
    await stub.unmount();
  }
});

test("StrictMode mounting the page twice leaves one timer and one visibility listener", async () => {
  const page = await mount("/jobs", { strict: true });
  for (let index = 0; index < page.requests.length; index += 1) {
    await page.answer(index, 200, jobsSample);
  }
  assert.equal(page.clock.timerCount(), 1);
  assert.equal(page.doc.listeners.filter((entry) => entry.type === "visibilitychange").length, 1);
  const before = page.requests.length;
  await page.tick(30_000);
  assert.equal(page.requests.length, before + 1, "one timed request per 30 seconds");
  await page.unmount();
});

test("a refresh that fails keeps the data and shows the refresh line, and the next success removes it", async () => {
  const page = await mount("/jobs");
  await page.answer(0, 200, jobsSample);
  await page.tick(30_000);
  await page.answer(1, 500);
  assert.ok(cards(page.doc).length > 0, "the loaded data stays on screen");
  assert.match(statusText(page.doc), /^Couldn't refresh, last updated at /);
  await page.tick(30_000);
  await page.answer(2, 200, jobsSample);
  assert.equal(statusText(page.doc), "");
  await page.unmount();
});

test("a successful refresh shows no Loading line, and the focused card keeps the focus when its column changes", async () => {
  const page = await mount("/jobs");
  await page.answer(0, 200, jobsSample);
  const before = cards(page.doc).find((card) => card.getAttribute("href") === "/jobs/j_003");
  assert.ok(before, "the card for j_003 is on the board");
  const columnBefore = before.closest("section").getAttribute("data-column");
  before.focus();
  await page.tick(30_000);
  assert.equal(statusText(page.doc), "", "no Loading line during a refresh");
  const moved = jobsSample.jobs.map((job) => (job.id === "j_003" ? { ...job, stage: "found" } : job));
  await page.answer(1, 200, { ...jobsSample, jobs: moved });
  const focused = page.doc.activeElement;
  assert.equal(focused.getAttribute("href"), "/jobs/j_003", "the focus is on the card for the same job");
  assert.notEqual(focused.closest("section").getAttribute("data-column"), columnBefore, "the card moved column");
  await page.unmount();
});

test("when the data arrives after Retry had the focus, the focus goes to the heading, not the page body", async () => {
  const page = await mount("/jobs");
  await page.answer(0, 500);
  buttonNamed(page.doc, "Retry").focus();
  await page.tick(30_000);
  await page.answer(1, 200, jobsSample);
  assert.equal(page.doc.activeElement, heading(page.doc));
  await page.unmount();
});

test("when the job arrives after the Jobs link had the focus, the link keeps it", async () => {
  const page = await mount(`/jobs/${applicationFound.job.id}`);
  await page.answer(0, 500);
  const link = jobsBack(page.doc);
  link.focus();
  await page.tick(30_000);
  await page.answer(1, 200, applicationFound);
  // The toolbar keeps the link through the load, so it keeps the focus.
  assert.equal(page.doc.activeElement, link);
  assert.equal(jobsBack(page.doc), link, "the same link is still there");
  await page.unmount();
});

test("the toolbar heading takes the focus when the route changes, not when data arrives", async () => {
  const page = await mount(`/jobs/${applicationFound.job.id}`);
  assert.equal(heading(page.doc).focusCalls, 1, "the route takes the focus once");
  await page.answer(0, 200, applicationFound);
  assert.equal(heading(page.doc).textContent, HEADING);
  assert.equal(heading(page.doc).focusCalls, 1, "a job's name and the data do not move the focus");
  await page.click(linkNamed(page.doc.getElementById("tabbar"), "Home"));
  assert.equal(heading(page.doc).focusCalls, 2, "a route change moves the focus");
  await page.unmount();
});

test("a refresh that fails on the job page keeps the job and shows the refresh line, and the next success removes it", async () => {
  const page = await mount(`/jobs/${applicationFound.job.id}`);
  await page.answer(0, 200, applicationFound);
  await page.tick(30_000);
  await page.answer(1, 500);
  assert.equal(heading(page.doc).textContent, HEADING, "the loaded job stays on screen");
  assert.match(statusText(page.doc), /^Couldn't refresh, last updated at /);
  await page.tick(30_000);
  await page.answer(2, 200, applicationFound);
  assert.equal(statusText(page.doc), "");
  await page.unmount();
});

const card = (doc, id) => cards(doc).find((element) => element.getAttribute("href") === `/jobs/${id}`);
const movedToFound = { ...jobsSample, jobs: jobsSample.jobs.map((job) => (job.id === "j_003" ? { ...job, stage: "found" } : job)) };
const withoutCard = { ...jobsSample, jobs: jobsSample.jobs.filter((job) => job.id !== "j_003") };

// The board, loaded, with the focus on the card for j_003.
async function boardWithFocusedCard() {
  const page = await mount("/jobs");
  await page.answer(0, 200, jobsSample);
  card(page.doc, "j_003").focus();
  return page;
}

async function refresh(page, body) {
  await page.tick(30_000);
  await page.answer(page.requests.length - 1, 200, body);
}

test("a window that loses focus keeps the card's focus through a refresh that moves the card", async () => {
  const page = await boardWithFocusedCard();
  blurWindow(page.doc);
  await refresh(page, movedToFound);
  assert.equal(page.doc.activeElement.getAttribute("href"), "/jobs/j_003");
  await page.unmount();
});

test("a focus the user took off a card is not pulled back by a refresh", async () => {
  const page = await boardWithFocusedCard();
  card(page.doc, "j_003").blur();
  await refresh(page, movedToFound);
  assert.ok(page.doc.activeElement === page.doc.body);
  await page.unmount();
});

test("when a refresh removes the focused card the heading takes the focus, and the card does not pull it back", async () => {
  const page = await boardWithFocusedCard();
  await refresh(page, withoutCard);
  assert.ok(page.doc.activeElement === heading(page.doc));
  heading(page.doc).blur();
  await refresh(page, jobsSample);
  assert.ok(page.doc.activeElement === page.doc.body);
  await page.unmount();
});

test("data that arrives while the window is unfocused moves the focus from Retry to the heading", async () => {
  const page = await mount("/jobs");
  await page.answer(0, 500);
  buttonNamed(page.doc, "Retry").focus();
  blurWindow(page.doc);
  await page.tick(30_000);
  await page.answer(1, 200, jobsSample);
  assert.ok(page.doc.activeElement === heading(page.doc));
  await page.unmount();
});

test("data that arrives after the user took the focus off Retry leaves the focus alone", async () => {
  const page = await mount("/jobs");
  await page.answer(0, 500);
  buttonNamed(page.doc, "Retry").focus();
  buttonNamed(page.doc, "Retry").blur();
  await page.tick(30_000);
  await page.answer(1, 200, jobsSample);
  assert.ok(page.doc.activeElement === page.doc.body);
  await page.unmount();
});
