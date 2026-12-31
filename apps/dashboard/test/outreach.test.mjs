// Outreach preview: invented jobs, page-memory drafts, no send and no Outlook.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { createApp, createRenderer, visibleText } from "./render.mjs";

const css = readFileSync(new URL("../src/features/outreach/outreach.css", import.meta.url), "utf8");
const PASTE = "Riley Chen — Engineering manager at Oak & Pine\nHiring for a platform team. Prefers a short note.";
const FORBIDDEN = ["Northwind Analytics", "Priya Raman", "Cedar Analytics", "Harbor Notes", "Save to Outlook drafts"];
const JOB = { id: "preview-outreach-1", company: "Oak & Pine", title: "Platform engineer" };
const NAMES = ["Oak & Pine", "Riverbend Labs", "Maple Circuit", "Riley Chen", "Samira Holt"];

async function outreachApi() {
  return import("../src/features/outreach/previewOutreach.ts");
}

let live;
let samples;
let app;

before(async () => {
  live = await createRenderer({ samples: false });
  samples = await createRenderer({ samples: true });
  app = await createApp();
});

after(async () => {
  await live?.close();
  await samples?.close();
  await app?.close();
});

function assertNoForbidden(text) {
  for (const name of FORBIDDEN) {
    assert.equal(text.includes(name), false, name);
  }
}

test("Outreach loaded page shows the preview label, paste form, invented jobs, and no send", () => {
  const html = live.html("/outreach");
  const text = visibleText(html);
  assert.match(text, /Preview, sample data/);
  assert.doesNotMatch(html, />Sample data</);
  assert.match(text, /Who is it for/);
  assert.match(text, /Profile text/);
  assert.match(text, /Job to mention/);
  assert.match(text, /AxoFlow does not open LinkedIn/);
  assert.match(text, /Draft email/);
  assert.match(text, /Recent drafts/);
  assert.match(text, /Oak & Pine/);
  assert.match(text, /Riley Chen/);
  assert.doesNotMatch(text, /Run now/);
  assert.doesNotMatch(text, /Ask Axo/);
  assertNoForbidden(text);
  assert.match(text, /Riverbend Labs/);
  assert.match(text, /Maple Circuit/);
});

test("the sample site Outreach page is the same preview, still labelled Preview, sample data", () => {
  const text = visibleText(samples.html("/outreach"));
  assert.match(text, /Preview, sample data/);
  assert.match(text, /Draft email/);
  assert.match(text, /Oak & Pine/);
  assertNoForbidden(text);
});

test("Outreach loading, empty drafts, and error keep the preview label", async () => {
  const loading = await live.component("/src/features/outreach/OutreachPage.tsx", "OutreachStateView", {
    state: { status: "loading" },
    retry: () => undefined,
  }, "/outreach");
  assert.match(visibleText(loading), /Preview, sample data/);
  assert.doesNotMatch(visibleText(loading), /Oak & Pine/);

  const { PREVIEW_OUTREACH_JOBS } = await outreachApi();
  const empty = await live.component("/src/features/outreach/OutreachPage.tsx", "OutreachStateView", {
    state: {
      status: "ready",
      value: { jobs: PREVIEW_OUTREACH_JOBS, drafts: [] },
      loadedAt: 0,
      refreshFailed: false,
    },
    retry: () => undefined,
  }, "/outreach");
  assert.match(visibleText(empty), /Preview, sample data/);
  assert.match(visibleText(empty), /No recent drafts/);

  const failed = await live.component("/src/features/outreach/OutreachPage.tsx", "OutreachStateView", {
    state: { status: "failed", failure: "failed" },
    retry: () => undefined,
  }, "/outreach");
  assert.match(visibleText(failed), /Preview, sample data/);
  assert.match(visibleText(failed), /Couldn't load this page/);
  assert.match(failed, />Retry</);
  assert.doesNotMatch(visibleText(failed), /Oak & Pine/);
});

test("the draft uses only facts from the paste and the chosen invented job", async () => {
  const { PREVIEW_OUTREACH_JOBS, draftFromPaste } = await outreachApi();
  const job = PREVIEW_OUTREACH_JOBS[0];
  const draft = draftFromPaste(PASTE, job);
  assert.equal(draft.to, "Riley Chen");
  assert.match(draft.subject, /Platform engineer/);
  assert.match(draft.body, /Riley/);
  assert.match(draft.body, /Oak & Pine/);
  assert.match(draft.body, /platform team/);
  assert.doesNotMatch(draft.body, /six years/);
  assert.doesNotMatch(draft.body, /Northgate/);
  assert.doesNotMatch(draft.body, /Alex/);
  for (const claim of draft.claims) {
    assert.equal(PASTE.includes(claim.text) || `${job.company} ${job.title}`.includes(claim.text) || claim.text.includes(job.title), true, claim.text);
  }
  const alone = draftFromPaste(PASTE, undefined);
  assert.doesNotMatch(alone.subject, /Platform engineer/);
  assert.match(alone.body, /Oak & Pine/);
});

test("Home, Jobs, a job page, and Profile show no Outreach fixture names", () => {
  for (const page of ["/", "/jobs", "/profile", "/jobs/12"]) {
    const text = visibleText(live.html(page));
    assert.doesNotMatch(text, /Preview, sample data/, page);
    for (const name of NAMES) {
      assert.equal(text.includes(name), false, `${page} ${name}`);
    }
  }
});

test("narrow-window press targets on Outreach are at least 44px", () => {
  assert.match(css, /@media \(max-width: 899px\) \{[\s\S]*\.outreach-page \.btn,[\s\S]*min-height:\s*44px;/);
  assert.match(css, /@media \(max-width: 899px\) \{[\s\S]*\.outreach-page \.inp,[\s\S]*min-height:\s*44px;/);
});

test("Draft email, Copy, and I sent it stay in page memory and send no request", async () => {
  const page = await app.mount("/outreach");
  assert.equal(page.requests.length, 0, "Outreach requests nothing");
  const paste = page.doc.getElementById("outreach-paste");
  assert.ok(paste, "profile paste field");
  await page.act(() => {
    page.props(paste).onChange({ target: { value: PASTE } });
  });
  const job = page.doc.getElementById("outreach-job");
  assert.ok(job, "job picker");
  await page.act(() => {
    page.props(job).onChange({ target: { value: JOB.id } });
  });
  await page.click(page.button("Draft email"));
  await page.tick(500);
  const drafted = page.doc.body.textContent;
  assert.match(drafted, /Riley Chen/);
  assert.match(drafted, /Platform engineer/);
  assert.match(drafted, /Copy/);
  assert.doesNotMatch(drafted, /Save to Outlook drafts/);
  assert.equal(page.button("Send"), undefined);
  assert.equal(page.requests.length, 0, "Draft email sends no request");

  await page.click(page.button("Copy"));
  assert.equal(page.requests.length, 0, "Copy sends no request");

  const sent = page.button("I sent it");
  assert.ok(sent, "I sent it");
  await page.click(sent);
  assert.match(page.doc.body.textContent, /preview/i);
  assert.equal(page.requests.length, 0, "I sent it sends no request");

  await page.go("Home");
  await page.go("Outreach");
  assert.doesNotMatch(page.doc.body.textContent, /Sent by you in this preview/);
  assert.equal(page.doc.getElementById("outreach-paste")?.value ?? "", "");
  await page.unmount();
});

test("Outreach fixture lists stay off the jobs cache names used by Home", async () => {
  const { PREVIEW_OUTREACH_DRAFTS, PREVIEW_OUTREACH_JOBS } = await outreachApi();
  assert.equal(PREVIEW_OUTREACH_DRAFTS.length > 0, true);
  for (const job of PREVIEW_OUTREACH_JOBS) {
    assert.equal(FORBIDDEN.includes(job.company), false, job.company);
  }
});
