// The Home page: the acceptance scenarios of the home-page job. Every job here is invented.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import applicationFound from "../../../packages/api/samples/application-found.json" with { type: "json" };
import { createApp, createRenderer } from "./render.mjs";

const SCORING = { state: "idle", sent: 0, waiting: 0, stale: 0, nextAt: null };

let app;
let samples;

before(async () => {
  app = await createApp();
  samples = await createRenderer({ samples: true, base: "/jobs/" });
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

const job = (id, more = {}) => ({
  ...applicationFound.job,
  id,
  company: "acme",
  title: "Backend Engineer",
  platform: "greenhouse",
  source: "company board",
  stage: "found",
  location: null,
  remote: null,
  activity: null,
  foundAt: new Date(2026, 11, 20, 12).toISOString(),
  ...more,
});

const list = (jobs, pull = {}) => ({ jobs, pull: { ...PULL, ...pull }, scoring: SCORING, writing: { on: true } });
const many = (count) => Array.from({ length: count }, (_, index) => job(`j${String(index)}`, { company: `co${String(index)}` }));

async function open(jobs, url = "/", pull = {}) {
  const page = await app.mount(url);
  await page.answer("/api/jobs", 200, list(jobs, pull));
  return page;
}

const links = (page) => page.doc.body.querySelectorAll("a[data-job]");
const ids = (page) => links(page).map((link) => link.getAttribute("data-job"));
const text = (page) => page.doc.getElementById("content").textContent;
const field = (page, label) => page.doc.body.querySelector(`[aria-label="${label}"]`);
const type = (page, label, value) =>
  page.act(() => { page.props(field(page, label)).onChange({ target: { value } }); });
const pressed = (page, name) => page.button(name).getAttribute("aria-pressed");
const spoken = (page) => page.doc.body.querySelector('[aria-live="polite"]').textContent;
const linkIn = (page, scope, name) =>
  page.doc.getElementById(scope).querySelectorAll("a").find((a) => a.textContent === name);

test("Home opens first, at / and /home, and Jobs is at /jobs, each marked in the navigation", async () => {
  for (const url of ["/", "/home"]) {
    const page = await open([job("1")], url);
    assert.equal(page.doc.title, "Home · AxoFlow");
    assert.deepEqual(ids(page), ["1"]);
    for (const nav of ["side", "tabbar"]) {
      const current = page.doc.getElementById(nav).querySelectorAll('a[aria-current="page"]');
      assert.deepEqual(current.map((a) => a.textContent), ["Home"], `${url} ${nav}`);
    }
    await page.unmount();
  }
  const board = await open([job("1")], "/jobs");
  assert.equal(board.doc.title, "Jobs · AxoFlow");
  assert.ok(board.doc.body.querySelector('[data-column="Found"]'));
  assert.deepEqual(
    board.doc.getElementById("side").querySelectorAll('a[aria-current="page"]').map((a) => a.textContent),
    ["Jobs"],
  );
  await board.unmount();
});

test("with no profile / and /home open the profile page", async () => {
  for (const url of ["/", "/home"]) {
    const page = await app.mount(url);
    await page.answer("/api/profile", 200, { profile: null, resumeReading: "ready" });
    assert.equal(page.doc.title, "Profile and criteria · AxoFlow", url);
    await page.unmount();
  }
});

test("under the base /jobs/, Home is /jobs and the board is /jobs/jobs, and a sample build labels Home", () => {
  const home = samples.htmlFromApp("/jobs/");
  assert.match(home, /class="pad stack home"/);
  assert.match(home, /Sample data/);
  assert.doesNotMatch(home, /pull-line|company boards/);
  assert.match(home, /href="\/jobs\/jobs\/j_002\?from=home"/);
  assert.match(samples.htmlFromApp("/jobs/jobs"), /id="bview"/);
});

test("search by title or company, with the count changed and no request", async () => {
  const page = await open([
    job("1", { company: "acme", title: "Backend Engineer" }),
    job("2", { company: "northwind", title: "Data Engineer" }),
  ]);
  const sent = page.requests.length;
  assert.equal(spoken(page), "2 jobs, best match first");
  await type(page, "Search by title or company", " ACME ");
  assert.deepEqual(ids(page), ["1"]);
  assert.equal(spoken(page), "1 of 2 jobs, best match first");
  await type(page, "Search by title or company", "engineer");
  assert.deepEqual(ids(page), ["1", "2"]);
  assert.equal(spoken(page), "2 of 2 jobs, best match first");
  await type(page, "Search by title or company", "https://example.com/job");
  assert.deepEqual(ids(page), []);
  assert.equal(page.requests.length, sent);
  await page.unmount();
});

test("source, location and remote filter alone and together", async () => {
  const page = await open([
    job("g", { location: "Berlin", remote: false }),
    job("w1", { platform: "workday", location: "Austin, TX · Pune, India · Remote", remote: true }),
    job("w2", { platform: "workday", location: "Pune, India", remote: null }),
    job("n", { platform: "workday", location: null, remote: true }),
  ]);
  const source = (value) => page.act(() => { page.props(field(page, "Source")).onChange({ target: { value } }); });
  assert.deepEqual(field(page, "Source").querySelectorAll("option").map((o) => o.textContent), ["All sources", "Greenhouse", "Workday"]);
  await source("workday");
  assert.deepEqual(ids(page), ["w1", "w2", "n"]);
  await source("");
  await type(page, "Location", "pune");
  assert.deepEqual(ids(page), ["w1", "w2"]);
  await type(page, "Location", "");
  await page.click(page.button("Remote only"));
  assert.equal(pressed(page, "Remote only"), "true");
  assert.deepEqual(ids(page), ["w1", "n"]);
  await source("workday");
  await type(page, "Location", "pune");
  assert.deepEqual(ids(page), ["w1"]);
  assert.equal(spoken(page), "1 of 4 jobs, best match first");
  await page.unmount();
});

test("newest found day first in both views and after filtering", async () => {
  const at = (day, hour = 12) => ({ foundAt: new Date(2026, 11, day, hour).toISOString() });
  const page = await open([job("a", at(20)), job("b", at(22)), job("c", at(21)), job("d", at(22, 1))], "/?sort=new");
  assert.deepEqual(ids(page), ["b", "d", "c", "a"]);
  await page.click(page.button("List"));
  assert.deepEqual(ids(page), ["b", "d", "c", "a"]);
  await type(page, "Search by title or company", "acme");
  assert.deepEqual(ids(page), ["b", "d", "c", "a"]);
  await page.unmount();
});

test("a card says one place and how many more, what it knows, and nothing invented", async () => {
  const page = await open([
    job("1", { location: "Austin, TX · Pune, India · Berlin, Germany", remote: true, foundAt: new Date().toISOString() }),
    job("2", { company: null, title: null, platform: "workday", location: null }),
    job("3", { location: "Remote - US", remote: true }),
  ]);
  const [first, second, third] = links(page);
  // The body is the link; the header holds the company, and the footer holds Apply.
  const card = (link) => link.closest("article");
  assert.equal(first.className.includes("jc-b"), true, "the body is the link");
  assert.equal(card(first).querySelector(".jc-h").querySelector(".jc-co").textContent, "acme");
  assert.equal(card(first).querySelector(".jc-h").querySelector(".chip"), null, "a found job with Apply has no Found chip");
  assert.match(first.querySelector("h2").textContent, /Backend Engineer/);
  assert.match(first.textContent, /Austin, TX \+2 more/);
  assert.match(first.textContent, /Found today · Greenhouse/);
  assert.match(first.textContent, /Read description/);
  assert.equal(first.querySelectorAll("a, button").length, 0, "one keyboard stop");
  assert.equal(card(first).querySelector(".jc-b").contains(card(first).querySelector("button")), false, "Apply is not in the link");
  assert.equal(card(first).querySelectorAll(".chip.gray").length, 1, "the Remote chip");
  assert.equal(card(first).querySelector("button").textContent, "Apply", "Apply is the only primary action");
  assert.equal(card(first).querySelectorAll("button.pri, a.btn.pri").length, 1);
  assert.equal(card(first).querySelectorAll("input").length, 0);
  assert.match(second.textContent, /Location not stated/);
  assert.match(second.textContent, /Workday posting/);
  assert.equal(card(second).querySelector(".jc-co").textContent, "Workday", "no company: the platform's name");
  assert.match(third.textContent, /Remote - US/);
  assert.equal(card(third).querySelectorAll(".chip.gray").length, 0, "no Remote chip: the place says Remote");
  await type(page, "Location", "pune");
  assert.match(links(page)[0].textContent, /Pune, India \+2 more/);
  await page.unmount();
});

test("a queued card puts the status in the header and Take back as a quiet action", async () => {
  const page = await open([
    job("1", { stage: "shortlisted", applyQueue: "queued", updatedAt: "2026-12-21T12:00:00.000Z" }),
  ]);
  const card = links(page)[0].closest("article");
  assert.match(card.querySelector(".jc-h").textContent, /Queued/);
  assert.match(card.querySelector(".jc-f").textContent, /Not applied yet/);
  assert.equal(card.querySelector(".takeback").textContent, "Take back");
  assert.equal(card.querySelector(".takeback").className.includes("pri"), false);
  assert.equal(card.querySelector(".apply"), null);
  await page.unmount();
});

test("Found today follows the person's calendar day around midnight, in cards and list", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 11, 25, 0, 30) });
  const page = await open([
    job("late", { foundAt: new Date(2026, 11, 24, 23, 50).toISOString() }),
    job("new", { foundAt: new Date(2026, 11, 25, 0, 10).toISOString() }),
  ], "/?sort=new");
  const [today, yesterday] = links(page);
  assert.match(today.textContent, /Found today · /);
  assert.match(yesterday.textContent, /Found Dec 24 · /);
  await page.click(page.button("List"));
  assert.deepEqual(page.doc.body.querySelectorAll("td.when").map((td) => td.textContent), ["Today", "Dec 24"]);
  await page.unmount();
});

test("nothing from the prototype that needs a made-up value or does nothing", async () => {
  const page = await open([job("1")]);
  for (const view of ["Cards", "List"]) {
    await page.click(page.button(view));
    const shown = `${text(page)} ${page.doc.getElementById("toolbar").textContent}`;
    assert.doesNotMatch(
      shown,
      /\$|Add your own job|paste|\bPass\b|Save|Applied today|Up next|Saved for later|Ask Axo|Review next batch/i,
      view,
    );
    const names = page.doc.getElementById("content").querySelectorAll("button").map((b) => b.textContent);
    // A found job's one action is Apply, on its card only.
    // Run now sits under the search line, and a found job's one action is Apply, on its card only.
    assert.deepEqual(
      names,
      view === "Cards" ? ["Remote only", "Cards", "List", "Run now", "Apply"] : ["Remote only", "Cards", "List", "Run now"],
      view,
    );
  }
  await page.unmount();
});

test("Show more adds 12, moves the focus to the first added job, and a filter starts again", async () => {
  const page = await open(many(85));
  assert.equal(links(page).length, 12);
  await page.click(page.button("Show more (73 left)"));
  assert.equal(links(page).length, 24);
  assert.ok(page.button("Show more (61 left)"));
  assert.ok(page.doc.activeElement === links(page)[12]);
  assert.deepEqual(links(page).map((link) => link.closest("article").className.includes("added")), links(page).map((_, i) => i >= 12));
  await type(page, "Search by title or company", "co");
  assert.equal(links(page).length, 12);
  await page.unmount();

  const last = await open(many(13));
  await last.click(last.button("Show more (1 left)"));
  assert.equal(links(last).length, 13);
  assert.equal(last.doc.getElementById("content").querySelectorAll("button").some((b) => /Show more/.test(b.textContent)), false);
  await last.unmount();
});

test("only the jobs Show more added fade in, also after a refresh puts a new job first", async () => {
  for (const [url, marked] of [["/", (link) => link.closest("article")], ["/?view=list", (link) => link.closest("tr")]]) {
    const jobs = many(30);
    const page = await open(jobs, url);
    await page.click(page.button("Show more (18 left)"));
    const faded = () => links(page).filter((link) => marked(link).className.includes("added")).map((link) => link.getAttribute("data-job"));
    const added = jobs.slice(12, 24).map(({ id }) => id);
    assert.deepEqual(faded(), added, url);
    await page.tick(30_000);
    await page.answer("/api/jobs", 200, list([job("new", { foundAt: new Date(2026, 11, 21, 12).toISOString() }), ...jobs]));
    assert.equal(ids(page)[0], "new");
    assert.equal(ids(page)[12], "j11", "a card already on screen moved down one");
    assert.deepEqual(faded(), added.slice(0, -1), url);
    await page.unmount();
  }
});

test("cards and list show the same jobs, mark the pressed view and give one link each", async () => {
  const page = await open(many(3), "/?q=co");
  const cards = ids(page);
  assert.equal(pressed(page, "Cards"), "true");
  await page.click(page.button("List"));
  assert.equal(pressed(page, "List"), "true");
  assert.equal(pressed(page, "Cards"), "false");
  assert.deepEqual(ids(page), cards);
  const rows = page.doc.body.querySelectorAll("tbody")[0].querySelectorAll("tr");
  assert.deepEqual(rows.map((row) => row.querySelectorAll("a").length), [1, 1, 1]);
  assert.deepEqual(
    page.doc.body.querySelectorAll("th").map((th) => th.textContent),
    ["Position", "Source", "Match", "Location", "Status", "Found"],
  );
  assert.equal(links(page)[0].getAttribute("href"), "/jobs/j0?from=home&q=co&view=list");
  await page.click(page.button("Cards"));
  assert.deepEqual(ids(page), cards);
  await page.unmount();
});

test("the job page's Home link brings back the filters, view, number and scroll position", async () => {
  const page = await open(many(30), "/?q=co&view=list&n=24");
  const content = page.doc.getElementById("content");
  content.scrollTop = 640;
  await page.click(links(page)[20]);
  assert.equal(content.scrollTop, 0, "the job page starts at its top");
  assert.equal(linkIn(page, "toolbar", "Jobs"), undefined);
  const back = linkIn(page, "toolbar", "Home");
  assert.equal(back.getAttribute("href"), "/?q=co&view=list&n=24");
  await page.click(back);
  assert.equal(links(page).length, 24);
  assert.equal(pressed(page, "List"), "true");
  assert.equal(field(page, "Search by title or company").value, "co");
  assert.equal(content.scrollTop, 640);
  await page.unmount();
});

test("the browser's Back brings back the filters, view, number and scroll position", async () => {
  const page = await open(many(30));
  await type(page, "Search by title or company", "co");
  await page.click(page.button("List"));
  await page.click(page.button("Show more (18 left)"));
  const content = page.doc.getElementById("content");
  content.scrollTop = 480;
  await page.click(links(page)[20]);
  assert.equal(content.scrollTop, 0, "the job page starts at its top");
  await page.back();
  assert.equal(links(page).length, 24);
  assert.equal(pressed(page, "List"), "true");
  assert.equal(field(page, "Search by title or company").value, "co");
  assert.equal(content.scrollTop, 480);
  await page.unmount();
});

test("every choice reaches the address, so a reload keeps the filters, view and number shown", async () => {
  const jobs = many(30).map((entry) => ({ ...entry, location: "Pune, India", remote: true }));
  const page = await open(jobs);
  await type(page, "Search by title or company", "co");
  assert.equal(page.address(), "/?q=co");
  await page.act(() => { page.props(field(page, "Source")).onChange({ target: { value: "greenhouse" } }); });
  await type(page, "Location", "pune");
  await page.click(page.button("Remote only"));
  await page.click(page.button("List"));
  await page.click(page.button("Show more (18 left)"));
  const address = "/?q=co&src=greenhouse&loc=pune&remote=1&view=list&n=24";
  assert.equal(page.address(), address);
  await page.unmount();

  const reloaded = await open(jobs, address);
  assert.equal(links(reloaded).length, 24);
  assert.equal(field(reloaded, "Search by title or company").value, "co");
  assert.equal(reloaded.props(field(reloaded, "Source")).value, "greenhouse");
  assert.equal(field(reloaded, "Location").value, "pune");
  assert.equal(pressed(reloaded, "Remote only"), "true");
  assert.equal(pressed(reloaded, "List"), "true");
  await reloaded.unmount();
});

test("Jobs from the navigation has none of Home's search, and a board job page keeps its Jobs link", async () => {
  const page = await open(many(3), "/?q=co1");
  assert.equal(linkIn(page, "side", "Jobs").getAttribute("href"), "/jobs");
  await page.click(links(page)[0]);
  assert.equal(linkIn(page, "side", "Jobs").getAttribute("href"), "/jobs");
  await page.click(linkIn(page, "side", "Jobs"));
  assert.equal(field(page, "Search jobs").value ?? "", "");
  assert.equal(page.doc.body.querySelectorAll("a.kc").length, 3, "the loaded jobs show at once");
  await page.click(page.doc.body.querySelectorAll("a.kc")[0]);
  assert.ok(linkIn(page, "toolbar", "Jobs"));
  assert.equal(linkIn(page, "toolbar", "Home"), undefined);
  await page.unmount();
});

test("a job page reloaded from its address still leads back to Home", async () => {
  const page = await app.mount("/jobs/12?from=home&q=co");
  assert.equal(linkIn(page, "toolbar", "Home").getAttribute("href"), "/?q=co");
  await page.unmount();
});

test("Home says where the search stands as the board does", async () => {
  const states = [
    {},
    { running: { boardsRead: 4, boards: 9 } },
    { lastFinished: null },
    { titlesSaved: false },
    { on: false },
    { searched: false },
    { leftOutByLocation: 3 },
  ];
  const line = (page) => page.doc.body.querySelector(".pull-line, .board-note").textContent;
  for (const state of states) {
    const home = await open([job("1")], "/", state);
    const board = await open([job("1")], "/jobs", state);
    assert.equal(line(home), line(board), JSON.stringify(state));
    await board.unmount();
    await home.unmount();
  }
});

test("saved, skipped and failed jobs never show, and a job gone on refresh leaves the focus on the heading", async () => {
  const jobs = [job("1"), job("2"), job("s", { stage: "saved" }), job("k", { stage: "skipped" }), job("f", { stage: "failed" })];
  const page = await open(jobs, "/?q=acme");
  assert.deepEqual(ids(page), ["1", "2"]);
  assert.equal(spoken(page), "2 of 2 jobs, best match first");
  links(page)[1].focus();
  await page.tick(30_000);
  await page.answer("/api/jobs", 200, list([job("1")]));
  assert.deepEqual(ids(page), ["1"]);
  assert.equal(field(page, "Search by title or company").value, "acme");
  assert.ok(page.doc.activeElement === page.doc.getElementById("view-heading"));
  assert.equal(spoken(page), "1 of 1 job, best match first");
  await page.unmount();
});

test("when the focused job was the last one listed, the focus goes to the page heading", async () => {
  for (const left of [[], [job("s", { stage: "saved" })]]) {
    const page = await open([job("1")]);
    links(page)[0].focus();
    await page.tick(30_000);
    await page.answer("/api/jobs", 200, list(left));
    assert.match(text(page), /No jobs here yet/);
    assert.ok(page.doc.activeElement === page.doc.getElementById("view-heading"), JSON.stringify(left.map(({ id }) => id)));
    await page.unmount();
  }
});

test("a refresh keeps the typed text and focus, and a chosen source that disappears matches nothing", async () => {
  const page = await open([job("1"), job("w", { platform: "workday" })], "/?src=workday");
  const box = field(page, "Search by title or company");
  box.focus();
  await type(page, "Search by title or company", "back");
  await page.tick(30_000);
  await page.answer("/api/jobs", 200, list([job("1")]));
  assert.ok(page.doc.activeElement === box);
  assert.equal(box.value, "back");
  assert.deepEqual(field(page, "Source").querySelectorAll("option").map((o) => o.textContent), ["All sources", "Greenhouse", "Workday"]);
  assert.match(text(page), /No jobs match these filters/);
  await page.unmount();
});

test("no jobs, no match, loading, failed and a failed refresh each read as they should", async () => {
  const none = await open([], "/");
  assert.match(text(none), /Last search finished .*No jobs here yet/);
  // The only control of an empty list is Run now, which is still shown under the search line.
  assert.deepEqual(
    none.doc.getElementById("content").querySelectorAll("input, select, button").map((control) => control.textContent),
    ["Run now"],
  );
  assert.ok(none.doc.body.querySelector("svg.axo"));
  await none.unmount();

  const filtered = await open([job("1")], "/?q=zzz&src=greenhouse&view=list");
  assert.match(text(filtered), /No jobs match these filters/);
  await filtered.click(filtered.button("Clear filters"));
  assert.deepEqual(ids(filtered), ["1"]);
  assert.equal(pressed(filtered, "List"), "true", "the view stays");
  assert.ok(filtered.doc.activeElement === field(filtered, "Search by title or company"));
  await filtered.unmount();

  const page = await app.mount("/");
  assert.match(page.doc.body.textContent, /Loading jobs/);
  await page.answer("/api/jobs", 500, {});
  assert.match(text(page), /Couldn't load jobs\./);
  await page.click(page.button("Retry"));
  await page.answer("/api/jobs", 200, list([job("1")]));
  await page.tick(30_000);
  await page.answer("/api/jobs", 500, {});
  assert.deepEqual(ids(page), ["1"]);
  assert.match(text(page), /Couldn't refresh, last updated at/);
  await page.unmount();
});

test("one job reads as one, and past the list's limit a note follows the last job", async () => {
  const one = await open([job("1")]);
  assert.equal(spoken(one), "1 job, best match first");
  await one.unmount();
  const page = await open(many(13), "/", { notShown: 40 });
  assert.doesNotMatch(text(page), /more jobs that match/);
  await page.click(page.button("Show more (1 left)"));
  assert.match(text(page), /40 more jobs that match your answers are not loaded\. Search, filters and sorting cover the 13 loaded jobs only\./);
  await page.unmount();
});

test("untrusted text stays text", async () => {
  const page = await open([job("1", { title: "<img src=x>", company: "<b>co</b>", location: "<i>x</i>" })]);
  assert.match(text(page), /<img src=x>/);
  assert.equal(page.doc.body.querySelectorAll("img, i").length, 0);
  await page.unmount();
});

test("on a phone the controls are 44px, the fields 16px, and reduced motion holds cards and rows still", () => {
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  assert.match(css, /@media \(max-width: 899px\) \{\s*\.hbar \.search\.big::after \{\s*display: none;\s*\}\s*\.fsel \{\s*height: 44px;[^}]*font-size: 16px;/);
  assert.match(css, /\.hbar \.search\.big \{[^}]*height: 44px;/);
  assert.match(css, /\.jc-b:active,\s*\.fsel:active,\s*\.sw:active/);
  assert.match(css, /\[data-reduced-motion="reduce"\] \.jc-b:active,/);
  assert.match(css, /\.jc-f \.apply \{[^}]*min-width:/);
  assert.doesNotMatch(css, /\.jc-top/);
  assert.match(css, /prefers-reduced-motion: no-preference\) \{[\s\S]*?\.added \{\s*animation: fade 180ms ease;/);
  const phone = [...css.matchAll(/@media \(max-width: 899px\) \{\n([\s\S]*?)\n\}/g)].map((match) => match[1]).join("\n");
  assert.match(phone, /\.inp,\s*\.btn \{\s*min-height: 44px;/);
  assert.match(phone, /\.home:has\(\.toastbox\) \{\s*padding-bottom: calc\(168px \+ env\(safe-area-inset-bottom\)\);/);
  assert.doesNotMatch(css, /\.jc \{[^}]*overflow:\s*hidden/);
});

test("a letter that waits puts its status in the header and Review as a quiet action", async () => {
  const page = await open([
    job("1", {
      stage: "awaiting_approval",
      applyQueue: "started",
      writing: { state: "waiting_approval", round: 1, blocked: null, nextAt: null, timeZone: "America/Chicago", problem: null },
    }),
  ]);
  const card = links(page)[0].closest("article");
  assert.match(card.querySelector(".jc-h").textContent, /Waiting for your approval/);
  const review = card.querySelectorAll("a").find((link) => link.textContent === "Review");
  assert.equal(review.className.includes("pri"), false, "Review is not a second primary");
  assert.equal(card.querySelector(".apply"), null);
  await page.unmount();
});

// The sizes themselves were measured in a browser at 390 wide; these hold the rules that give them.
test("on a phone \"Edit answers\", \"List\" and the toolbar's two buttons have a 44px place to press", () => {
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  const phone = [...css.matchAll(/@media \(max-width: 899px\) \{\n([\s\S]*?)\n\}/g)].map((match) => match[1]).join("\n");
  assert.match(phone, /\.home \.pull-line a \{\s*display: inline-flex;\s*align-items: center;\s*min-height: 44px;/);
  assert.match(phone, /\.home \.seg button \{\s*min-width: 44px;/);
  // Each button's place reaches 8px past its 28px face, so the faces stand 16px apart.
  assert.match(phone, /#toolbar \.grow \{\s*gap: 16px;/);
});

// Safari before 2026 ignores "position" on a table row (bugs.webkit.org 240961), so an overlay stretched from a row's
// link would cover the page. No rule of the table may lay anything over anything.
test("a list row lays nothing over the page: no overlay, so nothing outside a row can be covered", () => {
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({ selector: match[1].trim(), body: match[2] }));
  const table = rules.filter(({ selector }) => /\.(tw|tbl|trow|lnk)(?![\w-])/.test(selector));
  assert.ok(table.length > 5);
  for (const { selector, body } of table) {
    assert.doesNotMatch(selector, /::(before|after)/, selector);
    assert.doesNotMatch(body, /(^|;)\s*(position|inset|z-index)\s*:/, selector);
  }
  assert.match(table.find(({ selector }) => selector === ".trow").body, /cursor: pointer;/, "iOS sends clicks from it");
});

test("a press anywhere in a row opens that row's job, and a modified press opens it in a new tab", async () => {
  const page = await open(many(3), "/?view=list");
  const cell = (row, column) => page.doc.body.querySelectorAll("tbody")[0].querySelectorAll("tr")[row].querySelectorAll("td")[column];
  const opened = [];
  page.doc.defaultView.open = (...args) => { opened.push(args); };
  for (const key of ["metaKey", "ctrlKey", "shiftKey"]) {
    await page.act(() => {
      const row = cell(1, 1).closest("tr");
      page.props(row).onClick({ target: cell(1, 1), currentTarget: row, [key]: true });
    });
  }
  assert.deepEqual(opened, Array(3).fill(["/jobs/j1?from=home&view=list", "_blank", "noopener"]));
  assert.equal(page.address(), "/?view=list", "this tab stays");
  for (const column of [1, 2, 3, 4]) {
    await page.click(cell(1, column));
    assert.equal(page.address(), "/jobs/j1?from=home&view=list", `column ${String(column)}`);
    await page.back();
  }
  await page.unmount();
});

test("the list's Source and Location cells read as the card does", async () => {
  const page = await open(
    [
      job("1", { platform: "workday", location: "Austin, TX · Pune, India · Berlin, Germany", remote: true }),
      job("2", { location: "Remote - US", remote: true }),
      job("3"),
    ],
    "/?view=list",
  );
  const cells = () =>
    page.doc.body.querySelectorAll("tbody")[0].querySelectorAll("tr").map((row) => {
      const [, source, , location] = row.querySelectorAll("td");
      return [source.textContent, location.textContent.trim(), location.querySelectorAll(".chip.gray").length];
    });
  assert.deepEqual(cells(), [
    ["Workday", "Austin, TX +2 more Remote", 1],
    ["Greenhouse", "Remote - US", 0],
    ["Greenhouse", "Location not stated", 0],
  ]);
  await type(page, "Location", "pune");
  assert.deepEqual(cells(), [["Workday", "Pune, India +2 more Remote", 1]]);
  await page.unmount();
});

test("a finished search that matched nothing says so on Home, as the board does", async () => {
  const line = (page) => page.doc.body.querySelector(".pull-line").textContent;
  for (const jobs of [[], [job("1", { source: "manual" })]]) {
    const home = await open(jobs);
    const board = await open(jobs, "/jobs");
    assert.match(line(home), /No open jobs match your answers\. Edit answers/);
    assert.equal(line(home), line(board));
    await board.unmount();
    await home.unmount();
  }
  const found = await open([job("1")]);
  assert.doesNotMatch(line(found), /No open jobs match/);
  await found.unmount();
});

// One rule for every control: when a refresh removes the focused one, the focus goes to the page heading.
test("whatever control a refresh removes, the focus goes to the page heading", async () => {
  const workday = () => job("w", { platform: "workday" });
  const cases = [
    ["search field", "/", [job("1")], (page) => field(page, "Search by title or company"), []],
    ["source menu", "/", [job("1")], (page) => field(page, "Source"), []],
    ["location box", "/", [job("1")], (page) => field(page, "Location"), []],
    ["Remote only", "/", [job("1")], (page) => page.button("Remote only"), []],
    ["List", "/", [job("1")], (page) => page.button("List"), []],
    ["Show more, nothing left", "/", many(13), (page) => page.button("Show more (1 left)"), many(12)],
    ["Show more, no jobs", "/", many(13), (page) => page.button("Show more (1 left)"), []],
    ["Clear filters, a match", "/?src=workday", [job("1")], (page) => page.button("Clear filters"), [job("1"), workday()]],
    ["Clear filters, no jobs", "/?src=workday", [job("1")], (page) => page.button("Clear filters"), []],
    ["a card, no jobs", "/", [job("1")], (page) => links(page)[0], []],
    ["a row, no jobs", "/?view=list", [job("1")], (page) => links(page)[0], []],
  ];
  for (const [name, url, jobs, control, next] of cases) {
    const page = await open(jobs, url);
    const focused = control(page);
    await page.act(() => { focused.focus(); });
    await page.tick(30_000);
    await page.answer("/api/jobs", 200, list(next));
    assert.equal(focused.isConnected, false, `${name}: removed`);
    assert.ok(page.doc.activeElement === page.doc.getElementById("view-heading"), name);
    await page.unmount();
  }
});

test("\"Edit answers\" keeps the focus when a refresh takes the last job or brings the first", async () => {
  for (const [before, next] of [[[job("1")], []], [[], [job("1")]]]) {
    const page = await open(before, "/", { leftOutByLocation: 2 });
    const link = page.doc.body.querySelector(".pull-line").querySelector("a");
    await page.act(() => { link.focus(); });
    await page.tick(30_000);
    await page.answer("/api/jobs", 200, list(next, { leftOutByLocation: 2 }));
    assert.ok(link.isConnected, "not remounted");
    assert.ok(page.doc.activeElement === link);
    await page.unmount();
  }
});

test("a focus that was moved off the page stays off it through a refresh", async () => {
  const page = await open([job("1")]);
  const box = field(page, "Search by title or company");
  await page.act(() => { box.focus(); box.blur(); });
  await page.tick(30_000);
  await page.answer("/api/jobs", 200, list([]));
  assert.ok(page.doc.activeElement === page.doc.body);
  await page.unmount();
});

test("Back returns to the place Home was left at, not to an older one where a job was opened", async () => {
  const page = await open(many(30));
  const content = page.doc.getElementById("content");
  content.scrollTop = 640;
  await page.click(links(page)[5]);
  await page.back();
  assert.equal(content.scrollTop, 640);
  content.scrollTop = 0;
  await page.click(linkIn(page, "side", "Jobs"));
  await page.back();
  assert.equal(content.scrollTop, 0);
  content.scrollTop = 200;
  await page.click(linkIn(page, "side", "Jobs"));
  await page.back();
  assert.equal(content.scrollTop, 200);
  await page.unmount();
});

test("past the limit with no match, the note does not use \"match\" against the filters", async () => {
  const page = await open(many(13), "/?q=zzz", { notShown: 40 });
  assert.match(text(page), /No jobs match these filters/);
  assert.match(text(page), /40 more jobs that match your answers are not loaded\. Search, filters and sorting cover the 13 loaded jobs only\./);
  assert.doesNotMatch(text(page), /more jobs match\./);
  await page.unmount();
  const one = await open(many(1), "/", { notShown: 1 });
  assert.match(text(one), /1 more job that matches your answers is not loaded\./);
  await one.unmount();
});

test("the location box does not dim while pressed under reduced motion", () => {
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  // Three classes, after every ".fsel:active" rule: it wins over both reduced-motion paths.
  const at = css.indexOf(".fsel.hloc:active {\n  transform: none;\n  opacity: 1;\n}");
  assert.ok(at > css.lastIndexOf(".fsel:active"), "after the press styles");
});

