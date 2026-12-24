// The board's cards, strip, search and the flash and live border that report a change.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import jobsSample from "../../../packages/api/samples/jobs.json" with { type: "json" };
import { createApp, jobCards } from "./render.mjs";

const STATUSES = [
  ["found", "Found", "gray", "clock"],
  ["shortlisted", "Shortlisted", "blue", "clock"],
  ["drafted", "Drafted", "blue", "clock"],
  ["awaiting_approval", "Waiting for your approval", "orange", "alert"],
  ["needs_you", "Needs you", "orange", "alert"],
  ["with_you", "With you", "orange", "alert"],
  ["ready", "Ready", "gray", "clock"],
  ["submitting", "Submitting", "blue", "dot"],
  ["waiting_code", "Waiting for the email code", "blue", "clock"],
  ["filled", "Dry run complete", "gray", "check"],
  ["submitted", "Submitted", "green", "check"],
  ["confirmed", "Confirmed", "green", "check"],
  ["saved", "Saved", "gray", "clock"],
  ["skipped", "Skipped", "gray", "x"],
  ["failed", "Failed", "red", "x"],
];
const OUTCOMES = [
  ["pending", undefined],
  ["callback", ["Callback", "orange", "mail"]],
  ["interview", ["Interview", "blue", "mail"]],
  ["offer", ["Offer", "green", "mail"]],
  ["rejected", ["Rejected", "red", "mail"]],
];

let app;
let jobStatus;

before(async () => {
  app = await createApp();
  jobStatus = await app.renderer.load("/src/components/jobStatus.ts");
});
after(async () => { await app.close(); });

test("every stage and outcome has its label, tone and icon, and the activity text takes the label's place", () => {
  for (const [stage, label, tone, icon] of STATUSES) {
    for (const [outcome, answer] of OUTCOMES) {
      const answered = stage === "submitted" || stage === "confirmed" ? answer : undefined;
      const [wantLabel, wantTone, wantIcon] = answered ?? [label, tone, icon];
      assert.deepEqual(
        jobStatus.jobStatus({ stage, outcome, activity: null }),
        { label: wantLabel, tone: wantTone, icon: wantIcon, fromActivity: false },
        `${stage} ${outcome}`,
      );
      assert.equal(jobStatus.jobStatus({ stage, outcome, activity: "doing it" }).label, "doing it");
    }
  }
  assert.throws(() => jobStatus.jobStatus({ stage: "nonsense", outcome: null, activity: null }));
  assert.equal(jobStatus.isSubmitting({ stage: "submitting", paused: false }), true);
  assert.equal(jobStatus.isSubmitting({ stage: "submitting", paused: true }), false);
});

test("the letter square keeps an emoji whole and gives a name one of five tints", async () => {
  const mark = (name) => app.renderer.component("/src/components/CompanyMark.tsx", "CompanyMark", { name });
  assert.match(await mark("👩‍💻 Labs"), /class="av a[0-4]" aria-hidden="true">👩‍💻</);
  assert.equal(await mark("Northwind"), await mark("Northwind"));
});

const job = (id, change) => ({ ...jobsSample.jobs.find((item) => item.stage === "found" && item.company !== null), id, ...change });
const board = (...jobs) => ({ ...jobsSample, jobs });

test("a card shows company over title; with no company the platform is its name once; no title leaves no line", async () => {
  const page = await app.mount("/");
  await page.answer("/api/jobs", 200, board(job("a", { company: null, title: null, platform: "Greenhouse" })));
  const card = page.doc.querySelector("a.kc");
  assert.equal(card.querySelector("b").textContent, "Greenhouse");
  assert.equal(card.querySelector("span.r"), null);
  assert.equal(card.textContent.split("Greenhouse").length - 1, 1);
  await page.unmount();
});

test("the live border is only on a job being submitted and not paused", async () => {
  const page = await app.mount("/");
  await page.answer("/api/jobs", 200, board(
    job("a", { stage: "submitting" }),
    job("b", { stage: "submitting", paused: true }),
    job("c", { stage: "ready" }),
  ));
  const live = page.doc.querySelectorAll("a.live");
  assert.equal(live.length, 1);
  assert.match(live[0].getAttribute("href"), /\/jobs\/a/);
  assert.equal(page.doc.querySelectorAll("div.star-border").length, 1);
  await page.unmount();
});

test("a card flashes once, for 1.4 seconds, when a refresh moves it to another column", async () => {
  for (const strict of [false, true]) {
    const page = await app.mount("/", { strict });
    const flashing = () => page.doc.querySelectorAll("a.flash").map((card) => card.getAttribute("href"));
    const first = board(job("a"), job("b"));
    for (const request of page.requests.filter((item) => item.url === "/api/jobs")) {
      request.done = true;
      await page.act(() => { request.resolve(new Response(JSON.stringify(first), { status: 200 })); });
    }
    assert.deepEqual(flashing(), [], "nothing has moved when the page opens");
    await page.tick(30_000);
    await page.answer("/api/jobs", 200, first);
    assert.deepEqual(flashing(), [], "the same list again");
    await page.tick(30_000);
    await page.answer("/api/jobs", 200, board(job("a", { stage: "awaiting_approval" }), job("b"), job("new")));
    assert.equal(flashing().length, 1, "a new job has moved from nowhere");
    assert.match(flashing()[0], /\/jobs\/a/);
    await page.tick(1399);
    assert.equal(flashing().length, 1);
    await page.tick(1);
    assert.deepEqual(flashing(), []);
    await page.unmount();
  }
});

test("a card with the focus keeps it when a refresh moves it", async () => {
  const page = await app.mount("/");
  await page.answer("/api/jobs", 200, board(job("a")));
  await page.act(() => { page.doc.querySelector("a.kc").focus(); });
  await page.tick(30_000);
  await page.answer("/api/jobs", 200, board(job("a", { stage: "awaiting_approval" })));
  assert.equal(page.doc.activeElement, page.doc.querySelector("a.kc"));
  await page.unmount();
});

test("search matches company or title, says how many it shows, and keeps the column totals and the focus", async () => {
  const page = await app.mount("/");
  await page.answer("/api/jobs", 200, board(job("a", { company: "Northwind", title: "Engineer" }), job("b", { company: "Maple", title: "Writer" })));
  const box = () => page.doc.querySelector('[aria-label="Search jobs"]');
  const type = (value) => page.act(() => { page.props(box()).onChange({ target: { value } }); });
  const strip = () => page.doc.querySelector("div.strip").textContent;
  const cards = () => page.doc.querySelectorAll("a.kc");
  await page.act(() => { box().focus(); });
  await type("  WRIT ");
  assert.equal(cards().length, 1);
  assert.match(strip(), /Showing 1 of 2 jobs/);
  assert.match(page.doc.querySelector('[data-column="Found"]').textContent, /^Found2/);
  await type("zzz");
  assert.equal(cards().length, 0);
  assert.match(strip(), /Showing 0 of 2 jobs/);
  assert.match(page.doc.querySelector('[data-column="Found"]').textContent, /Nothing here/);
  assert.equal(page.doc.activeElement, box());
  await type("");
  assert.doesNotMatch(strip(), /Showing/);
  await page.unmount();
});

test("the sample board's cards each carry a status chip with an icon", async () => {
  const samples = await createApp({ samples: true });
  try {
    for (const card of jobCards(samples.renderer.html("/?hidden=1"))) {
      assert.match(card.html, /class="chip[^"]*">(?:<svg data-icon|<i class="dot)/, card.id);
    }
  } finally {
    await samples.close();
  }
});
