// Keyboard checks in Chromium for the Jobs list and the view switch.
// 1. Shift+Tab through a list of about 60 jobs must never leave the focused job link under the sticky header.
// 2. Resizing across 900px must keep the focus on the selected view tab.
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createRequire } from "node:module";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../worker/package.json"));
const { chromium } = require("playwright-core");
const DASHBOARD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 4194;
const BASE = `http://127.0.0.1:${String(PORT)}`;

let vite;
let browser;

function fixtureJob(i) {
  return {
    id: `fx_${String(i)}`,
    company: i % 5 === 0 ? "Northwind" : `Fixture Co ${String(i)}`,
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
  };
}

const JOBS = Array.from({ length: 60 }, (_, i) => fixtureJob(i));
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

async function openJobs(width, height, view) {
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  await page.route("**/api/session", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ email: "fixture@example.com" }) }),
  );
  await page.route("**/api/jobs", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(PAYLOAD) }),
  );
  await page.route("**/api/events", (route) => route.abort());
  await page.goto(`${BASE}/jobs?view=${view}`, { waitUntil: "networkidle" });
  return { context, page };
}

before(async () => {
  // A separate dependency cache, so another Vite server in the same test run cannot re-optimize the shared cache
  // and leave this page with "504 Outdated Optimize Dep".
  vite = await createServer({
    configFile: path.join(DASHBOARD, "vite.config.ts"),
    root: DASHBOARD,
    cacheDir: path.join(DASHBOARD, "node_modules/.vite-board-keyboard"),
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

for (const width of [1440, 390]) {
  test(`Shift+Tab through a list of 60 jobs never leaves a focused link under the sticky header at ${String(width)}px`, async () => {
    const { context, page } = await openJobs(width, 800, "list");
    try {
      await page.waitForSelector("table.board-tbl tbody a.lnk");
      const links = await page.locator("table.board-tbl tbody a.lnk").count();
      assert.equal(links, 60);
      await page.evaluate(() => {
        const scroller = document.getElementById("content");
        scroller.scrollTop = scroller.scrollHeight;
      });
      const last = page.locator("table.board-tbl tbody a.lnk").last();
      await last.focus();
      const hidden = [];
      let seen = 0;
      for (let step = 0; step < 80; step += 1) {
        const state = await page.evaluate(() => {
          const active = document.activeElement;
          if (!(active instanceof HTMLElement) || !active.matches("table.board-tbl tbody a.lnk")) return null;
          const header = document.querySelector("table.board-tbl th");
          const link = active.getBoundingClientRect();
          const head = header.getBoundingClientRect();
          const overlap = Math.min(link.bottom, head.bottom) - Math.max(link.top, head.top);
          return { id: active.getAttribute("data-job"), overlap, top: link.top, headerBottom: head.bottom };
        });
        if (state === null) break;
        seen += 1;
        if (state.overlap > 0.5) hidden.push(state);
        await page.keyboard.press("Shift+Tab");
      }
      assert.ok(seen >= 50, `expected to visit the job links, visited ${String(seen)}`);
      assert.equal(hidden.length, 0, `focused links under the sticky header: ${JSON.stringify(hidden)}`);
    } finally {
      await context.close();
    }
  });
}

test("resizing across 900px keeps the focus on the selected Jobs view tab", async () => {
  const { context, page } = await openJobs(1200, 800, "list");
  try {
    const tab = page.locator('[role="tablist"][aria-label="Jobs view"] [role="tab"][aria-selected="true"]');
    await tab.focus();
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("role")), "tab");
    await page.setViewportSize({ width: 800, height: 800 });
    await page.waitForTimeout(300);
    const narrow = await page.evaluate(() => {
      const active = document.activeElement;
      return {
        role: active?.getAttribute("role") ?? null,
        selected: active?.getAttribute("aria-selected") ?? null,
        label: active?.textContent?.trim() ?? null,
        lists: document.querySelectorAll('[role="tablist"][aria-label="Jobs view"]').length,
      };
    });
    assert.equal(narrow.lists, 1);
    assert.equal(narrow.role, "tab", `focus after narrowing: ${JSON.stringify(narrow)}`);
    assert.equal(narrow.selected, "true");
    assert.equal(narrow.label, "List");

    await page.setViewportSize({ width: 1200, height: 800 });
    await page.waitForTimeout(300);
    const wide = await page.evaluate(() => {
      const active = document.activeElement;
      return {
        role: active?.getAttribute("role") ?? null,
        selected: active?.getAttribute("aria-selected") ?? null,
        label: active?.textContent?.trim() ?? null,
      };
    });
    assert.equal(wide.role, "tab", `focus after widening: ${JSON.stringify(wide)}`);
    assert.equal(wide.selected, "true");
    assert.equal(wide.label, "List");
  } finally {
    await context.close();
  }
});
