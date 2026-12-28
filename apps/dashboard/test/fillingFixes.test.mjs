// Filling now and the Live tab under the hand and the keyboard (ADR-0062): Stop's progress and failure, where focus
// goes when a button leaves, the note beside Apply, links in running text, and the narrow row. Every job is invented.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import applicationFound from "../../../packages/api/samples/application-found.json" with { type: "json" };
import jobsSample from "../../../packages/api/samples/jobs.json" with { type: "json" };
import { createFakeWindow, installGlobals } from "./fakeDom.mjs";
import { fakeClock, flush } from "./fakes.mjs";
import { createApp } from "./render.mjs";

let app;
let fills;
before(async () => {
  app = await createApp();
  fills = await app.renderer.load("/src/components/fills.ts");
});
after(async () => { await app.close(); });

const ID = applicationFound.job.id;
const row = (jobId, state, more = {}) => ({
  jobId, company: `co${jobId}`, title: "Engineer", state, reason: null, position: null, filled: 1, total: 4,
  startedAt: "2026-12-26T12:00:00.000Z",
  step: null, round: 1, verdict: null, problem: null, failed: [], question: false, connected: false, ...more,
});

// The shared list, as the app's watcher fills it. `list.rows` is what the next read answers.
function watch(rows) {
  const list = { rows };
  list.stop = fills.watchFills({
    load: async () => ({ ok: true, value: { fills: list.rows } }),
    onAlert: () => {},
    visibility: { visible: () => true, onChange: () => () => {} },
    setTimeout: () => 1,
    clearTimeout: () => {},
    now: () => 0,
  });
  return list;
}

const job = (id) => ({ ...jobsSample.jobs[0], id, platform: "greenhouse", stage: "found", applyQueue: "can_add" });
async function home() {
  const page = await app.mount("/");
  await page.answer("/api/jobs", 200, { ...jobsSample, jobs: [job("71"), job("72")] });
  return page;
}
const text = (page) => page.doc.body.textContent;
const link = (page, name) => page.doc.body.querySelectorAll("a").find((a) => a.textContent === name);

test("Stop in Filling now shows at once, says when it failed, and leaves focus on its row", async () => {
  const list = watch([row("1", "filling")]);
  const page = await home();
  const stop = () => page.button("Stop filling co1, Engineer");
  await page.act(() => { stop().focus(); });
  await page.click(stop());
  const stopping = () => page.button("Stopping co1, Engineer");
  assert.equal(stopping().textContent, "Stopping");
  assert.equal(stopping().getAttribute("aria-disabled"), "true");
  await page.click(stopping());
  assert.equal(page.requests.filter((r) => r.url.endsWith("/fill/control")).length, 1, "one press, one request");
  await page.answer("/api/jobs/1/fill/control", 500);
  assert.equal(stop().textContent, "Stop");
  const alert = page.doc.body.querySelectorAll('[role="alert"]').map((a) => a.textContent).join(" ");
  assert.match(alert, /Couldn.t stop co1, Engineer\. It may still be filling\./);

  await page.click(stop());
  assert.doesNotMatch(text(page), /Couldn.t stop/);
  list.rows = [row("1", "ended", { reason: "stopped" })];
  await page.answer("/api/jobs/1/fill/control", 200, { offer: "can_start", host: null, session: null });
  assert.equal(stop(), undefined);
  assert.equal(page.doc.activeElement, link(page, "co1, Engineer"));
  await page.unmount();
  list.stop();
});

test("Show all leaves focus on the first row it brings", async () => {
  const list = watch(Array.from({ length: 8 }, (_, at) => row(String(at + 1), "filling")));
  const page = await home();
  const all = () => page.button("Show all 8");
  await page.act(() => { all().focus(); });
  await page.click(all());
  assert.equal(page.doc.activeElement, link(page, "co7, Engineer"));
  await page.unmount();
  list.stop();
});

test("the line beside Apply is asked for again after a failed read, and of another job when one is not supported", async () => {
  const list = watch([]);
  const page = await home();
  const note = () => /The employer.s page may see what is typed/.test(text(page));
  await page.answer("/api/jobs/71/fill", 500);
  assert.equal(note(), false);
  await page.tick(5_000);
  await page.answer("/api/jobs/71/fill", 200, { offer: "not_supported", host: null, session: null });
  await page.answer("/api/jobs/72/fill", 200, { offer: "not_applied", host: null, session: null });
  assert.equal(note(), true);
  await page.unmount();
  list.stop();
});

test("the line beside Apply goes when no Greenhouse job can be added any more", async () => {
  const list = watch([]);
  const page = await home();
  const note = () => /The employer.s page may see what is typed/.test(text(page));
  await page.answer("/api/jobs/71/fill", 200, { offer: "not_applied", host: null, session: null });
  assert.equal(note(), true);
  await page.tick(30_000);
  const added = [job("71"), job("72")].map((one) => ({ ...one, applyQueue: "started" }));
  await page.answer("/api/jobs", 200, { ...jobsSample, jobs: [...added, { ...job("73"), platform: "lever" }] });
  assert.equal(note(), false);
  await page.unmount();
  list.stop();
});

test("the failed-stop line keeps its space when it is the last thing in the card", () => {
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  assert.match(css, /\.filling \.refused:last-child \{[^}]*padding-bottom: 10px/);
});

const fill = (state, reason = null, offer = "can_start") => ({
  offer,
  host: "job-boards.greenhouse.io",
  session: state === null ? null : {
    step: null, round: 1, verdict: null, problem: null, canTakeOver: false, heldUntil: null, takeOver: null,
    id: "1-1", state, reason, startedAt: "2026-12-26T12:00:00.000Z",
    fields: [
      { label: "Email", required: true, status: "filled", note: null, source: null, answer: null, round: null, reason: null },
      { label: "Phone", required: true, status: "typing", note: null, source: null, answer: null, round: null, reason: null },
      { label: "LinkedIn", required: false, status: "waiting", note: null, source: null, answer: null, round: null, reason: null },
    ],
  },
});
const application = {
  ...applicationFound,
  job: { ...applicationFound.job, platform: "greenhouse", stage: "shortlisted", applyQueue: "started" },
};
async function live(answer) {
  const page = await app.mount(`/jobs/${ID}?tab=live`);
  await page.answer(`/api/jobs/${ID}`, 200, application);
  await page.answer(`/api/jobs/${ID}/fill`, 200, answer);
  return page;
}
const focused = (page) => page.doc.activeElement;

test("focus goes to the state line when the pressed button leaves: Pause, Stop and Fill the form", async () => {
  for (const [start, name, next] of [
    [fill("filling"), "Pause", fill("pausing")],
    [fill("filling"), "Stop", fill("ended", "stopped")],
    [fill(null), "Fill the form", fill("opening")],
  ]) {
    const page = await live(start);
    await page.act(() => { page.button(name).focus(); });
    await page.click(page.button(name));
    const address = name === "Fill the form" ? `/api/jobs/${ID}/fill` : `/api/jobs/${ID}/fill/control`;
    const request = page.requests.find((r) => r.url === address && !r.done && r.init.method === "POST");
    await page.act(() => { request.resolve(new Response(JSON.stringify(next), { status: 200 })); });
    assert.notEqual(focused(page), page.doc.body, name);
    assert.equal(focused(page).getAttribute("aria-live"), "polite", name);
    await page.unmount();
  }
});

test("after a fill ends early no field says that it is typing or waiting", async () => {
  const page = await live(fill("ended", "stopped"));
  const fields = page.doc.body.querySelectorAll("li").map((li) => li.textContent).filter((t) => /Email|Phone|LinkedIn/.test(t));
  assert.deepEqual(fields, ["EmailFilled", "PhoneNot filled", "LinkedInNot filled"]);
  await page.unmount();
});

test("the posting's link in running text looks like a link, and one heading says Live view", async () => {
  const page = await live(fill("needs_you", "captcha"));
  assert.equal(link(page, "Open the posting").getAttribute("class"), "textlink");
  await page.unmount();
  const none = await live(fill(null, null, "no_profile"));
  assert.equal(link(none, "Profile") && none.doc.body.querySelectorAll("a.textlink").length, 1);
  assert.equal(none.doc.body.querySelectorAll("h2").filter((h) => h.textContent === "Live view").length, 1);
  await none.unmount();
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  assert.match(css, /\.textlink \{[^}]*text-decoration: underline/);
});

test("on a narrow screen Stop stays beside its row", () => {
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  assert.match(css, /@media \(max-width: 599px\) \{\s*\.filling li \{[^}]*grid-template-columns: minmax\(0, 1fr\) auto/);
  assert.match(css, /\.filling li > \.btn \{[^}]*grid-row: 1 \/ span 2/);
});

test("the alerts switch is the app's own switch", async () => {
  const html = await app.renderer.component("/src/features/home/FillingNow.tsx", "FillingList", {
    rows: [row("1", "filling")], choice: "on", search: "", stopping: new Set(), onChoose: () => {}, onStop: () => {},
  });
  assert.match(html, /<button type="button" class="sw" role="switch" aria-checked="true"/);
  assert.doesNotMatch(html, /type="checkbox"/);
});

test("the title still says that a form needs you when the rest has finished", async () => {
  const { FillsWatch } = await app.renderer.load("/src/components/fillsWatch.tsx");
  const { createRoot } = await import("react-dom/client");
  const clock = fakeClock();
  const window = createFakeWindow(clock);
  window.setTimeout = (run, ms) => clock.setTimeout(run, ms);
  window.document.hasFocus = () => false;
  window.document.title = "Home";
  installGlobals(window);
  const observer = globalThis.MutationObserver;
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  let rows = [row("1", "filling"), row("2", "filling")];
  const load = async () => ({ ok: true, value: { fills: rows } });
  const container = window.document.createElement("div");
  const root = createRoot(container);
  const act = (run) => app.React.act(async () => { run(); await flush(); await flush(); });
  const router = await app.renderer.load("react-router");
  try {
    await act(() => {
      root.render(app.React.createElement(router.MemoryRouter, null, app.React.createElement(FillsWatch, { load })));
    });
    // Both come from one read: one form now needs the person, and the other has ended.
    rows = [row("1", "needs_you"), row("2", "done")];
    await act(() => { clock.advance(2_000); });
    assert.equal(window.document.title, "Needs you · Home");
    // Once none needs them, the title may say that it has finished.
    rows = [row("1", "filling"), row("2", "done")];
    await act(() => { fills.kickFills(); });
    rows = [row("1", "done"), row("2", "done")];
    await act(() => { clock.advance(2_000); });
    assert.equal(window.document.title, "Finished · Home");
  } finally {
    await app.React.act(async () => { root.unmount(); });
    globalThis.MutationObserver = observer;
  }
});

test("the needs-you notification opens the Live tab of a job page that is already open", async () => {
  const router = await app.renderer.load("react-router");
  const routes = await app.renderer.load("/src/app/App.tsx");
  const { FillsWatch } = await app.renderer.load("/src/components/fillsWatch.tsx");
  const { createRoot } = await import("react-dom/client");
  const clock = fakeClock();
  const window = createFakeWindow(clock);
  window.focus = () => {};
  window.document.hasFocus = () => true;
  window.setTimeout = (run, ms) => clock.setTimeout(run, ms);
  installGlobals(window);
  const notifications = [];
  globalThis.localStorage = { getItem: () => "on", setItem: () => {}, removeItem: () => {} };
  globalThis.Notification = class {
    static permission = "granted";
    constructor() { notifications.push(this); }
    close() {}
  };
  const { chooseAlerts } = await app.renderer.load("/src/components/fillsAlerts.ts");
  await chooseAlerts(true);
  const requests = [];
  globalThis.fetch = (path) => new Promise((resolve) => { requests.push({ url: path, resolve }); });
  let rows = [row(ID, "filling")];
  const load = async () => ({ ok: true, value: { fills: rows } });
  const container = window.document.createElement("div");
  window.document.body.appendChild(container);
  const root = createRoot(container);
  const act = (run) => app.React.act(async () => { run(); await flush(); await flush(); });
  try {
    await act(() => {
      root.render(app.React.createElement(router.MemoryRouter, { initialEntries: [`/jobs/${ID}`] },
        app.React.createElement(routes.AppRoutes), app.React.createElement(FillsWatch, { load })));
    });
    const answer = (url, body) => act(() => {
      requests.find((r) => r.url === url).resolve(new Response(JSON.stringify(body), { status: 200 }));
    });
    await answer(`/api/jobs/${ID}`, application);
    await answer(`/api/jobs/${ID}/fill`, fill("done"));
    const tab = (name) => window.document.body.querySelectorAll("button").find((b) => b.textContent === name);
    await act(() => { tab("History").click(); });
    rows = [row(ID, "needs_you")];
    await act(() => { clock.advance(2_000); });
    assert.equal(tab("History").getAttribute("aria-pressed"), "true");
    await act(() => { notifications.at(0).onclick(); });
    assert.equal(tab("Live").getAttribute("aria-pressed"), "true");
  } finally {
    await app.React.act(async () => { root.unmount(); });
    delete globalThis.localStorage;
    delete globalThis.Notification;
  }
});
