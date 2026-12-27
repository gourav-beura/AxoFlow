// The board's cards, strip, search and the flash and live border that report a change.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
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
  // The tint is the one the prototype's own hash gives.
  const source = readFileSync(new URL("../design/prototype/app.js", import.meta.url), "utf8");
  const hash = new Function(`${/^const hash = .*$/m.exec(source)[0]}\nreturn hash;`)();
  for (const name of ["Northwind", "Maple", "Brightline Health", "Acme", "Zed", "👩‍💻 Labs", "𝔘nicode"]) {
    assert.match(await mark(name), new RegExp(`class="av a${String(hash(name) % 5)}"`), name);
  }
});

test("a card's left stripe takes the tone of its status, not of its column", async () => {
  const page = await app.mount("/jobs");
  await page.answer("/api/jobs", 200, board(
    job("a", { stage: "found" }),
    job("b", { stage: "submitted", outcome: "rejected" }),
    job("c", { stage: "submitted", outcome: "pending" }),
    job("d", { stage: "needs_you" }),
  ));
  const stripe = (id) => page.doc.querySelectorAll("a.kc").find((card) => card.getAttribute("href") === `/jobs/${id}`).style["--st"];
  assert.deepEqual(["a", "b", "c", "d"].map(stripe), ["gray", "red", "green", "orange"].map((tone) => `var(--dot-${tone})`));
  await page.unmount();
});

test("every chip wraps inside its box, so one long value never widens the page", async () => {
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  const rules = [...css.matchAll(/(?:^|\n)\s*(?:[^\n{}]*,\s*)?\.chip\s*\{([^}]*)\}/g)].map((match) => match[1]).join(";");
  assert.doesNotMatch(css, /\.chip[^{}]*\{[^}]*white-space:\s*nowrap/);
  for (const decl of [/max-width:\s*100%/, /min-width:\s*0/, /min-height:\s*20px/, /overflow-wrap:\s*anywhere/]) assert.match(rules, decl);
  assert.doesNotMatch(rules, /(?:^|[;\s])height:\s*20px/);
});

test("need you counts the jobs in the Needs you column, whatever is hidden or searched", async () => {
  const page = await app.mount("/jobs");
  await page.answer("/api/jobs", 200, board(
    job("a", { stage: "needs_you" }),
    job("b", { stage: "awaiting_approval" }),
    job("c", { stage: "with_you" }),
    job("d", { stage: "found" }),
    job("e", { stage: "failed" }),
  ));
  assert.match(page.doc.querySelector("div.strip").textContent, /^5 jobs·3 need you/);
  await page.unmount();
});

const job = (id, change) => ({ ...jobsSample.jobs.find((item) => item.stage === "found" && item.company !== null), id, ...change });
const board = (...jobs) => ({ ...jobsSample, jobs });

test("a card shows company over title; with no company the platform is its name once; no title leaves no line", async () => {
  const page = await app.mount("/jobs");
  await page.answer("/api/jobs", 200, board(job("a", { company: null, title: null, platform: "Greenhouse" })));
  const card = page.doc.querySelector("a.kc");
  assert.equal(card.querySelector("b").textContent, "Greenhouse");
  assert.equal(card.querySelector("span.r"), null);
  assert.equal(card.textContent.split("Greenhouse").length - 1, 1);
  await page.unmount();
});

test("the live border is only on a job being submitted and not paused", async () => {
  const page = await app.mount("/jobs");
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
    const page = await app.mount("/jobs", { strict });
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

// The board with one card that a refresh has just moved, so it is flashing.
async function movedCard() {
  const page = await app.mount("/jobs");
  await page.answer("/api/jobs", 200, board(job("a"), job("b")));
  await page.tick(30_000);
  const moved = board(job("a", { stage: "awaiting_approval" }), job("b"));
  await page.answer("/api/jobs", 200, moved);
  assert.equal(page.doc.querySelectorAll("a.flash").length, 1);
  return { page, moved };
}

test("a change of the search or the switch ends the flash and starts none", async () => {
  for (const change of [
    (page) => page.act(() => { page.props(page.doc.querySelector('[aria-label="Search jobs"]')).onChange({ target: { value: "a" } }); }),
    (page) => page.click(page.button("Show saved, skipped, and failed")),
  ]) {
    const { page } = await movedCard();
    await change(page);
    assert.equal(page.doc.querySelectorAll("a.kc").length, 2);
    assert.equal(page.doc.querySelectorAll("a.flash").length, 0);
    await page.unmount();
  }
});

test("nothing flashes on return to the board", async () => {
  const { page, moved } = await movedCard();
  await page.click(page.doc.querySelector("a.kc"));
  assert.equal(page.doc.querySelectorAll("a.kc").length, 0);
  await page.click(page.doc.getElementById("toolbar").querySelectorAll("a").find((a) => a.textContent === "Jobs"));
  assert.equal(page.doc.querySelectorAll("a.kc").length, 2);
  assert.equal(page.doc.querySelectorAll("a.flash").length, 0);
  for (const request of page.requests.filter((item) => item.url === "/api/jobs" && !item.done)) {
    request.done = true;
    await page.act(() => { request.resolve(new Response(JSON.stringify(moved), { status: 200 })); });
  }
  assert.equal(page.doc.querySelectorAll("a.flash").length, 0);
  await page.unmount();
});

test("the search text and the switch survive a visit to a job and back, and typing sends no request", async () => {
  const page = await app.mount("/jobs");
  await page.answer("/api/jobs", 200, board(job("a", { company: "Northwind" }), job("b", { company: "Maple" })));
  const box = () => page.doc.querySelector('[aria-label="Search jobs"]');
  const toggle = () => page.button("Show saved, skipped, and failed");
  const sent = page.requests.length;
  await page.click(toggle());
  for (const value of ["n", "no", "north"]) {
    await page.act(() => { page.props(box()).onChange({ target: { value } }); });
  }
  assert.equal(page.requests.length, sent, "the loaded jobs are filtered, and nothing is asked");
  await page.click(page.doc.querySelector("a.kc"));
  const back = page.doc.getElementById("toolbar").querySelectorAll("a").find((a) => a.textContent === "Jobs");
  assert.equal(back.getAttribute("href"), "/jobs?hidden=1&q=north");
  await page.click(back);
  assert.equal(box().getAttribute("value") ?? box().value, "north");
  assert.equal(toggle().getAttribute("aria-checked"), "true");
  assert.equal(page.doc.querySelectorAll("a.kc").length, 1);
  await page.unmount();
});

test("the count of shown jobs is in a live region that is there before the search", async () => {
  const page = await app.mount("/jobs");
  await page.answer("/api/jobs", 200, board(job("a", { company: "Northwind" }), job("b", { company: "Maple" })));
  const region = page.doc.querySelector("div.strip").querySelector('[aria-live="polite"]');
  assert.ok(region, "the region is in the page before anything is typed");
  assert.equal(region.textContent, "");
  await page.act(() => { page.props(page.doc.querySelector('[aria-label="Search jobs"]')).onChange({ target: { value: "zzz" } }); });
  assert.equal(page.doc.querySelector("div.strip").querySelector('[aria-live="polite"]'), region);
  assert.equal(region.textContent, "Showing 0 of 2 jobs");
  await page.unmount();
});

test("a card with the focus keeps it when a refresh moves it", async () => {
  const page = await app.mount("/jobs");
  await page.answer("/api/jobs", 200, board(job("a")));
  await page.act(() => { page.doc.querySelector("a.kc").focus(); });
  await page.tick(30_000);
  await page.answer("/api/jobs", 200, board(job("a", { stage: "awaiting_approval" })));
  assert.equal(page.doc.activeElement, page.doc.querySelector("a.kc"));
  await page.unmount();
});

test("search matches company or title, says how many it shows, and keeps the column totals and the focus", async () => {
  const page = await app.mount("/jobs");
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
    for (const card of jobCards(samples.renderer.html("/jobs?hidden=1"))) {
      assert.match(card.html, /class="chip[^"]*">(?:<svg data-icon|<i class="dot)/, card.id);
    }
  } finally {
    await samples.close();
  }
});

// The sentence of the warning a queued job the last search did not list gets (jobStatus.ts). Each card shows it once.
const UNLISTED = "Your last search didn't list it. The posting may have closed, or your answers changed.";

test("a board card warns once for a job the last search did not list, and no other queued state", async () => {
  for (const [applyQueue, warned] of [["queued_unlisted", true], ["queued", false], ["started", false], ["can_add", false], ["not_offered", false]]) {
    const page = await app.mount("/jobs");
    await page.answer("/api/jobs", 200, board(job("a", { stage: "shortlisted", applyQueue })));
    const card = page.doc.querySelector("a.kc");
    assert.equal(card.textContent.split(UNLISTED).length - 1, warned ? 1 : 0);
    if (warned) {
      assert.ok(card.textContent.includes("Queued"));
      assert.ok(card.textContent.includes("Not applied yet"));
    }
    await page.unmount();
  }
});

test("a board card loses the warning when a refresh answers another state", async () => {
  const page = await app.mount("/jobs");
  await page.answer("/api/jobs", 200, board(job("a", { stage: "shortlisted", applyQueue: "queued_unlisted" })));
  assert.ok(page.doc.querySelector("a.kc").textContent.includes(UNLISTED));
  await page.tick(30_000);
  await page.answer("/api/jobs", 200, board(job("a", { stage: "shortlisted", applyQueue: "queued" })));
  assert.ok(!page.doc.querySelector("a.kc").textContent.includes(UNLISTED));
  await page.unmount();
});

test("the warning's sentence is written once in src, in components", () => {
  const root = new URL("../src/", import.meta.url);
  const hits = readdirSync(root, { recursive: true })
    .filter((name) => /\.tsx?$/.test(name))
    .filter((name) => /last search didn(?:'|&apos;|’)t list it/i.test(readFileSync(new URL(name, root), "utf8")));
  assert.deepEqual(hits, ["components/jobStatus.ts"]);
});
