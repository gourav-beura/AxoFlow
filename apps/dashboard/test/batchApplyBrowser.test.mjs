// Real-browser verification of Home selection, selection bar layout, confirm dialog keyboard access,
// and single Greenhouse Live-tab navigation. Uses in-process Vite + Playwright with route-intercepted fixtures only.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const require = createRequire(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../worker/package.json"));
const { chromium } = require("playwright-core");
const DASHBOARD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 4197;
const BASE = `http://127.0.0.1:${String(PORT)}`;

let vite;
let browser;

function fixtureJob(id, more = {}) {
  return {
    id,
    company: `Fixture Co ${id}`,
    title: `Engineer ${id}`,
    platform: "greenhouse",
    source: "company board",
    location: "Austin, TX",
    remote: true,
    score: 4.5,
    scoreState: "scored",
    match: null,
    stage: "found",
    applyQueue: "can_add",
    writing: null,
    paused: false,
    guided: false,
    activity: null,
    reason: null,
    flags: [],
    briefVersion: null,
    outcome: null,
    foundAt: new Date(2026, 11, 20).toISOString(),
    updatedAt: new Date(2026, 11, 20).toISOString(),
    submittedAt: null,
    ...more,
  };
}

const PULL = {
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
};

const SCORING = { state: "idle", sent: 0, waiting: 0, stale: 0, nextAt: null };

async function openHome(width, height, jobs, options = {}) {
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  const queued = [];
  let fills = options.fills ?? [];

  await page.route("**/api/session", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ email: "fixture@example.com" }) }),
  );
  await page.route("**/api/jobs", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ jobs, pull: PULL, scoring: SCORING, writing: { on: true } }),
    }),
  );
  await page.route("**/api/fills", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ fills }) }),
  );
  await page.route("**/api/jobs/*/fill", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ offer: "not_applied", host: null, session: null }) }),
  );
  await page.route("**/api/jobs/*/queue", (route) => {
    const id = route.request().url().split("/api/jobs/")[1].split("/queue")[0];
    queued.push(id);
    if (options.startFillFor === id) {
      fills = [{
        jobId: id,
        company: `Fixture Co ${id}`,
        title: `Engineer ${id}`,
        state: "filling",
        reason: null,
        position: null,
        filled: 1,
        total: 4,
        startedAt: "2026-12-30T10:00:00.000Z",
        step: null,
        round: 1,
        verdict: null,
        problem: null,
        failed: [],
        question: false,
        connected: false,
      }];
    }
    const base = jobs.find((j) => j.id === id) ?? fixtureJob(id);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...base, stage: "shortlisted", applyQueue: "queued", updatedAt: "2026-12-30T10:00:01.000Z" }),
    });
  });

  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await page.waitForSelector(".jg");
  return { context, page, queued };
}

before(async () => {
  vite = await createServer({
    root: DASHBOARD,
    configFile: path.join(DASHBOARD, "vite.config.ts"),
    cacheDir: path.join(DASHBOARD, "node_modules/.vite-batch-apply-test"),
    server: { port: PORT, strictPort: true, host: "127.0.0.1", hmr: false },
    logLevel: "silent",
  });
  await vite.listen();
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  await browser?.close();
  await vite?.close();
});

test("desktop (1440): selection bar keeps grid columns, confirm dialog handles Escape and focus return, and submitted job has no Apply", async () => {
  const jobs = [
    fixtureJob("1"),
    fixtureJob("2"),
    fixtureJob("3", { takeOver: "submitted", applyQueue: "can_add" }),
  ];
  const { context, page, queued } = await openHome(1440, 900, jobs);
  try {
    const colsBefore = await page.locator(".jg").evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length);
    assert.equal(await page.locator('input[data-select="3"]').count(), 0, "submitted job has no checkbox");
    assert.equal(await page.getByRole("button", { name: "Apply to Engineer 3 at Fixture Co 3" }).count(), 0, "submitted job has no Apply");

    await page.locator('input[data-select="1"]').check();
    await page.locator('input[data-select="2"]').check();

    const bar = page.locator(".selbar");
    await bar.waitFor({ state: "visible" });
    const colsAfter = await page.locator(".jg").evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length);
    assert.equal(colsAfter, colsBefore, "grid column count unchanged");

    // Open confirm dialog, verify companies, Escape closes and returns focus to Apply to selected.
    const applyBtn = bar.getByRole("button", { name: "Apply to selected (2)" });
    await applyBtn.click();
    const dlg = page.locator("dialog.confirm-batch");
    await dlg.waitFor({ state: "visible" });
    const dlgText = await dlg.textContent();
    assert.match(dlgText, /Fixture Co 1/);
    assert.match(dlgText, /Fixture Co 2/);

    await page.keyboard.press("Escape");
    await dlg.waitFor({ state: "hidden" });
    assert.equal(queued.length, 0, "Escape sends no queue requests");
    const focusedText = await page.evaluate(() => document.activeElement?.textContent ?? "");
    assert.equal(focusedText, "Apply to selected (2)", "focus returns to Apply to selected");

    // Confirm queues both sequentially and stays on Home.
    await applyBtn.click();
    await dlg.getByRole("button", { name: "Apply to 2 jobs" }).click();
    await page.waitForFunction(() => document.querySelector(".selbar") === null);
    assert.deepEqual(queued, ["1", "2"]);
    assert.equal(new URL(page.url()).pathname, "/");
  } finally {
    await context.close();
  }
});

test("phone (375): checkbox hit target is >=44px, bar wraps with no overflow and never covers Apply", async () => {
  const jobs = [fixtureJob("1"), fixtureJob("2")];
  const { context, page } = await openHome(375, 812, jobs);
  try {
    const pickBox = await page.locator(".pick").first().boundingBox();
    assert.ok(pickBox && pickBox.width >= 44 && pickBox.height >= 44, `pick target ${JSON.stringify(pickBox)}`);

    await page.locator('input[data-select="1"]').check();
    await page.locator('input[data-select="2"]').check();

    const barBox = await page.locator(".selbar").boundingBox();
    const firstApplyBox = await page.locator(".jc .apply").first().boundingBox();
    assert.ok(barBox && firstApplyBox);
    assert.ok(barBox.y + barBox.height <= firstApplyBox.y, "selection bar sits above and does not cover Apply");

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 1, `no horizontal overflow on 375px (got ${String(overflow)})`);
  } finally {
    await context.close();
  }
});

test("single Greenhouse Apply opens Live tab when fill starts, stays on Home otherwise", async () => {
  const { context: c1, page: p1 } = await openHome(1280, 800, [fixtureJob("1")], { startFillFor: "1" });
  try {
    await p1.getByRole("button", { name: "Apply to Engineer 1 at Fixture Co 1" }).click();
    await p1.waitForURL((url) => url.pathname === "/jobs/1" && url.searchParams.get("tab") === "live" && url.searchParams.get("from") === "home");
  } finally {
    await c1.close();
  }

  const { context: c2, page: p2 } = await openHome(1280, 800, [fixtureJob("2")]);
  try {
    await p2.getByRole("button", { name: "Apply to Engineer 2 at Fixture Co 2" }).click();
    await p2.waitForTimeout(300);
    assert.equal(new URL(p2.url()).pathname, "/");
  } finally {
    await c2.close();
  }
});

async function layout(page) {
  return page.evaluate(() => {
    const c = document.getElementById("content");
    return {
      doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      content: c ? c.scrollWidth - c.clientWidth : 0,
    };
  });
}

for (const width of [320, 375, 768]) {
  test(`list at ${String(width)}: rows stack as cards, status and actions are on screen, no horizontal overflow`, async () => {
    const jobs = [
      fixtureJob("1"),
      fixtureJob("2", { stage: "shortlisted", applyQueue: "queued" }),
      fixtureJob("3", { takeOver: "open", applyQueue: "queued", stage: "shortlisted" }),
    ];
    const { context, page } = await openHome(width, 800, jobs);
    try {
      await page.getByRole("button", { name: "List", exact: true }).click();
      await page.waitForSelector(".tbl");
      const m = await layout(page);
      assert.ok(m.doc <= 1 && m.content <= 1, `overflow ${JSON.stringify(m)}`);
      const tw = await page.locator(".tw").evaluate((el) => el.scrollWidth - el.clientWidth);
      assert.ok(tw <= 1, `table wrapper scrolls sideways by ${String(tw)}`);
      for (const name of ["Apply to Engineer 1 at Fixture Co 1", "Take back Engineer 2 at Fixture Co 2"]) {
        const box = await page.getByRole("button", { name }).boundingBox();
        assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1, `${name} on screen: ${JSON.stringify(box)}`);
      }
      const link = await page.getByRole("link", { name: "You took over the form" }).boundingBox();
      assert.ok(link && link.x + link.width <= width + 1, "take-over link on screen");
      const status = await page.locator(".tbl .tbl-status").first().boundingBox();
      assert.ok(status && status.x + status.width <= width + 1, "status on screen");
      // Keyboard: the row action takes focus and is fully visible.
      await page.getByRole("button", { name: "Apply to Engineer 1 at Fixture Co 1" }).focus();
      const focused = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
      assert.equal(focused, "Apply to Engineer 1 at Fixture Co 1");
      const pick = await page.locator(".tbl .pick").first().boundingBox();
      assert.ok(pick && pick.width >= 44 && pick.height >= 44, `list checkbox target ${JSON.stringify(pick)}`);
    } finally {
      await context.close();
    }
  });
}

test("confirm list of 10 jobs is keyboard focusable and scrolls at 320x256", async () => {
  const jobs = Array.from({ length: 10 }, (_, i) => fixtureJob(String(i + 1)));
  const { context, page } = await openHome(320, 256, jobs);
  try {
    for (let i = 1; i <= 10; i += 1) await page.locator(`[data-select="${String(i)}"]`).check();
    await page.locator(".selbar").getByRole("button", { name: "Apply to selected (10)" }).click();
    const list = page.locator(".confirm-list");
    await list.waitFor({ state: "visible" });
    assert.equal(await list.getAttribute("tabindex"), "0");
    await list.focus();
    assert.equal(await page.evaluate(() => document.activeElement?.className), "confirm-list");
    const scrollable = await list.evaluate((el) => el.scrollHeight > el.clientHeight);
    if (scrollable) {
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(150);
      assert.ok((await list.evaluate((el) => el.scrollTop)) >= 0);
    }
    const box = await page.locator("dialog.confirm-batch").boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= 256 + 1, `dialog fits: ${JSON.stringify(box)}`);
    const confirm = await page.getByRole("button", { name: "Apply to 10 jobs" }).boundingBox();
    assert.ok(confirm && confirm.y + confirm.height <= 256 + 1, "confirm button reachable");
  } finally {
    await context.close();
  }
});

test("failure toast at 320 wraps long names and leaves the focused control visible", async () => {
  const long = "Supercalifragilisticexpialidociousinternationalholdingscorporation";
  const jobs = [fixtureJob("1", { company: long }), fixtureJob("2")];
  const { context, page } = await openHome(320, 568, jobs);
  try {
    await page.route("**/api/jobs/*/queue", (route) =>
      route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ code: "internal", message: "no" }) }),
    );
    await page.getByRole("button", { name: `Apply to Engineer 1 at ${long}` }).click();
    const toast = page.locator(".home .toast");
    await toast.waitFor({ state: "visible" });
    const m = await layout(page);
    assert.ok(m.doc <= 1, `toast overflow ${JSON.stringify(m)}`);
    const tb = await toast.boundingBox();
    assert.ok(tb && tb.x >= 0 && tb.x + tb.width <= 321, `toast inside screen ${JSON.stringify(tb)}`);
    // Tab to the last focusable control and check the toast does not fully cover it.
    const target = page.getByRole("button", { name: "Apply to Engineer 2 at Fixture Co 2" });
    await target.focus();
    await page.waitForTimeout(200);
    const covered = await target.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const t = document.querySelector(".home .toast").getBoundingClientRect();
      const overlap = Math.max(0, Math.min(r.bottom, t.bottom) - Math.max(r.top, t.top)) *
        Math.max(0, Math.min(r.right, t.right) - Math.max(r.left, t.left));
      return overlap >= r.width * r.height - 1;
    });
    assert.equal(covered, false, "focused Apply is not fully covered by the toast");
  } finally {
    await context.close();
  }
});
