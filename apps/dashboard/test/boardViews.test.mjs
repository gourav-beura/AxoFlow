// Jobs page Board / List / Timeline views: switch, filter preservation, sorting, long list,
// honest timeline without invented dates, empty states, and keyboard/screen-reader access.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import applicationFound from "../../../packages/api/samples/application-found.json" with { type: "json" };
import { createApp } from "./render.mjs";

const SCORING = { state: "idle", sent: 0, waiting: 0, stale: 0, nextAt: null };
const PULL = {
  on: true,
  titlesSaved: true,
  searched: true,
  running: null,
  lastFinished: { at: "2026-12-28T10:00:00.000Z", boardsRead: 120, boards: 120, newJobs: null },
  againAt: null,
  nextAt: "2026-12-29T10:00:00.000Z",
  leftOutByLocation: 0,
  leftOutByOther: 0,
  notShown: 0,
};

let app;

before(async () => {
  app = await createApp();
});

after(async () => {
  await app.close();
});

function makeJob(overrides = {}) {
  return {
    ...applicationFound.job,
    id: overrides.id ?? "j_test_1",
    company: "company" in overrides ? overrides.company : "Acme Systems",
    title: "title" in overrides ? overrides.title : "Backend Engineer",
    platform: overrides.platform ?? "greenhouse",
    source: overrides.source ?? "company board",
    location: "location" in overrides ? overrides.location : "Austin, TX",
    remote: "remote" in overrides ? overrides.remote : false,
    score: "score" in overrides ? overrides.score : 4,
    scoreState: overrides.scoreState ?? (overrides.score === null ? "none" : "scored"),
    match: null,
    stage: overrides.stage ?? "found",
    applyQueue: overrides.applyQueue ?? "not_offered",
    writing: null,
    paused: overrides.paused ?? false,
    guided: overrides.guided ?? false,
    activity: "activity" in overrides ? overrides.activity : null,
    reason: null,
    flags: [],
    briefVersion: null,
    outcome: overrides.outcome ?? "pending",
    foundAt: overrides.foundAt ?? "2026-12-20T12:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-22T15:30:00.000Z",
    submittedAt: "submittedAt" in overrides ? overrides.submittedAt : null,
  };
}

async function openJobs(jobs, url = "/jobs") {
  const page = await app.mount(url);
  await page.answer("/api/jobs", 200, { jobs, pull: PULL, scoring: SCORING, writing: { on: false } });
  return page;
}

function jobsTabs(page) {
  const tablist = page.doc.body.querySelector('[role="tablist"][aria-label="Jobs view"]');
  assert.ok(tablist, "expected Jobs view tablist in toolbar");
  return tablist.querySelectorAll('[role="tab"]');
}

function pressKey(page, element, key) {
  return page.act(() => {
    page.props(element).onKeyDown({
      key,
      preventDefault() {},
    });
  });
}

test("Jobs toolbar renders an accessible Board/List/Timeline tablist with arrow-key navigation", async () => {
  const jobs = [
    makeJob({ id: "j_1", company: "Northwind", title: "Platform Engineer", stage: "found" }),
    makeJob({ id: "j_2", company: "Cobalt", title: "Data Engineer", stage: "submitted", submittedAt: "2026-12-27T16:00:00.000Z" }),
  ];
  const page = await openJobs(jobs, "/jobs");
  try {
    const tabs = jobsTabs(page);
    assert.equal(tabs.length, 3);
    assert.deepEqual(
      tabs.map((t) => t.textContent.trim()),
      ["Board", "List", "Timeline"],
    );
    assert.equal(tabs[0].getAttribute("aria-selected"), "true");
    assert.equal(tabs[0].getAttribute("tabindex"), "0");
    assert.equal(tabs[1].getAttribute("aria-selected"), "false");
    assert.equal(tabs[1].getAttribute("tabindex"), "-1");

    const boardPanel = page.doc.body.querySelector('[role="tabpanel"]');
    assert.ok(boardPanel, "expected active tabpanel");
    assert.equal(boardPanel.getAttribute("id"), tabs[0].getAttribute("aria-controls"));
    assert.equal(boardPanel.getAttribute("aria-labelledby"), tabs[0].getAttribute("id"));

    // ArrowRight moves Board -> List and focuses List tab
    await page.act(() => { tabs[0].focus(); });
    await pressKey(page, tabs[0], "ArrowRight");
    assert.equal(tabs[1].getAttribute("aria-selected"), "true");
    assert.equal(page.doc.activeElement, tabs[1]);
    assert.equal(page.doc.body.querySelector('[role="tabpanel"]').getAttribute("id"), "jobs-panel-list");

    // End jumps to Timeline
    await pressKey(page, tabs[1], "End");
    assert.equal(tabs[2].getAttribute("aria-selected"), "true");
    assert.equal(page.doc.activeElement, tabs[2]);
    assert.equal(page.doc.body.querySelector('[role="tabpanel"]').getAttribute("id"), "jobs-panel-timeline");

    // ArrowRight wraps Timeline -> Board
    await pressKey(page, tabs[2], "ArrowRight");
    assert.equal(tabs[0].getAttribute("aria-selected"), "true");
    assert.equal(page.doc.activeElement, tabs[0]);
    assert.equal(page.doc.body.querySelector('[role="tabpanel"]').getAttribute("id"), "jobs-panel-board");

    // ArrowLeft wraps Board -> Timeline
    await pressKey(page, tabs[0], "ArrowLeft");
    assert.equal(tabs[2].getAttribute("aria-selected"), "true");

    // Home jumps to Board
    await pressKey(page, tabs[2], "Home");
    assert.equal(tabs[0].getAttribute("aria-selected"), "true");
  } finally {
    await page.unmount();
  }
});

test("switching between Board, List and Timeline preserves search query and hidden-jobs filter", async () => {
  const jobs = [
    makeJob({ id: "j_1", company: "Northwind", title: "Platform Engineer", stage: "found" }),
    makeJob({ id: "j_2", company: "Northwind Labs", title: "Saved Role", stage: "saved" }),
    makeJob({
      id: "j_3",
      company: "Northwind Cloud",
      title: "SRE",
      stage: "submitted",
      submittedAt: "2026-12-28T18:00:00.000Z",
    }),
    makeJob({ id: "j_4", company: "OtherCo", title: "Designer", stage: "found" }),
  ];
  const page = await openJobs(jobs, "/jobs?q=northwind&hidden=1");
  try {
    const tabs = jobsTabs(page);
    await page.act(() => { tabs[1].click(); });

    const table = page.doc.body.querySelector("table.tbl");
    assert.ok(table, "expected List view table");
    const rows = table.querySelector("tbody").querySelectorAll("tr.trow");
    assert.equal(rows.length, 3, "should keep q=northwind and hidden=1 in List view");
    assert.match(rows[0].querySelector("a.lnk").getAttribute("href"), /hidden=1/);
    assert.match(rows[0].querySelector("a.lnk").getAttribute("href"), /q=northwind/);

    // Toggle hidden filter off while in List view -> stays in List view
    const hiddenSwitch = page.button("Show saved, skipped, and failed");
    assert.ok(hiddenSwitch);
    await page.act(() => { hiddenSwitch.click(); });
    assert.equal(tabs[1].getAttribute("aria-selected"), "true");
    assert.equal(page.doc.body.querySelector("table.tbl").querySelector("tbody").querySelectorAll("tr.trow").length, 2);

    // Edit search query while in List view -> stays in List view
    const searchInput = page.doc.body.querySelector('input[aria-label="Search jobs"]');
    assert.ok(searchInput);
    await page.act(() => {
      page.props(searchInput).onChange({ target: { value: "cloud" } });
    });
    assert.equal(tabs[1].getAttribute("aria-selected"), "true");
    assert.equal(page.doc.body.querySelector("table.tbl").querySelector("tbody").querySelectorAll("tr.trow").length, 1);

    // Switch to Timeline -> q=cloud stays active
    await page.act(() => { tabs[2].click(); });
    const tlCards = page.doc.body.querySelectorAll("a.tc");
    assert.equal(tlCards.length, 1);
    assert.match(tlCards[0].textContent, /Northwind Cloud/);
    assert.match(tlCards[0].textContent, /Submitted/);
  } finally {
    await page.unmount();
  }
});

test("List view renders sortable columns, real status/match data, and handles a long list of 65 jobs", async () => {
  const jobs = Array.from({ length: 65 }, (_, index) => {
    const n = String(index + 1).padStart(2, "0");
    return makeJob({
      id: `j_long_${n}`,
      company: `Company ${n}`,
      title: `Engineer ${String(65 - index).padStart(2, "0")}`,
      location: index % 2 === 0 ? "Houston, TX" : "Seattle, WA",
      remote: index % 3 === 0,
      score: index === 0 ? null : ((index % 5) + 1),
      scoreState: index === 0 ? "none" : "scored",
      stage: index % 4 === 0 ? "submitted" : "found",
      platform: index % 2 === 0 ? "greenhouse" : "lever",
    });
  });

  const page = await openJobs(jobs, "/jobs?view=list");
  try {
    const table = page.doc.body.querySelector("table.tbl");
    assert.ok(table);
    const headers = table.querySelector("thead").querySelectorAll("th");
    assert.equal(headers.length, 7);
    assert.deepEqual(
      headers.map((th) => th.textContent.trim()),
      ["Company", "Role", "Location", "Status", "Match", "Source", "Update"],
    );
    const tbody = table.querySelector("tbody");
    assert.equal(tbody.querySelectorAll("tr.trow").length, 65);
    assert.match(tbody.textContent, /Not scored/);

    // Sort by Company ascending then descending
    const companyBtn = headers[0].querySelector("button.thb");
    assert.ok(companyBtn);
    await page.act(() => { companyBtn.click(); });
    assert.equal(headers[0].getAttribute("aria-sort"), "ascending");
    assert.match(tbody.querySelector("tr.trow").querySelector("a.lnk").textContent, /Company 01/);

    await page.act(() => { companyBtn.click(); });
    assert.equal(headers[0].getAttribute("aria-sort"), "descending");
    assert.match(tbody.querySelector("tr.trow").querySelector("a.lnk").textContent, /Company 65/);

    // Sort by Match -> highest score first (100%)
    const matchBtn = headers[4].querySelector("button.thb");
    assert.ok(matchBtn);
    await page.act(() => { matchBtn.click(); });
    assert.equal(headers[4].getAttribute("aria-sort"), "descending");
    assert.match(tbody.querySelector("tr.trow").textContent, /100%/);
  } finally {
    await page.unmount();
  }
});

test("empty states render cleanly across Board, List and Timeline without inventing rows", async () => {
  const page = await openJobs([], "/jobs?view=list");
  try {
    const tbody = page.doc.body.querySelector("table.tbl").querySelector("tbody");
    assert.equal(tbody.querySelectorAll("tr.trow").length, 0);
    assert.match(tbody.querySelector(".empty").textContent, /No jobs yet/i);

    const tabs = jobsTabs(page);
    await page.act(() => { tabs[2].click(); });
    assert.equal(page.doc.body.querySelectorAll("section.tld").length, 0);
    assert.match(page.doc.body.querySelector('[role="tabpanel"]').textContent, /No submitted dates yet/i);
  } finally {
    await page.unmount();
  }
});

test("Timeline view only groups jobs with a real submittedAt date and never invents dates", async () => {
  const jobs = [
    makeJob({
      id: "j_no_date_1",
      company: "NoDateCo",
      title: "Found Role",
      stage: "found",
      foundAt: "2026-12-27T10:00:00.000Z",
      updatedAt: "2026-12-28T10:00:00.000Z",
      submittedAt: null,
    }),
    makeJob({
      id: "j_no_date_2",
      company: "NoDateTwo",
      title: "Ready Role",
      stage: "ready",
      submittedAt: null,
    }),
  ];

  const page = await openJobs(jobs, "/jobs?view=timeline");
  try {
    assert.equal(page.doc.body.querySelectorAll("section.tld").length, 0, "must not invent day columns when submittedAt is null");
    assert.equal(page.doc.body.querySelectorAll("a.tc").length, 0);
    const text = page.doc.body.querySelector('[role="tabpanel"]').textContent;
    assert.match(text, /No submitted dates yet/i);
    assert.match(text, /2 jobs have no recorded submission date/i);
  } finally {
    await page.unmount();
  }
});

test("Timeline view groups submitted jobs into chronological day columns with semantic lists and notes undated jobs", async () => {
  const jobs = [
    makeJob({
      id: "j_sub_later",
      company: "Beta Corp",
      title: "Staff Engineer",
      stage: "confirmed",
      outcome: "interview",
      submittedAt: "2026-12-28T18:30:00.000Z",
    }),
    makeJob({
      id: "j_sub_earlier",
      company: "Alpha Inc",
      title: "Backend Engineer",
      stage: "submitted",
      outcome: "pending",
      submittedAt: "2026-12-26T15:00:00.000Z",
    }),
    makeJob({
      id: "j_unsubmitted",
      company: "Gamma LLC",
      title: "Frontend Engineer",
      stage: "ready",
      submittedAt: null,
    }),
  ];

  const page = await openJobs(jobs, "/jobs?view=timeline");
  try {
    const dayCols = page.doc.body.querySelectorAll("section.tld");
    assert.equal(dayCols.length, 2, "expected one column per distinct submitted day");
    // Chronological: Dec 26 before Dec 28
    assert.match(dayCols[0].textContent, /Alpha Inc/);
    assert.match(dayCols[0].textContent, /Submitted/);
    assert.match(dayCols[1].textContent, /Beta Corp/);
    assert.match(dayCols[1].textContent, /Interview/);
    // Semantic list markup inside each day column
    const list = dayCols[0].querySelector("ul.cl");
    assert.ok(list, "expected semantic ul.cl inside timeline day column");
    const item = list.querySelector("li");
    assert.ok(item && item.querySelector("a.tc"), "expected li > a.tc inside timeline day column");
    // Unsubmitted job is NOT in any day column, and honest note appears
    assert.equal(page.doc.body.querySelectorAll("a.tc").length, 2);
    assert.match(page.doc.body.querySelector(".tl-note").textContent, /1 job without a submitted date/i);
  } finally {
    await page.unmount();
  }
});

test("the view comes from the address: list and timeline open their view, anything else opens the Board", async () => {
  const jobs = [makeJob({ id: "j_1", company: "Northwind", stage: "submitted", submittedAt: "2026-12-28T18:00:00.000Z" })];
  for (const [url, panel] of [
    ["/jobs", "jobs-panel-board"],
    ["/jobs?view=list", "jobs-panel-list"],
    ["/jobs?view=timeline", "jobs-panel-timeline"],
    ["/jobs?view=grid", "jobs-panel-board"],
  ]) {
    const page = await openJobs(jobs, url);
    try {
      assert.equal(page.doc.body.querySelector('[role="tabpanel"]').getAttribute("id"), panel, url);
      const selected = jobsTabs(page).filter((tab) => tab.getAttribute("aria-selected") === "true");
      assert.equal(selected.length, 1, url);
      assert.equal(selected[0].getAttribute("aria-controls"), panel, url);
      for (const tab of jobsTabs(page)) {
        if (tab.getAttribute("aria-selected") !== "true") assert.equal(tab.getAttribute("aria-controls"), null, url);
      }
    } finally {
      await page.unmount();
    }
  }
});

test("opening a job from List or Timeline keeps that view in the job link, and the back link returns to it", async () => {
  const jobs = [makeJob({ id: "j_open", company: "Northwind", stage: "submitted", submittedAt: "2026-12-28T18:00:00.000Z" })];
  const list = await openJobs(jobs, "/jobs?view=list&q=north");
  try {
    const href = list.doc.body.querySelector("table.tbl").querySelector("tbody").querySelector("a.lnk").getAttribute("href");
    assert.match(href, /^\/jobs\/j_open\?/);
    assert.match(href, /view=list/);
    assert.match(href, /q=north/);
  } finally {
    await list.unmount();
  }
  const timeline = await openJobs(jobs, "/jobs?view=timeline");
  try {
    const href = timeline.doc.body.querySelector("a.tc").getAttribute("href");
    assert.match(href, /^\/jobs\/j_open\?/);
    assert.match(href, /view=timeline/);
  } finally {
    await timeline.unmount();
  }
  for (const view of ["list", "timeline"]) {
    const job = await app.mount(`/jobs/j_open?view=${view}&hidden=1`);
    try {
      const back = job.doc.getElementById("toolbar").querySelectorAll("a").find((a) => a.textContent.trim() === "Jobs");
      assert.ok(back, "expected Jobs back link");
      const href = back.getAttribute("href");
      assert.match(href, new RegExp(`view=${view}`), href);
      assert.match(href, /hidden=1/, href);
    } finally {
      await job.unmount();
    }
  }
});

test("a search with no matches says so in List and Timeline", async () => {
  const jobs = [makeJob({ id: "j_1", company: "Northwind", stage: "submitted", submittedAt: "2026-12-28T18:00:00.000Z" })];
  const list = await openJobs(jobs, "/jobs?view=list&q=zzzz");
  try {
    const tbody = list.doc.body.querySelector("table.tbl").querySelector("tbody");
    assert.equal(tbody.querySelectorAll("tr.trow").length, 0);
    assert.match(tbody.textContent, /No jobs match your search\./);
  } finally {
    await list.unmount();
  }
  const timeline = await openJobs(jobs, "/jobs?view=timeline&q=zzzz");
  try {
    assert.equal(timeline.doc.body.querySelectorAll("a.tc").length, 0);
    assert.match(timeline.doc.body.querySelector('[role="tabpanel"]').textContent, /No jobs match your search\./);
  } finally {
    await timeline.unmount();
  }
});

function rowCompanies(page) {
  return page.doc.body
    .querySelector("table.tbl")
    .querySelector("tbody")
    .querySelectorAll("tr.trow")
    .map((row) => row.querySelector("a.lnk").querySelector("b").textContent.trim());
}

function headerButton(page, label) {
  return page.doc.body
    .querySelector("table.tbl")
    .querySelector("thead")
    .querySelectorAll("button.thb")
    .find((button) => button.textContent.trim() === label);
}

test("List sorts by Role, Location, Status and Source, ascending and descending", async () => {
  const jobs = [
    makeJob({ id: "j_a", company: "Alpha", title: "Manager", location: "Austin", stage: "submitted", platform: "lever" }),
    makeJob({ id: "j_b", company: "Beta", title: "Writer", location: "Miami", stage: "found", platform: "greenhouse" }),
    makeJob({ id: "j_c", company: "Gamma", title: "Analyst", location: "Zurich", stage: "ready", platform: "ashby" }),
  ];
  const page = await openJobs(jobs, "/jobs?view=list");
  const sorted = async (label) => {
    await page.act(() => { headerButton(page, label).click(); });
    return rowCompanies(page);
  };
  try {
    assert.deepEqual(await sorted("Role"), ["Gamma", "Alpha", "Beta"]);
    assert.deepEqual(await sorted("Role"), ["Beta", "Alpha", "Gamma"]);
    assert.deepEqual(await sorted("Location"), ["Alpha", "Beta", "Gamma"]);
    assert.deepEqual(await sorted("Location"), ["Gamma", "Beta", "Alpha"]);
    assert.deepEqual(await sorted("Status"), ["Beta", "Gamma", "Alpha"]);
    assert.deepEqual(await sorted("Status"), ["Alpha", "Gamma", "Beta"]);
    assert.deepEqual(await sorted("Source"), ["Gamma", "Beta", "Alpha"]);
    assert.deepEqual(await sorted("Source"), ["Alpha", "Beta", "Gamma"]);
  } finally {
    await page.unmount();
  }
});

test("each List company link is described by its row's Role cell", async () => {
  const page = await openJobs([makeJob({ id: "j_r", company: "Northwind", title: "Platform Engineer" })], "/jobs?view=list");
  try {
    const link = page.doc.body.querySelector("table.tbl").querySelector("tbody").querySelector("a.lnk");
    const describedBy = link.getAttribute("aria-describedby");
    assert.ok(describedBy, "expected aria-describedby");
    assert.equal(page.doc.getElementById(describedBy).textContent.trim(), "Platform Engineer");
  } finally {
    await page.unmount();
  }
});

test("an empty Board has one tab stop, on #cols, not on the panel as well", async () => {
  const page = await openJobs([], "/jobs");
  try {
    assert.equal(page.doc.getElementById("cols").getAttribute("tabindex"), "0");
    assert.equal(page.doc.body.querySelector('[role="tabpanel"]').getAttribute("tabindex"), null);
  } finally {
    await page.unmount();
  }
});

test("unscored jobs stay last when sorting by Match in either direction", async () => {
  const jobs = [
    makeJob({ id: "j_none", company: "NoScore", score: null }),
    makeJob({ id: "j_low", company: "LowScore", score: 1 }),
    makeJob({ id: "j_high", company: "HighScore", score: 5 }),
  ];
  const page = await openJobs(jobs, "/jobs?view=list");
  try {
    await page.act(() => { headerButton(page, "Match").click(); });
    assert.deepEqual(rowCompanies(page), ["HighScore", "LowScore", "NoScore"]);
    await page.act(() => { headerButton(page, "Match").click(); });
    assert.deepEqual(rowCompanies(page), ["LowScore", "HighScore", "NoScore"]);
  } finally {
    await page.unmount();
  }
});

test("the List keeps its sort when switching to another view and back", async () => {
  const jobs = [
    makeJob({ id: "j_a", company: "Alpha" }),
    makeJob({ id: "j_b", company: "Beta" }),
    makeJob({ id: "j_c", company: "Gamma" }),
  ];
  const page = await openJobs(jobs, "/jobs?view=list");
  try {
    await page.act(() => { headerButton(page, "Company").click(); });
    await page.act(() => { headerButton(page, "Company").click(); });
    assert.deepEqual(rowCompanies(page), ["Gamma", "Beta", "Alpha"]);
    const tabs = jobsTabs(page);
    await page.act(() => { tabs[0].click(); });
    await page.act(() => { tabs[1].click(); });
    assert.deepEqual(rowCompanies(page), ["Gamma", "Beta", "Alpha"]);
    const company = page.doc.body.querySelector("table.tbl").querySelector("thead").querySelectorAll("th")[0];
    assert.equal(company.getAttribute("aria-sort"), "descending");
  } finally {
    await page.unmount();
  }
});

test("found jobs that were not loaded are named in List and Timeline, as on the Board", async () => {
  const jobs = [makeJob({ id: "j_1", company: "Northwind" })];
  for (const view of ["list", "timeline"]) {
    const page = await app.mount(`/jobs?view=${view}`);
    await page.answer("/api/jobs", 200, { jobs, pull: { ...PULL, notShown: 12 }, scoring: SCORING, writing: { on: false } });
    try {
      const note = page.doc.body.querySelector(".board-notshown");
      assert.ok(note, `expected not-loaded notice in ${view}`);
      assert.match(note.textContent, /12 more matching jobs were not loaded\. Narrow your titles or locations\./);
    } finally {
      await page.unmount();
    }
  }
});

test("Timeline with every job hidden reuses the List explanation, and dates outside this year show the year", async () => {
  const hidden = [
    makeJob({ id: "j_s", company: "SavedCo", stage: "saved" }),
    makeJob({ id: "j_k", company: "SkippedCo", stage: "skipped" }),
  ];
  const page = await openJobs(hidden, "/jobs?view=timeline");
  try {
    assert.match(page.doc.body.querySelector('[role="tabpanel"]').textContent, /Turn on Saved, skipped, and failed/);
  } finally {
    await page.unmount();
  }
  const old = [
    makeJob({ id: "j_old", company: "OldCo", stage: "submitted", submittedAt: "2025-03-04T15:00:00.000Z", updatedAt: "2025-03-04T15:00:00.000Z" }),
  ];
  const timeline = await openJobs(old, "/jobs?view=timeline");
  try {
    assert.match(timeline.doc.body.querySelector("h2.tlhd").textContent, /2025/);
    assert.equal(timeline.doc.body.querySelector("ul.cl").getAttribute("role"), "list");
    const time = timeline.doc.body.querySelector("time");
    assert.equal(time.getAttribute("datetime") ?? time.getAttribute("dateTime"), "2025-03-04T15:00:00.000Z");
    // The chip already says Submitted, so the hidden prefix is left out.
    assert.doesNotMatch(time.textContent, /Submitted/);
    assert.match(timeline.doc.body.querySelector("ul.cl").textContent, /Submitted/);
  } finally {
    await timeline.unmount();
  }
  const list = await openJobs(old, "/jobs?view=list");
  try {
    assert.equal(list.doc.body.querySelector("table.tbl").getAttribute("aria-label"), "Jobs");
    assert.match(list.doc.body.querySelector("table.tbl").querySelector("tbody").textContent, /Updated Mar 4, 2025/);
  } finally {
    await list.unmount();
  }
});

test("an empty Board is a focusable region, and modifier keys do not move the view switch", async () => {
  const page = await openJobs([], "/jobs");
  try {
    const cols = page.doc.getElementById("cols");
    assert.equal(cols.getAttribute("tabindex"), "0");
    assert.equal(cols.getAttribute("role"), "region");
    assert.equal(cols.getAttribute("aria-label"), "Jobs board");
    const tabs = jobsTabs(page);
    await page.act(() => {
      page.props(tabs[0]).onKeyDown({ key: "ArrowRight", ctrlKey: true, preventDefault() {} });
    });
    assert.equal(tabs[0].getAttribute("aria-selected"), "true");
  } finally {
    await page.unmount();
  }
});
