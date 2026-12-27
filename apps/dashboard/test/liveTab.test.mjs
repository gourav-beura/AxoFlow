// The job page's Live tab (ADR-0062): when it shows and opens, its presses, and when the picture is asked for. Every
// job and employer here is invented.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import applicationFound from "../../../packages/api/samples/application-found.json" with { type: "json" };
import { setVisibility } from "./fakeDom.mjs";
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
  { label: "First Name*", required: true, status: "filled", note: null },
  { label: "LinkedIn", required: false, status: "already_there", note: null },
  { label: "Why us?", required: false, status: "left_for_you", note: "question" },
  { label: "<b>Resume</b>", required: true, status: "left_for_you", note: "file" },
];
const fill = (state, reason = null, offer = "can_start") => ({
  offer,
  host: "job-boards.greenhouse.io",
  session: state === null ? null : { id: "1-1", state, reason, startedAt: "2026-12-26T12:00:00.000Z", fields: FIELDS },
});

async function open(answer, { job, url = `/jobs/${ID}` } = {}) {
  const page = await app.mount(url);
  await page.answer(`/api/jobs/${ID}`, 200, application(job));
  if (answer !== undefined) await page.answer(`/api/jobs/${ID}/fill`, 200, answer);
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
  assert.equal(page.button("Take over"), undefined);
  await page.unmount();
});

test("a finished fill does not take the page, says what is left, and offers Fill again", async () => {
  const page = await open(fill("done"));
  assert.equal(chosen(page), "Job description");
  const text = live(page).textContent;
  assert.match(text, /Your contact details are in\. Nothing was sent\. 2 fields are left for you\./);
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
