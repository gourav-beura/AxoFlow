// The job page's Live tab (ADR-0062): when it shows and opens, its presses, and when the picture is asked for. Every
// job and employer here is invented.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import applicationFound from "../../../packages/api/samples/application-found.json" with { type: "json" };
import { setVisibility } from "./fakeDom.mjs";
import { fillField } from "./fillField.mjs";
import { createApp } from "./render.mjs";

let app;
before(async () => { app = await createApp(); });
after(async () => { await app.close(); });

const ID = applicationFound.job.id;
const application = (job = {}) => ({
  ...applicationFound,
  job: { ...applicationFound.job, platform: "greenhouse", stage: "shortlisted", applyQueue: "started", ...job },
});
const FIELDS = [
  fillField({ key: "f1", label: "First Name*", status: "filled" }),
  fillField({ key: "f2", label: "LinkedIn", required: false, status: "already_there" }),
  fillField({ key: "f3", label: "Why us?", required: false, status: "left_for_you", note: "question", kind: "long_text", control: "textarea" }),
  fillField({ key: "f4", label: "<b>Resume</b>", status: "left_for_you", note: "file", kind: "file", control: "file" }),
];
const fill = (state, reason = null, offer = "can_start", more = {}) => ({
  offer,
  host: "job-boards.greenhouse.io",
  session: state === null ? null : {
    id: "1-1", state, reason, startedAt: "2026-12-26T12:00:00.000Z", step: null, round: 1, verdict: null, problem: null, canTakeOver: false, heldUntil: null, takeOver: null, formVersion: 1, formRead: state !== "opening" && state !== "waiting", canShare: state !== "opening" && state !== "waiting" && state !== "taken_over", share: null, personEdited: false,
    fields: FIELDS, ...more,
  },
});

async function open(answer, { job, url = `/jobs/${ID}` } = {}) {
  const page = await app.mount(url);
  await page.answer(`/api/jobs/${ID}`, 200, application(job));
  if (answer !== undefined) await page.answer(`/api/jobs/${ID}/fill`, 200, answer);
  if (page.requests.some((request) => request.url === "/api/delegated-submit" && !request.done)) {
    await page.answer("/api/delegated-submit", 200, { mode: "off", masterOn: false });
  }
  return page;
}

const tabs = (page) => page.doc.body.querySelectorAll("button").filter((b) => b.getAttribute("aria-pressed") !== null)
  .filter((b) => ["Live", "Brief", "Job description", "Replies", "History"].includes(b.textContent));
const chosen = (page) => tabs(page).find((b) => b.getAttribute("aria-pressed") === "true").textContent;
const live = (page) => page.doc.body.querySelectorAll("div").find((d) => d.getAttribute("data-tab") === "live");
const frames = (page) => page.requests.filter((r) => r.url.startsWith(`/api/jobs/${ID}/fill/frame`));

test("Live comes first and the page opens on it while the job is being filled", async () => {
  const page = await open(fill("filling"));
  assert.equal(tabs(page)[0].textContent, "Live");
  assert.equal(chosen(page), "Live");
  const text = live(page).textContent;
  assert.match(text, /Filling the form/);
  assert.match(text, /2 of 4 filled/);
  assert.match(text, /Left for you: a question for you/);
  assert.match(text, /<b>Resume<\/b>/);
  assert.ok(page.button("Pause"));
  assert.ok(page.button("Stop"));
  assert.equal(page.button("Submit it myself"), undefined);
  await page.unmount();
});

test("a finished fill does not take the page, says what is left, and offers Fill again", async () => {
  const page = await open(fill("done"));
  assert.equal(chosen(page), "Job description");
  const text = live(page).textContent;
  assert.match(text, /Nothing was sent\. 2 fields are left for you\./);
  assert.match(text, /Saved view/);
  assert.ok(page.button("Fill again"));
  assert.equal(page.button("Stop"), undefined);
  assert.equal(frames(page).length, 0, "no picture for a tab that is not shown");
  await page.unmount();
});

test("a job with no Apply press, or on another platform, has no Live tab and asks nothing", async () => {
  for (const job of [{ applyQueue: "can_add", stage: "found" }, { platform: "lever" }]) {
    const page = await open(undefined, { job });
    assert.equal(live(page), undefined);
    assert.equal(page.requests.filter((r) => r.url.endsWith("/fill")).length, 0);
    await page.unmount();
  }
});

test("a CAPTCHA is said in words with the posting's link, and a press shows at once", async () => {
  const page = await open(fill("needs_you", "captcha"));
  const text = live(page).textContent;
  assert.match(text, /This page wants to check that you are human\./);
  assert.match(text, /AxoFlow never does that for you/);
  await page.click(page.button("Carry on anyway"));
  assert.match(live(page).textContent, /Carrying on/);
  const sent = page.requests.find((r) => r.url === `/api/jobs/${ID}/fill/control`);
  assert.equal(sent.init.body, JSON.stringify({ action: "carry_on" }));
  await page.answer(`/api/jobs/${ID}/fill/control`, 200, fill("filling"));
  assert.match(live(page).textContent, /Filling the form/);
  await page.unmount();
});

test("an ended fill gives the reason, and each offer with no fill has its own words", async () => {
  const ended = await open(fill("ended", "not_open"), { url: `/jobs/${ID}?tab=live` });
  assert.equal(chosen(ended), "Live");
  assert.match(live(ended).textContent, /The form's page did not load\. Nothing was sent\./);
  assert.match(live(ended).textContent, /Some sites refuse automated browsers/);
  await ended.unmount();

  const words = {
    can_start: /Nothing is being filled for this job right now\./,
    full: /100 forms are already waiting/,
    not_supported: /Greenhouse forms only/,
    not_listed: /no longer lists this job/,
    no_profile: /Save your profile first\./,
    not_yours: /isn't available on this server/,
    not_set_up: /isn't available on this server/,
  };
  for (const [offer, expected] of Object.entries(words)) {
    const page = await open(fill(null, null, offer), { url: `/jobs/${ID}?tab=live` });
    assert.match(live(page).textContent, expected, offer);
    assert.equal(page.button("Fill the form") !== undefined, offer === "can_start", offer);
    await page.unmount();
  }
});

test("pictures are asked for only while the tab is chosen and the page is visible", async () => {
  const page = await open(fill("filling"));
  assert.equal(frames(page).length, 1);
  assert.equal(frames(page)[0].url, `/api/jobs/${ID}/fill/frame?after=0`);
  await page.click(tabs(page).find((b) => b.textContent === "History"));
  assert.equal(frames(page)[0].init.signal.aborted, true);
  await page.tick(20_000);
  assert.equal(frames(page).length, 1);
  await page.click(tabs(page).find((b) => b.textContent === "Live"));
  assert.equal(frames(page).length, 2);
  await page.act(() => { setVisibility(page.doc, "hidden"); });
  assert.equal(frames(page)[1].init.signal.aborted, true);
  await page.tick(20_000);
  assert.equal(frames(page).length, 2);
  await page.unmount();
});

test("a fill being opened says the step it is in, while the form is read and the letter waited for", async () => {
  const page = await open(fill("opening", null, "can_start", { step: "reading" }));
  assert.match(live(page).textContent, /Reading the form, round 1 of 2/);
  await page.unmount();
  const waiting = await open(fill("opening", null, "can_start", { step: "waiting_for_letter" }));
  assert.match(live(waiting).textContent, /Waiting for your cover letter, round 1 of 2/);
  await waiting.unmount();
  const first = await open(fill("opening", null, "can_start"));
  assert.match(live(first).textContent, /Opening the form/);
  await first.unmount();
});

test("an open fill says its step and round, and only typing can pause", async () => {
  const page = await open(fill("filling", null, "can_start", { step: "checking", round: 2 }));
  assert.match(live(page).textContent, /Checking the answers, round 2 of 2/);
  assert.equal(page.button("Pause"), undefined);
  assert.ok(page.button("Stop"));
  await page.unmount();
});

const answered = (label, source, answer, reason = null) =>
  fillField({ key: label, label, status: "filled", source, answer, round: 1, reason });

test("a finished fill that needs you names the failed field and gives the next step, with the posting's link", async () => {
  const fields = [
    answered("First Name*", "profile", "Sam"),
    answered("Why us?*", "write", "Because.", "Too vague."),
  ];
  const page = await open(fill("done", null, "can_start", { verdict: "needs_you", fields }), { url: `/jobs/${ID}?tab=live` });
  const text = live(page).textContent;
  assert.match(text, /1 filled field did not pass the check\. Nothing was sent\. 1 field is left for you\./);
  assert.match(text, /cannot be finished here yet\. Apply in your own browser\./);
  assert.match(text, /Open the posting/);
  await page.unmount();
});

test("a fill that passed says Filled and approved, with each answer, its source and round, and no Submit", async () => {
  const fields = [answered("First Name*", "profile", "Sam"), answered("Resume*", "resume", "sam.pdf")];
  const page = await open(fill("done", null, "can_start", { verdict: "approved", fields }), { url: `/jobs/${ID}?tab=live` });
  const text = live(page).textContent;
  assert.match(text, /Filled and approved/);
  assert.match(text, /Every filled field was checked and approved\. Nothing was sent\./);
  assert.match(text, /First Name\*FilledSamYour profile, round 1/);
  assert.match(text, /sam\.pdfYour résumé, round 1/);
  assert.equal(page.doc.body.querySelectorAll("button").filter((b) => /submit/i.test(b.textContent)).length, 0);
  await page.unmount();
});

test("a fill that needs you lists the failed fields first, each with its reason, and says what stopped the check", async () => {
  const fields = [
    answered("First Name*", "profile", "Sam"),
    answered("Why us?*", "write", "<b>Because</b>", "It does not say why this company."),
  ];
  const session = { verdict: "needs_you", round: 2, problem: "limit_reached", fields };
  const page = await open(fill("done", null, "can_start", session), { url: `/jobs/${ID}?tab=live` });
  const text = live(page).textContent;
  assert.match(text, /Needs you/);
  assert.match(text, /today's writing limit is reached/);
  assert.ok(text.indexOf("Why us?") < text.indexOf("First Name"));
  assert.match(text, /<b>Because<\/b>Written by Claude, round 1It does not say why this company\./);
  await page.unmount();
});

test("the job page has Apply and Take back, and the Live tab follows the press", async () => {
  const page = await open(undefined, { job: { applyQueue: "can_add", stage: "found" } });
  const button = page.doc.body.querySelectorAll("button").find((b) => b.textContent === "Apply");
  button.focus();
  await page.click(button);
  await page.click(button);
  const sent = page.requests.filter((r) => r.url === `/api/jobs/${ID}/queue`);
  assert.equal(sent.length, 1);
  const queued = { ...application().job, updatedAt: "2027-01-01T00:00:00.000Z" };
  await page.answer(`/api/jobs/${ID}/queue`, 200, queued);
  assert.ok(button.textContent === "Take back");
  assert.ok(page.doc.activeElement === button);
  await page.answer(`/api/jobs/${ID}/fill`, 200, fill("opening"));
  assert.equal(tabs(page)[0].textContent, "Live");
  await page.click(button);
  await page.answer(`/api/jobs/${ID}/take-back`, 500);
  assert.match(page.doc.body.querySelector(".toast").textContent, /Couldn't take back/);
  await page.unmount();
});

test("the state line shines while the Writer writes, and not while the cover letter is waited for", async () => {
  const writing = await open(fill("opening", null, "can_start", { step: "writing", round: 1 }));
  assert.match(live(writing).textContent, /Writing the answers, round 1 of 2/);
  assert.equal(writing.doc.body.querySelectorAll(".shiny-text").length, 1);
  await writing.unmount();
  const opening = await open(fill("opening", null, "can_start", { step: null }));
  assert.match(live(opening).textContent, /Opening the form/);
  assert.equal(opening.doc.body.querySelectorAll(".shiny-text").length, 1);
  await opening.unmount();
  const letter = await open(fill("opening", null, "can_start", { step: "waiting_for_letter", round: 1 }));
  assert.match(live(letter).textContent, /Waiting for your cover letter, round 1 of 2/);
  assert.equal(letter.doc.body.querySelectorAll(".shiny-text").length, 0);
  await letter.unmount();
});

test("after the first read the Live tab offers Take control, and opening does not", async () => {
  const opening = await open(fill("opening"));
  assert.equal(opening.button("Take control"), undefined);
  assert.match(live(opening).textContent, /still being read/);
  await opening.unmount();
  const filling = await open(fill("filling", null, "can_start", { step: "filling" }));
  assert.ok(filling.button("Take control"));
  assert.match(live(filling).textContent, /Click into the form to take control/);
  await filling.unmount();
});

test("a finished fill whose check never ran, with every field filled, names no field left", async () => {
  const fields = [answered("First Name*", "profile", "Sam"), answered("Resume*", "resume", "sam.pdf")];
  const page = await open(fill("done", null, "can_start", { verdict: "needs_you", problem: "model_failed", fields }), { url: `/jobs/${ID}?tab=live` });
  const text = live(page).textContent;
  assert.doesNotMatch(text, /cannot be finished here/);
  assert.match(text, /Apply in your own browser\./);
  await page.unmount();
});
