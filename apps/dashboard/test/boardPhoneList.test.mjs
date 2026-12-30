// The Jobs list on a phone reflows into stacked cards: every field stays visible and the page does not scroll sideways.
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createRequire } from "node:module";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../worker/package.json"));
const { chromium } = require("playwright-core");
const DASHBOARD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 4215;
const BASE = `http://127.0.0.1:${String(PORT)}`;

let vite;
let browser;

function fixtureJob(i, company, more = {}) {
  return {
    id: `fx_${String(i)}`,
    company,
    title: "Backend Engineer",
    platform: "greenhouse",
    source: "company board",
    location: "Austin, TX",
    remote: false,
    score: 4,
    scoreState: "scored",
    match: null,
    stage: "submitted",
    applyQueue: "not_offered",
    writing: null,
    paused: false,
    guided: false,
    activity: null,
    reason: null,
    flags: [],
    briefVersion: null,
    outcome: "pending",
    foundAt: new Date(2026, 11, 1).toISOString(),
    updatedAt: new Date(2026, 11, 20).toISOString(),
    submittedAt: new Date(2026, 11, 12, 9).toISOString(),
    ...more,
  };
}

const LONG = "FixtureVeryLongUnbrokenCompanyNameWithoutAnySpacesAtAllForWrapping";
const JOBS = [
  fixtureJob(0, "Northwind"),
  fixtureJob(1, LONG),
  fixtureJob(2, "Remote Co", { location: "Remote", remote: true }),
  ...Array.from({ length: 8 }, (_, i) => fixtureJob(i + 3, `Fixture Co ${String(i)}`)),
];

const PAYLOAD = {
  jobs: JOBS,
  pull: {
    on: true,
    titlesSaved: true,
    searched: true,
    running: null,
    lastFinished: null,
    againAt: null,
    nextAt: "2026-12-30T10:00:00.000Z",
    leftOutByLocation: 0,
    leftOutByOther: 0,
    notShown: 0,
  },
  scoring: { state: "idle", sent: 0, waiting: 0, stale: 0, nextAt: null },
  writing: { on: false },
};

before(async () => {
  vite = await createServer({
    configFile: path.join(DASHBOARD, "vite.config.ts"),
    root: DASHBOARD,
    cacheDir: path.join(DASHBOARD, "node_modules/.vite-board-phone"),
    logLevel: "error",
    server: { host: "127.0.0.1", port: PORT, strictPort: true, hmr: false },
  });
  await vite.listen();
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  await browser?.close();
  await vite?.close();
});

for (const width of [320, 375]) {
  test(`the phone list shows every field and does not overflow sideways at ${String(width)}px`, async () => {
    const context = await browser.newContext({ viewport: { width, height: 812 } });
    try {
      const page = await context.newPage();
      await page.route("**/api/session", (route) =>
        route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ email: "fixture@example.com" }) }),
      );
      await page.route("**/api/jobs", (route) =>
        route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(PAYLOAD) }),
      );
      await page.route("**/api/events", (route) => route.abort());
      await page.goto(`${BASE}/jobs?view=list`, { waitUntil: "networkidle" });
      await page.waitForSelector("table.board-tbl tbody a.lnk");
      const result = await page.evaluate(() => {
        const viewport = window.innerWidth;
        const docOverflow = document.documentElement.scrollWidth - viewport;
        const content = document.getElementById("content");
        const contentOverflow = content === null ? 0 : content.scrollWidth - content.clientWidth;
        const wrap = document.querySelector(".board-tw");
        const wrapOverflow = wrap === null ? 0 : wrap.scrollWidth - wrap.clientWidth;
        const fields = [".jl-company", ".jl-role", ".jl-loc", ".jl-status", ".jl-match", ".jl-source", ".jl-update"];
        const hidden = [];
        const rows = [...document.querySelectorAll("table.board-tbl tbody tr.trow")];
        for (const row of rows) {
          for (const sel of fields) {
            const cell = row.querySelector(sel);
            if (cell === null) {
              hidden.push({ sel, reason: "missing" });
              continue;
            }
            const box = cell.getBoundingClientRect();
            const style = getComputedStyle(cell);
            if (style.display === "none" || style.visibility === "hidden" || box.width < 1 || box.height < 1) {
              hidden.push({ sel, reason: "not visible" });
            } else if (box.left < -1 || box.right > viewport + 1) {
              hidden.push({ sel, reason: "clipped", left: box.left, right: box.right, viewport });
            }
          }
        }
        const long = [...document.querySelectorAll(".jl-company b")].find((el) => (el.textContent ?? "").includes("FixtureVeryLong"));
        const longBox = long?.getBoundingClientRect();
        const sorts = [...document.querySelectorAll("table.board-tbl thead button.thb")].map((button) => {
          const box = button.getBoundingClientRect();
          return { label: button.textContent?.trim(), visible: box.width > 0 && box.height > 0 && box.left >= -1 && box.right <= viewport + 1 };
        });
        const tableRole = document.querySelector("table.board-tbl")?.getAttribute("role");
        const described = document.querySelector("table.board-tbl tbody a.lnk")?.getAttribute("aria-describedby");
        return {
          rows: rows.length,
          docOverflow,
          contentOverflow,
          wrapOverflow,
          hidden,
          longRight: longBox?.right ?? null,
          longText: long?.textContent ?? null,
          sorts,
          tableRole,
          described,
        };
      });
      assert.equal(result.rows, JOBS.length);
      assert.ok(result.docOverflow <= 1, `document overflows by ${String(result.docOverflow)}`);
      assert.ok(result.contentOverflow <= 1, `content overflows by ${String(result.contentOverflow)}`);
      assert.ok(result.wrapOverflow <= 1, `table wrapper overflows by ${String(result.wrapOverflow)}`);
      assert.deepEqual(result.hidden, []);
      assert.ok(result.longRight !== null && result.longRight <= width + 1, `long company extends to ${String(result.longRight)}`);
      assert.equal(result.longText, LONG);
      assert.equal(result.sorts.length, 6);
      assert.ok(result.sorts.every((sort) => sort.visible), `sort controls: ${JSON.stringify(result.sorts)}`);
      assert.equal(result.tableRole, "table");
      assert.ok(result.described);
    } finally {
      await context.close();
    }
  });
}

test("a remote job shows Remote once", async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    await page.route("**/api/session", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ email: "fixture@example.com" }) }),
    );
    await page.route("**/api/jobs", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(PAYLOAD) }),
    );
    await page.route("**/api/events", (route) => route.abort());
    await page.goto(`${BASE}/jobs?view=list`, { waitUntil: "networkidle" });
    await page.waitForSelector("table.board-tbl tbody tr.trow");
    const remote = await page.evaluate(() => {
      const row = [...document.querySelectorAll("table.board-tbl tbody tr.trow")].find((item) =>
        (item.textContent ?? "").includes("Remote Co"),
      );
      const cell = row?.querySelector(".jl-loc");
      const text = cell?.textContent ?? "";
      return { text, count: text.split("Remote").length - 1 };
    });
    assert.equal(remote.count, 1, `location cell: ${remote.text}`);
  } finally {
    await context.close();
  }
});

async function openFixture(width, jobs, view = "list") {
  const context = await browser.newContext({ viewport: { width, height: 812 } });
  const page = await context.newPage();
  await page.route("**/api/session", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ email: "fixture@example.com" }) }),
  );
  await page.route("**/api/jobs", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...PAYLOAD, jobs }) }),
  );
  await page.route("**/api/events", (route) => route.abort());
  await page.goto(`${BASE}/jobs?view=${view}`, { waitUntil: "networkidle" });
  return { context, page };
}

test("the 320px list keeps readable, separate columns with long activity and WCAG text spacing", async () => {
  const activity = "interview invite confirmed by email";
  const jobs = [
    fixtureJob(100, "Nimbus Logistics", { activity, guided: true }),
    fixtureJob(101, "Other Co", { activity: "x".repeat(90), stage: "submitting", score: null }),
    fixtureJob(102, "Separate Co", { activity: "waiting for the recruiter to confirm the second interview slot" }),
    ...JOBS,
  ];
  const { context, page } = await openFixture(320, jobs);
  try {
    await page.waitForSelector("table.board-tbl tbody a.lnk");
    await page.addStyleTag({
      content: `
        * {
          line-height: 1.5 !important;
          letter-spacing: 0.12em !important;
          word-spacing: 0.16em !important;
        }
        p { margin-bottom: 2em !important; }
      `,
    });
    const result = await page.evaluate(() => {
      const rows = [...document.querySelectorAll("table.board-tbl tbody tr.trow")];
      const problems = [];
      for (const row of rows) {
        const tracks = getComputedStyle(row).gridTemplateColumns.split(" ").map((value) => parseFloat(value));
        for (const track of tracks) if (!(track >= 80)) problems.push(`column width ${String(track)}`);
        const cells = [...row.querySelectorAll("td")];
        const boxes = cells.map((cell) => ({ cell: cell.className, box: cell.getBoundingClientRect() }));
        for (const { cell, box } of boxes) {
          if (box.width < 80) problems.push(`${cell} width ${String(box.width)}`);
          if (box.left < -1 || box.right > window.innerWidth + 1) problems.push(`${cell} outside viewport`);
        }
        for (let i = 0; i < boxes.length; i += 1) {
          for (let j = i + 1; j < boxes.length; j += 1) {
            const a = boxes[i].box;
            const b = boxes[j].box;
            const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (w > 1 && h > 1) problems.push(`${boxes[i].cell} overlaps ${boxes[j].cell}`);
          }
        }
        for (const cell of cells) {
          if (cell.scrollWidth > cell.clientWidth + 1) problems.push(`${cell.className} content overflows by ${String(cell.scrollWidth - cell.clientWidth)}`);
        }
      }
      const link = document.querySelector('a.lnk[data-job="fx_100"]');
      const row = link.closest("tr");
      const wrap = document.querySelector(".board-tw");
      const content = document.getElementById("content");
      const label = document.querySelector(".jl-sort-label");
      const updateHead = document.querySelector(".jl-update-head");
      const sorts = [...document.querySelectorAll("table.board-tbl thead .thb")].map((button) => {
        const box = button.getBoundingClientRect();
        const style = getComputedStyle(button);
        return {
          text: button.textContent.trim(),
          width: box.width,
          height: box.height,
          headWidth: button.parentElement.getBoundingClientRect().width,
          marginLeft: style.marginLeft,
          marginRight: style.marginRight,
          left: box.left,
          right: box.right,
        };
      });
      return {
        problems,
        docOverflow: document.documentElement.scrollWidth - window.innerWidth,
        contentOverflow: content.scrollWidth - content.clientWidth,
        wrapOverflow: wrap.scrollWidth - wrap.clientWidth,
        status: row.querySelector(".jl-status").textContent.trim(),
        update: row.querySelector(".jl-update").textContent.trim(),
        label: label?.textContent ?? null,
        labelVisible: label !== null && label.getBoundingClientRect().height > 0,
        updateHeadWidth: updateHead.getBoundingClientRect().width,
        updateHeadDisplay: getComputedStyle(updateHead).display,
        updateHeadText: updateHead.textContent,
        sorts,
      };
    });
    assert.deepEqual(result.problems, []);
    assert.ok(result.docOverflow <= 1, `document overflows by ${String(result.docOverflow)}`);
    assert.ok(result.contentOverflow <= 1, `content overflows by ${String(result.contentOverflow)}`);
    assert.ok(result.wrapOverflow <= 1, `table wrapper overflows by ${String(result.wrapOverflow)}`);
    assert.equal(result.status, activity);
    assert.match(result.update, /^Updated Dec 20/);
    assert.equal(result.label, "Sort by");
    assert.ok(result.labelVisible);
    assert.ok(result.updateHeadWidth <= 1);
    assert.notEqual(result.updateHeadDisplay, "none");
    assert.equal(result.updateHeadText, "Update");
    for (const sort of result.sorts) {
      assert.ok(sort.width >= 44 && sort.height >= 44, JSON.stringify(sort));
      assert.equal(sort.marginLeft, "0px");
      assert.equal(sort.marginRight, "0px");
      assert.ok(Math.abs(sort.headWidth - sort.width) <= 1, JSON.stringify(sort));
      assert.ok(sort.left >= -1 && sort.right <= 321, JSON.stringify(sort));
    }
    await page.locator("table.board-tbl thead .thb", { hasText: "Company" }).click();
    assert.equal(await page.locator("table.board-tbl thead th").nth(0).getAttribute("aria-sort"), "ascending");
  } finally {
    await context.close();
  }
});

test("a location containing the word Remote does not add another Remote chip", async () => {
  const jobs = [
    fixtureJob(200, "Europe Co", { location: "Remote, Europe", remote: true }),
    fixtureJob(201, "Berlin Co", { location: "Berlin", remote: true }),
    fixtureJob(202, "Sensor Co", { location: "Remotely controlled site", remote: true }),
  ];
  const { context, page } = await openFixture(1440, jobs);
  try {
    await page.waitForSelector("table.board-tbl tbody a.lnk");
    const cells = await page.evaluate(() =>
      Object.fromEntries(
        [200, 201, 202].map((i) => {
          const cell = document.querySelector(`a.lnk[data-job="fx_${String(i)}"]`).closest("tr").querySelector(".jl-loc");
          return [i, { text: cell.textContent.trim(), chips: cell.querySelectorAll(".chip").length }];
        }),
      ),
    );
    assert.deepEqual(cells[200], { text: "Remote, Europe", chips: 0 });
    assert.equal(cells[201].chips, 1);
    assert.equal(cells[202].chips, 1);
  } finally {
    await context.close();
  }
});

test("Go to latest shows the whole latest day and its focus ring without scrolling the page", async () => {
  const jobs = Array.from({ length: 6 }, (_, i) =>
    fixtureJob(300 + i, `Day Co ${String(i)}`, { submittedAt: new Date(2026, 11, 10 + i, 9).toISOString() }),
  );
  const { context, page } = await openFixture(375, jobs, "timeline");
  try {
    await page.waitForSelector("button.tl-latest");
    const before = await page.evaluate(() => ({ content: document.getElementById("content").scrollTop, window: window.scrollY }));
    await page.locator("button.tl-latest").focus();
    await page.keyboard.press("Enter");
    const result = await page.evaluate(() => {
      const heading = document.activeElement;
      const section = heading.closest("section");
      const container = document.querySelector(".tlw").getBoundingClientRect();
      const head = heading.getBoundingClientRect();
      const day = section?.getBoundingClientRect();
      return {
        isHeading: heading.matches("h2.tlhd"),
        last: section === document.querySelector("section.tld:last-of-type"),
        scrolled: document.querySelector(".tlw").scrollTop,
        // At the end of the timeline the last day may not reach the top; what matters is that the heading is not clipped.
        ringTop: head.top - 4,
        containerTop: container.top,
        dayTop: day?.top ?? null,
        headBottom: head.bottom,
        containerBottom: container.bottom,
        content: document.getElementById("content").scrollTop,
        window: window.scrollY,
      };
    });
    assert.ok(result.isHeading && result.last, JSON.stringify(result));
    assert.ok(result.scrolled > 0, JSON.stringify(result));
    assert.ok(result.ringTop >= result.containerTop - 0.5, JSON.stringify(result));
    assert.ok(result.headBottom <= result.containerBottom + 0.5, JSON.stringify(result));
    assert.equal(result.content, before.content);
    assert.equal(result.window, before.window);
  } finally {
    await context.close();
  }
});
