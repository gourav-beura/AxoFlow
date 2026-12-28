// Taking over a filling form from the dashboard (docs/adr/0065-take-over.md). Every job and employer here is invented.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import applicationFound from "../../../packages/api/samples/application-found.json" with { type: "json" };
import takeOverSample from "../../../packages/api/samples/take-over.json" with { type: "json" };
import { alertsBetween, needsYou } from "../src/components/fills.ts";
import {
  createPointer,
  createSender,
  inBox,
  keyOf,
  pagePoint,
  screenSize,
} from "../src/features/application/takeOverInput.ts";
import { rowText } from "../src/features/home/fillingRows.ts";
import { createApp } from "./render.mjs";

let app;
before(async () => { app = await createApp(); });
after(async () => { await app.close(); });

const ID = applicationFound.job.id;
const application = (job = {}) => ({
  ...applicationFound,
  job: { ...applicationFound.job, platform: "greenhouse", stage: "shortlisted", applyQueue: "started", ...job },
});
const fill = (state, more = {}) => ({
  offer: "can_start",
  host: "job-boards.greenhouse.io",
  session: {
    id: "1-1", state, reason: null, startedAt: "2026-12-26T12:00:00.000Z", step: null, round: 1, verdict: null,
    problem: null, canTakeOver: state !== "ended", heldUntil: null, takeOver: null, fields: [], ...more,
  },
});
const held = fill("needs_you", { reason: "captcha", heldUntil: "2026-12-26T12:30:00.000Z" });
const taken = (sends = "none", more = {}) =>
  fill("taken_over", { takeOver: { connected: true, sends, blocked: null, idleSoon: false, ...more } });

async function open(answer, job) {
  const page = await app.mount(`/jobs/${ID}?tab=live`);
  await page.answer(`/api/jobs/${ID}`, 200, application(job));
  await page.answer(`/api/jobs/${ID}/fill`, 200, answer);
  return page;
}

const sent = (page, path) => page.requests.filter((r) => r.url === `/api/jobs/${ID}/${path}`);
const text = (page) => page.doc.body.textContent;

async function takeOver(page) {
  await page.click(page.button("Take over"));
  assert.match(text(page), /Handing you the form/);
  await page.answer(`/api/jobs/${ID}/fill/take-over`, 200, { ...takeOverSample, fill: taken() });
}

test("a held form offers Take over, how long it is held, and a Stop that says it closes the form", async () => {
  const page = await open(held);
  assert.ok(page.button("Take over"));
  assert.ok(page.button("Stop and close the form"));
  assert.match(text(page), /Held until /);
  assert.match(text(page), /Take over and do the check yourself/);
  await page.unmount();

  const filling = await open(fill("filling", { canTakeOver: false }));
  assert.equal(filling.button("Take over"), undefined);
  await filling.unmount();
});

test("taking over sends the screen's size, says who is in control, and renews the connection", async () => {
  const page = await open(held);
  await takeOver(page);
  const [request] = sent(page, "fill/take-over");
  const size = JSON.parse(request.init.body);
  assert.ok(size.width >= 320 && size.height >= 200, request.init.body);
  assert.match(text(page), /You.re in control\. AxoFlow has stopped\./);
  assert.match(text(page), /Submit sends your application to the employer\./);
  assert.match(text(page), /Shift\+Escape returns to AxoFlow/);
  assert.equal(sent(page, "fill/renew").length, 1);
  assert.equal(sent(page, "fill/renew")[0].init.body, JSON.stringify({ control: takeOverSample.control }));
  await page.answer(`/api/jobs/${ID}/fill/renew`, 200, { input: takeOverSample.input });
  await page.tick(5_000);
  assert.equal(sent(page, "fill/renew").length, 2);

  // A renewal with no answer says that the form is held, and the next one that is answered takes it back.
  await page.answer(`/api/jobs/${ID}/fill/renew`, 503, { code: "fill_unavailable", message: "No answer." });
  assert.match(text(page), /Reconnecting\. Your form is held for 30 minutes\./);
  await page.tick(5_000);
  await page.answer(`/api/jobs/${ID}/fill/renew`, 200, { input: takeOverSample.input });
  assert.doesNotMatch(text(page), /Reconnecting\. Your form/);

  // Another device took control: this one says so and can take it back.
  await page.tick(5_000);
  await page.answer(`/api/jobs/${ID}/fill/renew`, 409, { code: "control_moved", message: "Moved." });
  assert.match(text(page), /Control moved to another device\./);
  await page.unmount();
});

test("after a send it asks, and a job is recorded as not submitted only on a second press", async () => {
  const page = await open(taken("sent"));
  assert.ok(page.button("Take over here"));
  assert.match(text(page), /Did you submit it\?/);
  await page.click(page.button("It didn’t go through"));
  assert.match(text(page), /can lead to applying twice/);
  assert.equal(sent(page, "submit-outcome").length, 0);
  await page.click(page.button("It didn’t go through"));
  assert.equal(sent(page, "submit-outcome")[0].init.body, JSON.stringify({ answer: "not_submitted" }));
  await page.unmount();
});

test("the unanswered question stands above the tabs once the form is closed, and yes says when you submitted", async () => {
  const page = await open(
    fill("ended", { takeOver: { connected: false, sends: "sent", blocked: null, idleSoon: false } }),
    { takeOver: "asked" },
  );
  assert.match(text(page), /What you typed is gone\./);
  assert.doesNotMatch(text(page), /What you typed is gone\. Nothing was sent\./);
  assert.equal(page.doc.body.querySelectorAll("button").filter((b) => b.textContent === "Yes, I submitted it").length, 1);
  await page.click(page.button("Yes, I submitted it"));
  assert.equal(sent(page, "submit-outcome")[0].init.body, JSON.stringify({ answer: "submitted" }));
  await page.answer(`/api/jobs/${ID}/submit-outcome`, 200, {
    ...application().job, stage: "submitted", takeOver: "submitted", submittedAt: "2026-12-26T12:10:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
  });
  assert.match(text(page), /You submitted this on .+\. No confirmation email has been checked\./);
  assert.doesNotMatch(text(page), /Did you submit it\?/);
  await page.unmount();
});

test("Stop while you have the form asks first", async () => {
  const page = await open(held);
  await takeOver(page);
  await page.click(page.button("Stop and close the form"));
  assert.match(text(page), /Close this form\? What you typed is lost\./);
  assert.equal(sent(page, "fill/control").length, 0);
  await page.click(page.button("Keep it"));
  assert.doesNotMatch(text(page), /Close this form\?/);
  await page.click(page.button("Stop and close the form"));
  await page.click(page.button("Close the form"));
  assert.equal(sent(page, "fill/control")[0].init.body, JSON.stringify({ action: "stop" }));
  await page.unmount();
});

test("a take-over that failed says that nothing changed, and a blocked request and the idle limit are said", async () => {
  const page = await open(held);
  await page.click(page.button("Take over"));
  await page.answer(`/api/jobs/${ID}/fill/take-over`, 500, { code: "internal", message: "No." });
  assert.match(text(page), /Couldn.t take over\. Nothing changed\./);
  await page.unmount();

  const blocked = await open(taken("none", { blocked: "cdn.example.com", idleSoon: true }));
  assert.match(text(blocked), /AxoFlow blocked a request this form needs, to cdn\.example\.com\./);
  await blocked.unmount();
});

test("the sample build holds no take-over and no request for one", async () => {
  const samples = await createApp({ samples: true });
  const page = await samples.mount(`/jobs/${ID}?tab=live`);
  assert.equal(page.button("Take over"), undefined);
  assert.equal(page.requests.length, 0);
  await page.unmount();
  await samples.close();
});

test("a point on the shown picture is the point of the page it shows", () => {
  const box = { left: 10, top: 20, width: 640, height: 400 };
  const picture = { width: 1280, height: 800 };
  assert.deepEqual(pagePoint({ x: 330, y: 220 }, box, picture), { x: 640, y: 400 });
  assert.deepEqual(pagePoint({ x: 0, y: 999 }, box, picture), { x: 0, y: 799 });
  assert.equal(pagePoint({ x: 1, y: 1 }, box, { width: 0, height: 0 }), null);
  assert.deepEqual(screenSize(200, 5_000), { width: 320, height: 1_600 });
  assert.ok(inBox({ x: 5, y: 5 }, [{ x: 0, y: 0, width: 10, height: 10 }]));
  assert.ok(!inBox({ x: 11, y: 5 }, [{ x: 0, y: 0, width: 10, height: 10 }]));
});

test("every key goes to the page but Shift+Escape, and the text box reports what was typed", () => {
  const key = (name, more = {}) => keyOf({ key: name, shiftKey: false, ctrlKey: false, metaKey: false, ...more });
  assert.equal(key("Escape", { shiftKey: true }), "leave");
  assert.deepEqual(key("Escape"), { kind: "key", key: "Escape", shift: false, ctrl: false });
  assert.deepEqual(key("Tab", { shiftKey: true }), { kind: "key", key: "Tab", shift: true, ctrl: false });
  assert.deepEqual(key("a", { metaKey: true }), { kind: "key", key: "a", shift: false, ctrl: true });
  assert.equal(key("a"), undefined);
  assert.equal(key("v", { ctrlKey: true }), undefined, "paste is left to the text box");
  assert.equal(key("w", { ctrlKey: true }), undefined);
});

test("a mouse drags, a finger that stays presses, and one that moves scrolls", () => {
  const mouse = createPointer();
  assert.deepEqual(mouse.down({ x: 1, y: 1 }, false), [{ kind: "down", x: 1, y: 1 }]);
  assert.deepEqual(mouse.move({ x: 2, y: 3 }), [{ kind: "move", x: 2, y: 3 }]);
  assert.deepEqual(mouse.up({ x: 2, y: 3 }).events, [{ kind: "up", x: 2, y: 3 }]);
  assert.deepEqual(mouse.move({ x: 9, y: 9 }), [], "nothing without a button");

  const finger = createPointer();
  assert.deepEqual(finger.down({ x: 50, y: 200 }, true), []);
  assert.deepEqual(finger.move({ x: 52, y: 203 }), []);
  assert.deepEqual(finger.up({ x: 52, y: 203 }), {
    events: [{ kind: "down", x: 50, y: 200 }, { kind: "up", x: 50, y: 200 }], pressed: true,
  });
  finger.down({ x: 50, y: 200 }, true);
  assert.deepEqual(finger.move({ x: 50, y: 150 }), [{ kind: "wheel", x: 50, y: 200, dx: 0, dy: 50 }]);
  assert.deepEqual(finger.up({ x: 50, y: 150 }), { events: [], pressed: false });
});

test("input is sent once, in order, one request at a time, and what failed to send is not sent later", async () => {
  const batches = [];
  const answers = [];
  const sender = createSender((batch) => new Promise((resolve) => {
    batches.push(batch);
    answers.push(resolve);
  }));
  const seen = { width: 390, height: 700 };
  const settle = () => new Promise((resolve) => { setImmediate(resolve); });
  sender.push([{ kind: "text", text: "a" }], seen);
  sender.push([{ kind: "text", text: "b" }], seen);
  sender.push([{ kind: "text", text: "c" }], seen);
  assert.equal(batches.length, 1, "one in flight");
  answers[0](true);
  await settle();
  assert.deepEqual(batches[1], { seq: 2, seen, events: [{ kind: "text", text: "bc" }] });
  sender.push([{ kind: "text", text: "typed while away" }], seen);
  answers[1](false);
  await settle();
  assert.equal(batches.length, 2, "what waited is dropped");
  sender.push([{ kind: "key", key: "Tab", shift: false, ctrl: false }], seen);
  assert.equal(batches[2].seq, 3);
  answers[2](true);
});

test("Filling now says who has the form, and a question counts as needing you", () => {
  const row = { jobId: "1", state: "taken_over", startedAt: "a", verdict: "needs_you", question: false, connected: true };
  assert.equal(rowText(row), "You’re in control");
  assert.equal(rowText({ ...row, connected: false }), "Held for you");
  assert.equal(needsYou(row), false);
  const asked = { ...row, question: true };
  assert.equal(rowText(asked), "Did you submit it?");
  assert.equal(needsYou(asked), true);
  assert.deepEqual(alertsBetween([row], [asked]).map((alert) => alert.kind), ["needs-you"]);
  assert.deepEqual(alertsBetween([asked], [asked]), []);
});
