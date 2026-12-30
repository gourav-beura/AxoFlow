// A multi-day Jobs timeline keeps each day column as tall as its cards, so wrapped rows never overlap.
// Renders the real dashboard in Chromium at 390, 768 and 1440 px with a browser-only fixture of 75 jobs over 12 days.
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createRequire } from "node:module";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../worker/package.json"));
const { chromium } = require("playwright-core");
const DASHBOARD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 4193;
const BASE = `http://127.0.0.1:${String(PORT)}`;

let vite;
let browser;

function fixtureJob(i, day) {
  const submitted = day === null ? null : new Date(2026, 11, day, 9 + (i % 8), (i * 7) % 60).toISOString();
  return {
    id: `fx_${String(i)}`,
    company: `Fixture Co ${String(i)}`,
    title: "Backend Engineer",
    platform: "greenhouse",
    source: "company board",
    location: "Austin, TX",
    remote: false,
    score: 4,
    scoreState: "scored",
    match: null,
    stage: submitted === null ? "found" : "submitted",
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
    submittedAt: submitted,
  };
}

const JOBS = [
  ...Array.from({ length: 72 }, (_, i) => fixtureJob(i, 10 + (i % 12))),
  fixtureJob(72, null),
  fixtureJob(73, null),
  fixtureJob(74, null),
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
  // A separate dependency cache, so another Vite server in the same test run cannot re-optimize the shared cache
  // and leave this page with "504 Outdated Optimize Dep".
  vite = await createServer({
    configFile: path.join(DASHBOARD, "vite.config.ts"),
    root: DASHBOARD,
    cacheDir: path.join(DASHBOARD, "node_modules/.vite-board-timeline"),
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

for (const width of [390, 768, 1440]) {
  test(`a timeline of 75 jobs over 12 days has no overlapping day columns at ${String(width)}px`, async () => {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    try {
      const page = await context.newPage();
      await page.route("**/api/session", (route) =>
        route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ email: "fixture@example.com" }) }),
      );
      await page.route("**/api/jobs", (route) =>
        route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(PAYLOAD) }),
      );
      await page.route("**/api/events", (route) => route.abort());
      await page.goto(`${BASE}/jobs?view=timeline`, { waitUntil: "networkidle" });
      await page.waitForSelector("section.tld");
      const result = await page.evaluate(() => {
        const days = [...document.querySelectorAll("section.tld")].map((day) => day.getBoundingClientRect());
        let overlaps = 0;
        for (let i = 0; i < days.length; i += 1) {
          for (let j = i + 1; j < days.length; j += 1) {
            const a = days[i];
            const b = days[j];
            const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (x > 1 && y > 1) overlaps += 1;
          }
        }
        let spill = 0;
        for (const day of document.querySelectorAll("section.tld")) {
          const box = day.getBoundingClientRect();
          for (const card of day.querySelectorAll("a.tc")) {
            if (card.getBoundingClientRect().bottom > box.bottom + 1) spill += 1;
          }
        }
        return { days: days.length, cards: document.querySelectorAll("a.tc").length, overlaps, spill };
      });
      assert.equal(result.days, 12);
      assert.equal(result.cards, 72);
      assert.equal(result.overlaps, 0, "day columns overlap");
      assert.equal(result.spill, 0, "a card spills out of its day column");
    } finally {
      await context.close();
    }
  });
}
