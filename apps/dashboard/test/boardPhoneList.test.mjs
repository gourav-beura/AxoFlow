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
