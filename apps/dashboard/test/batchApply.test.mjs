// Home selection, list actions, batch apply and single Greenhouse Live-tab navigation (batch-apply job 2).
// Every job here is invented.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import applicationFound from "../../../packages/api/samples/application-found.json" with { type: "json" };
import jobsSample from "../../../packages/api/samples/jobs.json" with { type: "json" };
import { createApp } from "./render.mjs";

let app;
let samples;
before(async () => {
  app = await createApp();
  samples = await createApp({ VITE_AXOFLOW_DATA: "samples" });
});
after(async () => {
  await samples.close();
  await app.close();
});

const job = (id, more = {}) => ({
  ...jobsSample.jobs[0],
  id,
  company: `Co ${id}`,
  title: `Role ${id}`,
  platform: "greenhouse",
  stage: "found",
  applyQueue: "can_add",
  takeOver: undefined,
  writing: null,
  score: 4,
  updatedAt: "2026-12-20T12:00:00.000Z",
  ...more,
});

const queued = (id, more = {}) =>
  job(id, { stage: "shortlisted", applyQueue: "queued", updatedAt: "2026-12-21T12:00:00.000Z", ...more });

const fillRow = (jobId, state) => ({
  jobId,
  company: `Co ${jobId}`,
  title: `Role ${jobId}`,
  state,
  reason: null,
  position: state === "waiting" ? 6 : null,
  filled: 1,
  total: 4,
  startedAt: "2026-12-26T12:00:00.000Z",
  step: null,
  round: 1,
  verdict: null,
  problem: null,
  failed: [],
  question: false,
  connected: false,
});

const list = (jobs) => ({ ...jobsSample, jobs });

async function open(jobs, url = "/") {
  const page = await app.mount(url);
  await page.answer("/api/jobs", 200, list(jobs));
  return page;
}

const content = (page) => page.doc.getElementById("content").textContent;
const checkboxes = (page) => page.doc.body.querySelectorAll("input[data-select]");
const checkboxFor = (page, id) => page.doc.body.querySelector(`input[data-select="${id}"]`);
const selbar = (page) => page.doc.body.querySelector(".selbar");
const dialog = (page) => page.doc.body.querySelector("dialog.confirm-batch");
const said = (page) => page.doc.body.querySelector("[data-said]")?.textContent ?? "";
const toast = (page) => page.doc.body.querySelector(".toast");
const sent = (page, suffix) => page.requests.filter((r) => r.url.endsWith(suffix) && r.init?.method === "POST");

async function toggle(page, id) {
  const box = checkboxFor(page, id);
  assert.ok(box, `checkbox for ${id}`);
  await page.act(() => {
    box.checked = !box.checked;
    page.props(box).onChange?.({ target: box, currentTarget: box });
  });
}

test("AC1: checkboxes appear only on eligible can_add jobs in cards and list, not on submitted or sample jobs", async () => {
  const jobs = [
    job("1"),
    queued("2"),
    job("3", { stage: "awaiting_approval", applyQueue: "started", writing: { state: "waiting_approval", round: 1, blocked: null, nextAt: null, timeZone: "America/Chicago", problem: null } }),
    job("4", { applyQueue: "not_offered" }),
    job("5", { takeOver: "submitted", applyQueue: "can_add" }),
    job("6", { takeOver: "open", applyQueue: "can_add" }),
  ];

  const cards = await open(jobs, "/");
  assert.deepEqual(checkboxes(cards).map((c) => c.getAttribute("data-select")), ["1"]);
  assert.match(checkboxFor(cards, "1").getAttribute("aria-label"), /Co 1/);
  assert.match(checkboxFor(cards, "1").getAttribute("aria-label"), /Role 1/);
  assert.equal(cards.button("Apply to Role 5 at Co 5"), undefined, "submitted job has no Apply button");
  assert.equal(cards.button("Apply to Role 6 at Co 6"), undefined, "taken-over job has no Apply button");
  await cards.unmount();

  const table = await open(jobs, "/?view=list");
  assert.deepEqual(checkboxes(table).map((c) => c.getAttribute("data-select")), ["1"]);
  const rows = table.doc.body.querySelectorAll("tbody")[0].querySelectorAll("tr");
  assert.equal(rows.length, 6);
  // Ineligible rows keep an empty non-interactive first cell.
  for (let i = 1; i < rows.length; i += 1) {
    const first = rows[i].querySelectorAll("td")[0];
    assert.equal(first.querySelector("input, button, a"), null, `row ${i} first cell has no control`);
  }
  await table.unmount();

  const samplePage = await samples.mount("/");
  assert.equal(checkboxes(samplePage).length, 0);
  assert.equal(selbar(samplePage), null);
  await samplePage.unmount();
});

test("AC2: selection bar sits above the grid without disturbing it, keeps selection across view switch, and Clear hides it", async () => {
  const page = await open([job("1"), job("2"), job("3")]);
  assert.equal(selbar(page), null);

  await toggle(page, "1");
  await toggle(page, "2");
  const bar = selbar(page);
  assert.ok(bar, "selection bar appears");
  assert.equal(bar.closest(".jg"), null, "bar is not a grid item");
  assert.match(bar.textContent, /Apply to selected \(2\)/);
  const pickedCards = page.doc.body.querySelectorAll("article.jc.picked");
  assert.equal(pickedCards.length, 2);

  // Switching to List keeps selection.
  await page.click(page.button("List"));
  assert.ok(selbar(page));
  assert.match(selbar(page).textContent, /Apply to selected \(2\)/);
  assert.equal(checkboxFor(page, "1").checked, true);
  assert.equal(checkboxFor(page, "2").checked, true);

  // Clear selection empties selection and hides the bar.
  await page.click(page.button("Clear selection"));
  assert.equal(selbar(page), null);
  assert.equal(checkboxFor(page, "1").checked, false);
  await page.unmount();
});

test("AC3: hidden-by-filter count shows when a filter hides selected jobs, including when all are hidden", async () => {
  const page = await open([
    job("1", { company: "Acme", platform: "greenhouse" }),
    job("2", { company: "Beta", platform: "lever" }),
  ]);
  await toggle(page, "1");
  await toggle(page, "2");

  const search = page.doc.body.querySelectorAll("input").find((el) => el.getAttribute("type") === "search" || el.type === "search");
  await page.act(() => {
    search.value = "Acme";
    page.props(search).onChange({ target: search });
  });
  assert.ok(selbar(page));
  assert.match(selbar(page).textContent, /Apply to selected \(2\)/);
  assert.match(selbar(page).textContent, /1 selected job is hidden by filters/);

  await page.act(() => {
    search.value = "zzzz";
    page.props(search).onChange({ target: search });
  });
  assert.ok(selbar(page), "bar stays visible even when filter hides all jobs");
  assert.match(selbar(page).textContent, /2 selected jobs are hidden by filters/);
  await page.unmount();
});

test("AC4 & AC5: list rows have Apply, Take back, Review and neither checkbox nor row actions open the job", async () => {
  const jobs = [
    job("1"),
    queued("2"),
    job("3", { stage: "awaiting_approval", applyQueue: "started", writing: { state: "waiting_approval", round: 1, blocked: null, nextAt: null, timeZone: "America/Chicago", problem: null } }),
  ];
  const page = await open(jobs, "/?view=list");

  await toggle(page, "1");
  assert.equal(page.address(), "/?view=list", "checkbox does not open job");

  const applyBtn = page.button("Apply to Role 1 at Co 1");
  const takeBackBtn = page.button("Take back Role 2 at Co 2");
  const reviewLink = page.doc.body.querySelectorAll("a").find((a) => a.textContent === "Review");
  assert.ok(applyBtn, "list row has Apply");
  assert.ok(takeBackBtn, "queued list row has Take back");
  assert.ok(reviewLink, "waiting list row has Review");

  await page.click(applyBtn);
  assert.equal(page.address(), "/?view=list", "row Apply does not trigger row navigation");
  assert.equal(sent(page, "/api/jobs/1/queue").length, 1);

  // Clicking elsewhere in row 2 still opens job 2.
  const row2Source = page.doc.body.querySelectorAll("tbody")[0].querySelectorAll("tr")[1].querySelectorAll("td")[2];
  await page.click(row2Source);
  assert.equal(page.address(), "/jobs/2?from=home&view=list");
  await page.unmount();
});

test("AC6 & AC7: n=1 skips confirm; n>1 opens confirm with companies, Cancel sends nothing, Confirm queues sequentially", async () => {
  const page = await open([job("1", { platform: "lever" }), job("2", { platform: "lever" }), job("3", { platform: "lever" })]);

  // n = 1 skips confirm.
  await toggle(page, "1");
  await page.click(page.button("Apply to selected (1)"));
  assert.equal(dialog(page), null, "n=1 opens no confirm dialog");
  assert.equal(sent(page, "/api/jobs/1/queue").length, 1);
  await page.answer("/api/jobs/1/queue", 200, queued("1", { platform: "lever" }));
  assert.equal(selbar(page), null, "queued job drops from selection");

  // n = 2 opens confirm listing both companies.
  await toggle(page, "2");
  await toggle(page, "3");
  await page.click(page.button("Apply to selected (2)"));
  const dlg = dialog(page);
  assert.ok(dlg && dlg.open, "confirm dialog is open");
  assert.match(dlg.textContent, /Co 2/);
  assert.match(dlg.textContent, /Role 2/);
  assert.match(dlg.textContent, /Co 3/);
  assert.match(dlg.textContent, /Role 3/);

  // Cancel sends nothing.
  await page.click(page.button("Cancel"));
  assert.equal(dialog(page), null);
  assert.equal(sent(page, "/api/jobs/2/queue").length, 0);
  assert.equal(sent(page, "/api/jobs/3/queue").length, 0);

  // Confirm runs sequentially, no approve/submit, stays on Home, says nothing is sent.
  await page.click(page.button("Apply to selected (2)"));
  await page.click(page.button("Apply to 2 jobs"));
  assert.equal(dialog(page), null);
  assert.equal(sent(page, "/api/jobs/2/queue").length, 1);
  assert.equal(sent(page, "/api/jobs/3/queue").length, 0, "sequential: job 3 waits for job 2");

  await page.answer("/api/jobs/2/queue", 200, queued("2", { platform: "lever" }));
  assert.equal(sent(page, "/api/jobs/3/queue").length, 1);
  await page.answer("/api/jobs/3/queue", 200, queued("3", { platform: "lever" }));

  assert.equal(page.address(), "/", "batch stays on Home");
  assert.match(said(page), /2 jobs queued. Nothing is sent./);
  assert.equal(page.requests.some((r) => /approve|submit/.test(r.url)), false, "no approve or submit request");
  assert.equal(selbar(page), null, "both succeeded jobs left selection");
  await page.unmount();
});

test("AC9: selecting 11 jobs shows cap of 10 and refuses Apply to selected", async () => {
  const jobs = Array.from({ length: 12 }, (_, i) => job(String(i + 1)));
  const page = await open(jobs);
  for (let i = 1; i <= 11; i += 1) await toggle(page, String(i));

  const bar = selbar(page);
  assert.match(bar.textContent, /10/);
  const btn = page.button("Apply to selected (11)");
  assert.equal(btn.getAttribute("aria-disabled"), "true");
  await page.click(btn);
  assert.equal(dialog(page), null);
  assert.equal(page.requests.filter((r) => r.init?.method === "POST").length, 0);
  await page.unmount();
});

test("AC10 & AC11: partial failure keeps failed job selected, names it, announces summary, and ignores repeat presses", async () => {
  const page = await open([
    job("1", { platform: "lever" }),
    job("2", { platform: "lever" }),
    job("3", { platform: "lever" }),
  ]);
  await toggle(page, "1");
  await toggle(page, "2");
  await toggle(page, "3");

  await page.click(page.button("Apply to selected (3)"));
  await page.click(page.button("Apply to 3 jobs"));

  // While running, Apply to selected is aria-disabled and repeat press sends nothing.
  const applySelected = selbar(page).querySelector("button.pri");
  assert.equal(applySelected.getAttribute("aria-disabled"), "true");
  await page.click(applySelected);
  assert.equal(dialog(page), null);

  await page.answer("/api/jobs/1/queue", 200, queued("1", { platform: "lever" }));
  await page.answer("/api/jobs/2/queue", 500, { code: "internal", message: "boom" });
  await page.answer("/api/jobs/3/queue", 200, queued("3", { platform: "lever" }));

  // Failed job 2 stays selected; 1 and 3 left selection.
  assert.ok(selbar(page));
  assert.match(selbar(page).textContent, /Apply to selected \(1\)/);
  assert.equal(checkboxFor(page, "2").checked, true);
  assert.match(toast(page).textContent, /Couldn't queue Co 2. Try again./);
  assert.match(said(page), /2 jobs queued, 1 failed. Nothing is sent./);
  await page.unmount();
});

test("AC12: single Greenhouse Apply opens Live tab only when a fill started or queued", async () => {
  // Case 1: Greenhouse + fill running -> opens /jobs/1?from=home&q=Co&tab=live
  const p1 = await open([job("1", { platform: "greenhouse" })], "/?q=Co");
  await p1.click(p1.button("Apply to Role 1 at Co 1"));
  await p1.answer("/api/jobs/1/queue", 200, queued("1", { applyQueue: "started" }));
  await p1.answer("/api/fills", 200, { fills: [fillRow("1", "filling")] });
  assert.equal(p1.address(), "/jobs/1?from=home&q=Co&tab=live");
  await p1.unmount();

  // Case 2: Greenhouse + fill waiting -> opens Live tab
  const p2 = await open([job("2", { platform: "greenhouse" })], "/");
  await p2.click(p2.button("Apply to Role 2 at Co 2"));
  await p2.answer("/api/jobs/2/queue", 200, queued("2", { applyQueue: "started" }));
  await p2.answer("/api/fills", 200, { fills: [fillRow("2", "waiting")] });
  assert.equal(p2.address(), "/jobs/2?from=home&tab=live");
  await p2.unmount();

  // Case 3: Greenhouse + no fill started/waiting -> stays on Home
  const p3 = await open([job("3", { platform: "greenhouse" })], "/");
  await p3.click(p3.button("Apply to Role 3 at Co 3"));
  await p3.answer("/api/jobs/3/queue", 200, queued("3"));
  await p3.answer("/api/fills", 200, { fills: [] });
  assert.equal(p3.address(), "/");
  await p3.unmount();

  // Case 4: Non-Greenhouse (Lever) -> stays on Home without asking /api/fills
  const p4 = await open([job("4", { platform: "lever" })], "/");
  await p4.click(p4.button("Apply to Role 4 at Co 4"));
  await p4.answer("/api/jobs/4/queue", 200, queued("4", { platform: "lever" }));
  assert.equal(p4.address(), "/");
  await p4.unmount();

  // Case 5: Failed queue -> stays on Home
  const p5 = await open([job("5", { platform: "greenhouse" })], "/");
  await p5.click(p5.button("Apply to Role 5 at Co 5"));
  await p5.answer("/api/jobs/5/queue", 500, { code: "internal", message: "no" });
  assert.equal(p5.address(), "/");
  await p5.unmount();

  // Case 6: Job page's own Apply does not navigate away.
  const p6 = await app.mount("/jobs/6");
  await p6.answer("/api/jobs/6", 200, { ...applicationFound, job: job("6", { platform: "greenhouse" }) });
  await p6.click(p6.button("Apply to Role 6 at Co 6"));
  await p6.answer("/api/jobs/6/queue", 200, queued("6", { applyQueue: "started" }));
  assert.equal(p6.address(), "/jobs/6");
  await p6.unmount();
});

test("AC13: no invented prototype features on Home", async () => {
  const page = await open([job("1")]);
  const text = content(page);
  for (const banned of ["Outreach", "Ask Axo", "Review next batch"]) {
    assert.equal(text.includes(banned), false, `must not contain ${banned}`);
  }
  await page.unmount();
});

const rowOf = (page, id) => page.doc.body.querySelector(`a[data-job="${id}"]`)?.closest("tr");
const liveTexts = (page) => page.doc.body.querySelectorAll("[aria-live]").map((el) => el.textContent);

test("R24a: list rows keep take-over behaviour: submitted has no Apply, open/asked keep their link, and ineligible rows say why", async () => {
  const jobs = [
    job("1"),
    job("2", { takeOver: "submitted", applyQueue: "can_add" }),
    job("3", { takeOver: "open", applyQueue: "queued", stage: "shortlisted" }),
    job("4", { takeOver: "asked", applyQueue: "queued", stage: "shortlisted" }),
    job("5", { applyQueue: "not_offered" }),
  ];
  const page = await open(jobs, "/?view=list");
  assert.equal(page.button("Apply to Role 2 at Co 2"), undefined, "submitted job has no Apply in list");
  assert.equal(checkboxFor(page, "2"), null);
  assert.ok(rowOf(page, "3").querySelectorAll("a").some((a) => a.textContent === "You took over the form"), "open take-over link stays");
  assert.ok(rowOf(page, "4").querySelectorAll("a").some((a) => a.textContent === "Did you submit it?"), "asked take-over link stays");
  assert.match(rowOf(page, "2").textContent, /Submitted/);
  assert.match(rowOf(page, "5").textContent, /Can't be added/);
  const cards = await open(jobs, "/");
  const card = (id) => cards.doc.body.querySelector(`a[data-job="${id}"]`).closest("article");
  assert.match(card("2").textContent, /Submitted/);
  assert.match(card("5").textContent, /Can't be added/);
  assert.equal(card("2").querySelector(".pick-ph") !== null, true, "ineligible card header keeps a spacer so headers align");
  await cards.unmount();
  await page.unmount();
});

test("R24b: a press on a list checkbox does not open the job", async () => {
  const page = await open([job("1"), job("2")], "/?view=list");
  const box = checkboxFor(page, "1");
  const row = box.closest("tr");
  await page.act(() => { page.props(row).onClick({ target: box, currentTarget: row }); });
  assert.equal(page.address(), "/?view=list");
  const label = box.closest("label");
  await page.act(() => { page.props(row).onClick({ target: label, currentTarget: row }); });
  assert.equal(page.address(), "/?view=list");
  await page.unmount();
});

test("R24c: 10 selected may be applied, 11 may not", async () => {
  const jobs = Array.from({ length: 12 }, (_, i) => job(String(i + 1), { platform: "lever" }));
  const page = await open(jobs);
  for (let i = 1; i <= 10; i += 1) await toggle(page, String(i));
  const ten = page.button("Apply to selected (10)");
  assert.notEqual(ten.getAttribute("aria-disabled"), "true");
  await page.click(ten);
  assert.ok(dialog(page)?.open, "10 opens the confirm");
  await page.click(page.button("Cancel"));
  await toggle(page, "11");
  const eleven = page.button("Apply to selected (11)");
  assert.equal(eleven.getAttribute("aria-disabled"), "true");
  assert.equal(eleven.getAttribute("aria-describedby") !== null, true, "Apply to selected points at the cap warning");
  const cap = page.doc.getElementById(eleven.getAttribute("aria-describedby"));
  assert.match(cap.textContent, /at most 10/);
  assert.equal(cap.getAttribute("aria-live"), "polite");
  await page.unmount();
});

test("R2: the selection count and hidden count are in a persistent polite atomic live region", async () => {
  const page = await open([job("1", { company: "Acme" }), job("2", { company: "Beta" })]);
  const live = () => page.doc.body.querySelector("[data-sel-live]");
  assert.ok(live(), "live region exists before any selection");
  assert.equal(live().getAttribute("aria-live"), "polite");
  assert.equal(live().getAttribute("aria-atomic"), "true");
  assert.ok(page.doc.body.querySelector("[data-sel-cap]"), "cap live region exists before the cap is passed");
  await toggle(page, "1");
  assert.match(live().textContent, /1 selected/);
  const search = page.doc.body.querySelectorAll("input").find((el) => el.getAttribute("type") === "search" || el.type === "search");
  await toggle(page, "2");
  await page.act(() => { search.value = "Acme"; page.props(search).onChange({ target: search }); });
  assert.match(live().textContent, /2 selected/);
  assert.match(live().textContent, /1 selected job is hidden by filters/);
  await page.unmount();
});

test("R24d: a failed fills read after a single Greenhouse Apply stays on Home", async () => {
  const page = await open([job("1", { platform: "greenhouse" })]);
  await page.click(page.button("Apply to Role 1 at Co 1"));
  await page.answer("/api/jobs/1/queue", 200, queued("1", { applyQueue: "started" }));
  await page.answer("/api/fills", 500, { code: "internal", message: "no" });
  assert.equal(page.address(), "/");
  await page.unmount();
});

test("R6: leaving Home before the fills read answers does not redirect later", async () => {
  const page = await open([job("1", { platform: "greenhouse" })]);
  await page.click(page.button("Apply to Role 1 at Co 1"));
  await page.answer("/api/jobs/1/queue", 200, queued("1", { applyQueue: "started" }));
  await page.go("Jobs");
  assert.equal(page.address(), "/jobs");
  const waiting = page.requests.find((r) => r.url === "/api/fills" && !r.done);
  if (waiting !== undefined) await page.answer("/api/fills", 200, { fills: [fillRow("1", "filling")] });
  await page.tick(50);
  assert.equal(page.address(), "/jobs", "a late fills answer must not navigate");
  await page.unmount();
});

test("R7: a selected job that becomes ineligible is pruned, and does not come back selected", async () => {
  const page = await open([job("1"), job("2")]);
  await toggle(page, "1");
  await toggle(page, "2");
  await page.tick(30_000);
  await page.answer("/api/jobs", 200, list([queued("1"), job("2")]));
  assert.match(selbar(page).textContent, /Apply to selected \(1\)/);
  await page.tick(30_000);
  await page.answer("/api/jobs", 200, list([job("1"), job("2")]));
  assert.match(selbar(page).textContent, /Apply to selected \(1\)/);
  assert.equal(checkboxFor(page, "1").checked, false, "job 1 does not return selected");
  await page.unmount();
});

test("R24e: the confirm lists visible selected jobs first, then hidden ones, and marks the hidden ones", async () => {
  const page = await open([
    job("1", { company: "Acme" }),
    job("2", { company: "Beta" }),
    job("3", { company: "Gamma" }),
  ]);
  await toggle(page, "1");
  await toggle(page, "2");
  await toggle(page, "3");
  const search = page.doc.body.querySelectorAll("input").find((el) => el.getAttribute("type") === "search" || el.type === "search");
  await page.act(() => { search.value = "Gamma"; page.props(search).onChange({ target: search }); });
  await page.click(page.button("Apply to selected (3)"));
  const items = dialog(page).querySelectorAll("li");
  assert.deepEqual(items.map((li) => li.querySelector("b").textContent), ["Gamma", "Acme", "Beta"]);
  assert.doesNotMatch(items[0].textContent, /hidden by filters/);
  assert.match(items[1].textContent, /hidden by filters/i);
  assert.match(items[2].textContent, /hidden by filters/i);
  const region = dialog(page).querySelector(".confirm-list");
  assert.equal(region.getAttribute("tabindex"), "0");
  assert.equal(region.getAttribute("role"), "region");
  assert.ok(region.getAttribute("aria-label"));
  await page.unmount();
});

test("R8 & R11: every batch job is busy, progress counts, start is announced, and Clear is disabled while running", async () => {
  const page = await open([job("1", { platform: "lever" }), job("2", { platform: "lever" }), job("3", { platform: "lever" })]);
  for (const id of ["1", "2", "3"]) await toggle(page, id);
  await page.click(page.button("Apply to selected (3)"));
  await page.click(page.button("Apply to 3 jobs"));
  assert.match(said(page), /Applying to 3 jobs/);
  assert.match(selbar(page).textContent, /Queuing 1 of 3…/);
  const later = page.doc.body.querySelector('button[data-job="3"]');
  assert.ok(later, "job 3 button");
  assert.equal(later.getAttribute("aria-disabled"), "true", "a job waiting in the batch is busy");
  await page.click(later);
  assert.equal(sent(page, "/api/jobs/3/queue").length, 0);
  const clear = page.doc.body.querySelectorAll("button").find((b) => b.textContent === "Clear selection");
  assert.ok(clear, "clear button: " + page.doc.body.querySelectorAll("button").map((b) => b.textContent).join("|"));
  assert.equal(clear.getAttribute("aria-disabled"), "true");
  await page.click(clear);
  assert.ok(selbar(page), "Clear does nothing while the batch runs");
  await page.answer("/api/jobs/1/queue", 200, queued("1", { platform: "lever" }));
  assert.match(selbar(page).textContent, /Queuing 2 of 3…/);
  await page.answer("/api/jobs/2/queue", 200, queued("2", { platform: "lever" }));
  await page.answer("/api/jobs/3/queue", 200, queued("3", { platform: "lever" }));
  assert.equal(selbar(page), null);
  const summary = page.doc.body.querySelector("[data-batch-summary]");
  assert.ok(summary, "visible summary after a full success");
  assert.match(summary.textContent, /3 jobs queued\. Nothing is sent\./);
  const active = page.doc.activeElement;
  assert.notEqual(active, page.doc.body, "focus is not lost");
  assert.equal(active.tagName === "H1", false, "focus is not sent to the heading");
  await page.unmount();
});

test("R8b: a batch does not start while a single Apply for one of its jobs is pending", async () => {
  const page = await open([job("1", { platform: "lever" }), job("2", { platform: "lever" })]);
  await toggle(page, "1");
  await toggle(page, "2");
  await page.click(page.button("Apply to Role 2 at Co 2"));
  await page.click(page.button("Apply to selected (2)"));
  const dlg = dialog(page);
  if (dlg?.open) await page.click(page.button("Apply to 2 jobs"));
  assert.equal(sent(page, "/api/jobs/1/queue").length, 0, "batch waits for the pending single Apply");
  await page.unmount();
});

test("R20: Clear selection moves focus to a job, not the heading", async () => {
  const page = await open([job("1"), job("2")]);
  await toggle(page, "1");
  const clear = page.button("Clear selection");
  await page.act(() => { clear.focus(); });
  await page.click(clear);
  assert.equal(selbar(page), null);
  assert.equal(page.doc.activeElement?.getAttribute?.("data-job"), "1");
  await page.unmount();
});

test("R23: a successful Take back is announced", async () => {
  const page = await open([queued("1")]);
  await page.click(page.button("Take back Role 1 at Co 1"));
  await page.answer("/api/jobs/1/take-back", 200, job("1", { updatedAt: "2026-12-22T12:00:00.000Z" }));
  assert.match(said(page), /Taken back/);
  await page.unmount();
});

test("R6b: leaving Home and coming back before the queue answers does not redirect", async () => {
  const page = await open([job("1", { platform: "greenhouse" })]);
  await page.click(page.button("Apply to Role 1 at Co 1"));
  await page.go("Jobs");
  await page.go("Home");
  await page.answer("/api/jobs", 200, list([job("1", { platform: "greenhouse" })]));
  await page.answer("/api/jobs/1/queue", 200, queued("1", { applyQueue: "started" }));
  const waiting = page.requests.find((r) => r.url === "/api/fills" && !r.done);
  if (waiting !== undefined) await page.answer("/api/fills", 200, { fills: [fillRow("1", "filling")] });
  await page.tick(50);
  assert.equal(page.address(), "/", "an answer to a press from the visit that was left must not navigate");
  await page.unmount();
});
