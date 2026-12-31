// The Live tab's missing-answer cards. Every job and answer here is invented.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import applicationFound from "../../../packages/api/samples/application-found.json" with { type: "json" };
import takeOverSample from "../../../packages/api/samples/take-over.json" with { type: "json" };
import { fillField } from "./fillField.mjs";
import { createApp } from "./render.mjs";

let app;
before(async () => { app = await createApp(); });
after(async () => { await app.close(); });

const ID = applicationFound.job.id;
const application = {
  ...applicationFound,
  job: { ...applicationFound.job, platform: "greenhouse", stage: "shortlisted", applyQueue: "started" },
};

let sessions = 0;
const held = (fields, more = {}) => ({
  offer: "can_start",
  host: "job-boards.greenhouse.io",
  session: {
    id: `1-${++sessions}`, state: "done", reason: null, startedAt: "2026-12-26T12:00:00.000Z", step: null, round: 1,
    verdict: "needs_you", problem: null, canTakeOver: true, heldUntil: "2026-12-26T12:30:00.000Z", takeOver: null,
    formVersion: 1, formRead: true, canShare: false, share: null, personEdited: false, fields, ...more,
  },
});

async function open(answer) {
  const page = await app.mount(`/jobs/${ID}?tab=live`);
  await page.answer(`/api/jobs/${ID}`, 200, application);
  await page.answer(`/api/jobs/${ID}/fill`, 200, answer);
  if (page.requests.some((request) => request.url === "/api/delegated-submit" && !request.done)) {
    await page.answer("/api/delegated-submit", 200, { mode: "off", masterOn: false });
  }
  return page;
}

const live = (page) => page.doc.body.querySelectorAll("div").find((d) => d.getAttribute("data-tab") === "live");

test("a held needs-you fill shows cards for empty fields this job can fill, not for search or files", async () => {
  const fields = [
    fillField({ key: "f1", label: "First Name*", status: "filled", answer: "Sam", source: "profile", round: 1 }),
    fillField({ key: "f2", label: "Why us?*", required: true, status: "left_for_you", note: "question", kind: "long_text", control: "textarea" }),
    fillField({ key: "f3", label: "Country*", status: "left_for_you", note: "choice", kind: "choice", control: "select", options: ["Canada", "United States"] }),
    fillField({ key: "f4", label: "City*", status: "left_for_you", note: "no_match", kind: "choice", control: "combobox" }),
    fillField({ key: "f5", label: "Resume*", status: "left_for_you", note: "file", kind: "file", control: "file" }),
    fillField({ key: "f6", label: "Website", required: false, status: "left_for_you", note: "not_in_profile" }),
    fillField({ key: "f7", label: "Why us?*", required: true, status: "left_for_you", note: "question" }),
    fillField({ key: "f8", label: "Follow-up", status: "left_for_you", note: "not_needed" }),
    fillField({
      key: "f9", label: "Teams*", status: "left_for_you", note: "choice", kind: "choice", control: "select",
      multiple: true, options: ["A", "B", "C", "D", "E", "F", "G"],
    }),
    fillField({ key: "f10", label: "Agree*", status: "left_for_you", note: "choice", kind: "choice", control: "checkbox", options: ["Yes"] }),
    fillField({
      key: "f11", label: "Office*", status: "left_for_you", note: "choice", kind: "choice", control: "select",
      options: ["A", "B", "C", "D", "E", "F", "G"],
    }),
  ];
  const page = await open(held(fields));
  const text = live(page).textContent;
  assert.match(text, /Needs your answer/);
  assert.match(text, /Why us\?\*/);
  assert.match(text, /These answers go into this form. They are not saved for later jobs./);
  assert.ok(page.button("Fill these"));
  assert.ok(page.button("Canada"));
  assert.equal(page.doc.body.querySelectorAll("input").filter((el) => el.getAttribute("aria-label") === "Country*").length, 0);
  assert.match(text, /Left for you: no search result is your city/);
  assert.ok(page.button("Show matches"));
  assert.match(text, /Optional fields/);
  assert.doesNotMatch(text, /answer bank/);
  assert.doesNotMatch(text, /Send to the Writer/);
  assert.equal(live(page).querySelectorAll("textarea").length, 1);
  assert.equal([...live(page).querySelectorAll("label")].filter((el) => el.textContent === "Why us?*").length, 2);
  assert.equal([...live(page).querySelectorAll("label")].some((el) => el.textContent === "Follow-up"), false);
  assert.ok(live(page).querySelector("details.missdrop"));
  assert.equal(live(page).querySelector("select[multiple]"), null);
  assert.match(text, /Agree\*/);
  assert.ok(live(page).querySelector(".misscheck"));
  const cards = [...live(page).querySelectorAll(".misscard")].map((card) => card.textContent);
  assert.ok(cards.findIndex((card) => card.includes("Why us?*")) < cards.findIndex((card) => card.includes("Website")));
  assert.equal(cards.some((card) => card.includes("First Name*")), false);
  assert.equal(cards.some((card) => card.includes("City*")), true);
  assert.equal(cards.some((card) => card.includes("Resume*")), false);
  assert.ok([...live(page).querySelectorAll("select")].some((el) => el.getAttribute("id") === "miss-f11"));
  assert.equal(page.button("G"), undefined);
  await page.unmount();
});

test("Fill these does not send a search key until a match is picked", async () => {
  const fields = [
    fillField({ key: "f3", label: "Country*", status: "left_for_you", note: "choice", kind: "choice", control: "select", options: ["Canada", "United States"] }),
    fillField({ key: "f4", label: "City*", status: "left_for_you", note: "no_match", kind: "choice", control: "combobox" }),
  ];
  const page = await open(held(fields));
  const cards = [...live(page).querySelectorAll(".misscard")].map((card) => card.textContent);
  assert.equal(cards.some((card) => card.includes("City*")), true);
  await page.click(page.button("Canada"));
  await page.click(page.button("Fill these"));
  const sent = page.requests.find((r) => r.url === `/api/jobs/${ID}/fill/answers`);
  assert.equal(JSON.parse(sent.init.body).answers.some((answer) => answer.key === "f4"), false);
  await page.answer(`/api/jobs/${ID}/fill/answers`, 200, held(fields));
  await page.unmount();
});

test("Show matches lists the live option texts, and Fill these sends the pick", async () => {
  const fields = [
    fillField({ key: "f4", label: "City*", status: "left_for_you", note: "no_match", kind: "choice", control: "combobox" }),
  ];
  const answer = held(fields);
  const page = await open(answer);
  const box = page.doc.getElementById("miss-f4");
  await page.act(() => { page.props(box).onChange({ target: { value: "Chicago" } }); });
  await page.click(page.button("Show matches"));
  const asked = page.requests.find((r) => r.url === `/api/jobs/${ID}/fill/matches`);
  assert.equal(asked.init.body, JSON.stringify({ formVersion: 1, key: "f4", query: "Chicago" }));
  await page.answer(`/api/jobs/${ID}/fill/matches`, 200, {
    options: ["Chicago, Illinois, United States", "Chicago Heights, Illinois, United States"],
    reason: null,
  });
  await page.answer(`/api/jobs/${ID}/fill`, 200, answer);
  assert.ok(page.button("Chicago, Illinois, United States"));
  assert.equal(page.requests.filter((r) => r.url.endsWith("/fill/answers")).length, 0);
  await page.click(page.button("Chicago, Illinois, United States"));
  await page.click(page.button("Fill these"));
  const sent = page.requests.find((r) => r.url === `/api/jobs/${ID}/fill/answers`);
  assert.equal(sent.init.body, JSON.stringify({
    formVersion: 1,
    answers: [{ key: "f4", picked: "Chicago, Illinois, United States" }],
  }));
  await page.answer(`/api/jobs/${ID}/fill/answers`, 200, answer);
  await page.unmount();
});

test("Show matches with no result says so, and a guessed string is not sent", async () => {
  const fields = [
    fillField({ key: "f4", label: "City*", status: "left_for_you", note: "no_match", kind: "choice", control: "combobox" }),
  ];
  const answer = held(fields);
  const page = await open(answer);
  const box = page.doc.getElementById("miss-f4");
  await page.act(() => { page.props(box).onChange({ target: { value: "Nowhere" } }); });
  await page.click(page.button("Show matches"));
  await page.answer(`/api/jobs/${ID}/fill/matches`, 200, { options: [], reason: "no_match" });
  await page.answer(`/api/jobs/${ID}/fill`, 200, answer);
  assert.match(live(page).textContent, /The page showed no match/);
  await page.click(page.button("Fill these"));
  assert.equal(page.requests.filter((r) => r.url.endsWith("/fill/answers")).length, 0);
  assert.match(live(page).textContent, /Answer at least one field/);
  await page.unmount();
});

test("choosing an option selects it on the card and does not fill the form until Fill these", async () => {
  const fields = [
    fillField({ key: "f3", label: "Country*", status: "left_for_you", note: "choice", kind: "choice", control: "select", options: ["Canada", "United States"] }),
  ];
  const page = await open(held(fields));
  await page.click(page.button("Canada"));
  assert.equal(page.button("Canada").getAttribute("aria-pressed"), "true");
  assert.equal(page.requests.filter((r) => r.url.endsWith("/fill/answers")).length, 0);
  await page.click(page.button("Fill these"));
  const sent = page.requests.find((r) => r.url === `/api/jobs/${ID}/fill/answers`);
  assert.equal(sent.init.body, JSON.stringify({ formVersion: 1, answers: [{ key: "f3", choose: ["Canada"] }] }));
  await page.answer(`/api/jobs/${ID}/fill/answers`, 200, held(fields));
  await page.unmount();
});

test("when every required field is filled the tab says the form is complete and offers Submit it myself", async () => {
  const fields = [
    fillField({ key: "f1", label: "First Name*", status: "filled", answer: "Sam", source: "profile", round: 1 }),
    fillField({ key: "f6", label: "Website", required: false, status: "left_for_you", note: "not_in_profile" }),
  ];
  const page = await open(held(fields));
  const text = live(page).textContent;
  assert.match(text, /The form is complete. Submit it myself to review and submit./);
  assert.doesNotMatch(text, /approved by the Approver/);
  assert.ok(page.button("Submit it myself"));
  await page.unmount();
});

test("the sample build holds no missing-answer cards and no Fill these", async () => {
  const samples = await createApp({ samples: true });
  const page = await samples.mount(`/jobs/${ID}?tab=live`);
  assert.equal(page.button("Fill these"), undefined);
  assert.equal(page.button("Show matches"), undefined);
  assert.equal(page.requests.length, 0);
  await page.unmount();
  await samples.close();
});

test("Submit it myself with unsent drafts asks first, and confirming discards them", async () => {
  const fields = [
    fillField({ key: "f2", label: "Why us?*", required: true, status: "left_for_you", note: "question", kind: "long_text", control: "textarea" }),
  ];
  const page = await open(held(fields));
  const box = live(page).querySelector("textarea");
  await page.act(() => { page.props(box).onChange({ target: { value: "A draft that is not filled yet." } }); });
  await page.click(page.button("Submit it myself"));
  assert.match(live(page).textContent, /Submit unlocks for this form/);
  assert.match(live(page).textContent, /The answers you have not filled in will not be put on the form/);
  assert.equal(page.requests.filter((r) => r.url.endsWith("/fill/take-over")).length, 0);
  await page.click(page.button("Cancel"));
  assert.equal(live(page).querySelector("textarea").value, "A draft that is not filled yet.");
  await page.click(page.button("Submit it myself"));
  const confirm = live(page).querySelector('[aria-label="Submit it myself"]');
  await page.click([...confirm.querySelectorAll("button")].find((button) => button.textContent === "Submit it myself"));
  assert.equal(page.requests.filter((r) => r.url.endsWith("/fill/take-over")).length, 1);
  await page.unmount();
});

test("Submit it myself is refused while Fill these is running, and the tab says the form is being filled", async () => {
  const fields = [
    fillField({ key: "f2", label: "Why us?*", required: true, status: "left_for_you", note: "question", kind: "long_text", control: "textarea" }),
  ];
  const page = await open(held(fields));
  const box = live(page).querySelector("textarea");
  await page.act(() => { page.props(box).onChange({ target: { value: "Ready to fill." } }); });
  await page.click(page.button("Fill these"));
  assert.match(live(page).textContent, /The form is being filled/);
  assert.equal(page.button("Submit it myself").getAttribute("aria-disabled"), "true");
  assert.match(live(page).textContent, /Wait for Fill these to finish/);
  await page.click(page.button("Submit it myself"));
  assert.equal(page.requests.filter((r) => r.url.endsWith("/fill/take-over")).length, 0);
  await page.answer(`/api/jobs/${ID}/fill/answers`, 200, held(fields));
  await page.answer(`/api/jobs/${ID}/fill`, 200, held(fields));
  assert.notEqual(page.button("Submit it myself").getAttribute("aria-disabled"), "true");
  await page.click(page.button("Submit it myself"));
  const confirm = live(page).querySelector('[aria-label="Submit it myself"]');
  await page.click([...confirm.querySelectorAll("button")].find((button) => button.textContent === "Submit it myself"));
  assert.equal(page.requests.filter((r) => r.url.endsWith("/fill/take-over")).length, 1);
  await page.unmount();
});

test("Fill these with no answer says so, and a refused Fill these shows why", async () => {
  const fields = [
    fillField({ key: "empty1", label: "Why us?*", required: true, status: "left_for_you", note: "question", kind: "long_text", control: "textarea" }),
  ];
  const page = await open(held(fields));
  await page.click(page.button("Fill these"));
  assert.match(live(page).textContent, /Answer at least one field/);
  assert.equal(page.requests.filter((r) => r.url.endsWith("/fill/answers")).length, 0);
  const box = live(page).querySelector("textarea");
  await page.act(() => { page.props(box).onChange({ target: { value: "Ready." } }); });
  await page.click(page.button("Fill these"));
  await page.answer(`/api/jobs/${ID}/fill/answers`, 409, { error: "fill_changed", message: "The fill has moved on." });
  assert.match(live(page).textContent, /This form has moved on/);
  await page.answer(`/api/jobs/${ID}/fill`, 200, held(fields, { formVersion: 2 }));
  assert.doesNotMatch(live(page).textContent, /This form has moved on/);
  assert.ok(page.button("Fill these"));
  await page.unmount();
});

test("after take-over the missing-answer cards hide and stay hidden on a later open", async () => {
  const fields = [
    fillField({ key: "take1", label: "Why us?*", required: true, status: "left_for_you", note: "question", kind: "long_text", control: "textarea" }),
  ];
  const page = await open(held(fields));
  assert.ok(page.button("Submit it myself"));
  await page.click(page.button("Submit it myself"));
  const confirm = live(page).querySelector('[aria-label="Submit it myself"]');
  await page.click([...confirm.querySelectorAll("button")].find((button) => button.textContent === "Submit it myself"));
  assert.equal(page.requests.some((r) => r.url.endsWith("/fill/take-over")), true, page.requests.map((r) => r.url).join(","));
  await page.answer(`/api/jobs/${ID}/fill/take-over`, 200, {
    ...takeOverSample,
    fill: held(fields, { state: "taken_over", canTakeOver: true, takeOver: { connected: true, sends: "none", blocked: null, idleSoon: false } }),
  });
  assert.equal(page.button("Fill these"), undefined);
  assert.doesNotMatch(live(page).textContent, /Needs your answer/);
  await page.unmount();
  const again = await open(held(fields, { state: "taken_over", canTakeOver: true, takeOver: { connected: false, sends: "none", blocked: null, idleSoon: false } }));
  assert.equal(again.button("Fill these"), undefined);
  await again.unmount();
});

test("a revealed follow-up appears as a card after Fill these", async () => {
  const before = [
    fillField({ key: "f2", label: "Why us?*", required: true, status: "left_for_you", note: "question", kind: "long_text", control: "textarea" }),
  ];
  const after = [
    fillField({ key: "f2", label: "Why us?*", required: true, status: "filled", answer: "Because.", source: "you", round: 1, kind: "long_text", control: "textarea" }),
    fillField({ key: "f11", label: "Which team?*", required: true, status: "left_for_you", note: "question" }),
  ];
  const page = await open(held(before));
  const box = live(page).querySelector("textarea");
  await page.act(() => { page.props(box).onChange({ target: { value: "Because." } }); });
  await page.click(page.button("Fill these"));
  await page.answer(`/api/jobs/${ID}/fill/answers`, 200, held(after, { formVersion: 2 }));
  await page.answer(`/api/jobs/${ID}/fill`, 200, held(after, { formVersion: 2 }));
  assert.match(live(page).textContent, /Which team\?\*/);
  assert.match(live(page).textContent, /Needs your answer/);
  await page.unmount();
});

test("a closed hold says to apply in your own browser and offers no Fill these", async () => {
  const page = await open({
    offer: "can_start",
    host: "job-boards.greenhouse.io",
    session: {
      id: "1-1", state: "ended", reason: "parked", startedAt: "2026-12-26T12:00:00.000Z", step: null, round: 1,
      verdict: "needs_you", problem: null, canTakeOver: false, heldUntil: null, takeOver: null, formVersion: 1, formRead: true, canShare: false, share: null, personEdited: false,
      fields: [fillField({ key: "f2", label: "Why us?*", status: "left_for_you", note: "question" })],
    },
  });
  assert.match(live(page).textContent, /Apply in your own browser/);
  assert.equal(page.button("Fill these"), undefined);
  await page.unmount();
});

test("a radio and an already-read menu each have a choice card", async () => {
  const fields = [
    fillField({
      key: "rad1", label: "Shift*", status: "left_for_you", note: "choice", kind: "choice", control: "radio",
      options: ["Day", "Night"],
    }),
    fillField({
      key: "menu1", label: "Office*", status: "left_for_you", note: "choice", kind: "choice", control: "combobox",
      options: ["Austin", "Remote"],
    }),
  ];
  const page = await open(held(fields));
  assert.ok(page.button("Day"));
  assert.ok(page.button("Night"));
  assert.ok(page.button("Austin"));
  assert.ok(page.button("Remote"));
  assert.equal(live(page).querySelectorAll("textarea").length, 0);
  assert.equal([...live(page).querySelectorAll("input")].filter((el) => el.getAttribute("type") === "text").length, 0);
  await page.unmount();
});

test("a checkbox group allows several picks", async () => {
  const fields = [
    fillField({
      key: "grp1", label: "Teams*", status: "left_for_you", note: "choice", kind: "choice", control: "checkbox",
      multiple: true, options: ["Red", "Blue"],
    }),
  ];
  const page = await open(held(fields));
  await page.click(page.button("Red"));
  await page.click(page.button("Blue"));
  assert.equal(page.button("Red").getAttribute("aria-pressed"), "true");
  assert.equal(page.button("Blue").getAttribute("aria-pressed"), "true");
  await page.click(page.button("Fill these"));
  const sent = page.requests.find((r) => r.url === `/api/jobs/${ID}/fill/answers`);
  assert.deepEqual(JSON.parse(sent.init.body).answers, [{ key: "grp1", choose: ["Red", "Blue"] }]);
  await page.answer(`/api/jobs/${ID}/fill/answers`, 200, held(fields));
  await page.unmount();
});

test("after Fill these the Live tab asks for the picture again", async () => {
  const fields = [
    fillField({ key: "pic1", label: "Why us?*", required: true, status: "left_for_you", note: "question", kind: "long_text", control: "textarea" }),
  ];
  const page = await open(held(fields));
  const before = page.requests.filter((r) => r.url.startsWith(`/api/jobs/${ID}/fill/frame`)).length;
  const box = live(page).querySelector("textarea");
  await page.act(() => { page.props(box).onChange({ target: { value: "Because." } }); });
  await page.click(page.button("Fill these"));
  await page.answer(`/api/jobs/${ID}/fill/answers`, 200, held(fields, { formVersion: 2 }));
  await page.answer(`/api/jobs/${ID}/fill`, 200, held(fields, { formVersion: 2 }));
  const after = page.requests.filter((r) => r.url.startsWith(`/api/jobs/${ID}/fill/frame`)).length;
  assert.ok(after > before);
  await page.unmount();
});

test("a failed multi-select with more than six options starts with the worker's picks", async () => {
  const fields = [
    fillField({
      key: "many1", label: "Teams*", status: "left_for_you", note: "choice", kind: "choice", control: "select",
      multiple: true, options: ["A", "B", "C", "D", "E", "F", "G"], answer: "A, C", reason: "The form did not take this.",
    }),
  ];
  const page = await open(held(fields));
  const boxes = [...live(page).querySelectorAll("input")].filter((el) => page.props(el).type === "checkbox");
  assert.equal(boxes.filter((el) => page.props(el).checked).length, 2);
  await page.unmount();
});

test("a filling form shows no missing-answer cards", async () => {
  const page = await open({
    offer: "can_start",
    host: "job-boards.greenhouse.io",
    session: {
      id: "1-1", state: "filling", reason: null, startedAt: "2026-12-26T12:00:00.000Z", step: "filling", round: 1,
      verdict: null, problem: null, canTakeOver: false, heldUntil: null, takeOver: null, formVersion: 1, formRead: true, canShare: false, share: null, personEdited: false,
      fields: [fillField({ key: "f2", label: "Why us?", status: "waiting" })],
    },
  });
  assert.equal(page.button("Fill these"), undefined);
  await page.unmount();
});
