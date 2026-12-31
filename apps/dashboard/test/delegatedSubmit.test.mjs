// Ask AxoFlow to submit and the dry-run check (ADR-0078). Invented jobs only. A sample build has none of this.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import applicationFound from "../../../packages/api/samples/application-found.json" with { type: "json" };
import profileSample from "../../../packages/api/samples/profile.json" with { type: "json" };
import { fillField } from "./fillField.mjs";
import { createApp, createRenderer, visibleText } from "./render.mjs";

const ID = applicationFound.job.id;
const application = {
  ...applicationFound,
  job: { ...applicationFound.job, platform: "greenhouse", stage: "shortlisted", applyQueue: "started" },
};
const fill = {
  offer: "can_start",
  host: "job-boards.greenhouse.io",
  session: {
    id: "1-1", state: "done", reason: null, startedAt: "2026-12-26T12:00:00.000Z", step: null, round: 1,
    verdict: "approved", problem: null, canTakeOver: true, heldUntil: null, takeOver: null, formVersion: 1,
    formRead: true, canShare: true, share: null, personEdited: false,
    fields: [fillField({ key: "f1", label: "First Name*", status: "filled" })],
  },
};

let app;
let samples;
before(async () => {
  app = await createApp();
  samples = await createRenderer({ samples: true });
});
after(async () => {
  await app.close();
  await samples.close();
});

test("account off shows no Ask and no dry-run check", async () => {
  const page = await app.mount(`/jobs/${ID}?tab=live`);
  await page.answer(`/api/jobs/${ID}`, 200, application);
  await page.answer(`/api/jobs/${ID}/fill`, 200, fill);
  await page.answer("/api/delegated-submit", 200, { mode: "off", masterOn: false });
  assert.equal(page.button("Ask AxoFlow to submit"), undefined);
  assert.equal(page.button("Check the form (dry run)"), undefined);
  await page.unmount();
});

test("account dry_run shows the check with the master switch off", async () => {
  const page = await app.mount(`/jobs/${ID}?tab=live`);
  await page.answer(`/api/jobs/${ID}`, 200, application);
  await page.answer(`/api/jobs/${ID}/fill`, 200, fill);
  await page.answer("/api/delegated-submit", 200, { mode: "dry_run", masterOn: false });
  assert.ok(page.button("Check the form (dry run)"));
  assert.equal(page.button("Ask AxoFlow to submit"), undefined);
  await page.unmount();
});

test("account on with master off hides Ask", async () => {
  const page = await app.mount(`/jobs/${ID}?tab=live`);
  await page.answer(`/api/jobs/${ID}`, 200, application);
  await page.answer(`/api/jobs/${ID}/fill`, 200, fill);
  await page.answer("/api/delegated-submit", 200, { mode: "on", masterOn: false });
  assert.equal(page.button("Ask AxoFlow to submit"), undefined);
  await page.unmount();
});

test("Profile holds the real delegated-submit setting", async () => {
  const page = await app.mount("/profile");
  await page.answer("/api/profile", 200, profileSample);
  await page.answer("/api/answers", 200, { answers: [] });
  await page.answer("/api/delegated-submit", 200, { mode: "off", masterOn: false });
  assert.match(page.doc.body.textContent, /Ask AxoFlow to submit/);
  assert.match(page.doc.body.textContent, /This setting is real/);
  assert.doesNotMatch(page.doc.body.textContent, /Preview, sample data/);
  await page.unmount();
});

test("after a click the Live tab asks whether the application went through", async () => {
  const page = await app.mount(`/jobs/${ID}?tab=live`);
  await page.answer(`/api/jobs/${ID}`, 200, application);
  await page.answer(`/api/jobs/${ID}/fill`, 200, {
    ...fill,
    session: { ...fill.session, delegated: { asking: true, finish: false, unsent: false } },
  });
  await page.answer("/api/delegated-submit", 200, { mode: "on", masterOn: false });
  assert.match(page.doc.body.textContent, /Did the application go through\?/);
  assert.equal(page.button("Ask AxoFlow to submit"), undefined);
  assert.equal(page.button("Fill again"), undefined);
  await page.unmount();
});

test("a sample build has no Ask, no dry-run check and no setting write", () => {
  const job = samples.html(`/jobs/${ID}?tab=live`);
  assert.doesNotMatch(visibleText(job), /Ask AxoFlow to submit|Check the form \(dry run\)/);
  const profile = samples.html("/profile");
  assert.doesNotMatch(visibleText(profile), /This setting is real/);
});
