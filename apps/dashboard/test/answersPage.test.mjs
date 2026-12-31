// The application answers on the real app routes: React's client renders into the fake DOM, and the test answers each
// request. An input is changed by calling the handler React was given, because the fake DOM has no typing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import answersSample from "../../../packages/api/samples/answers.json" with { type: "json" };
import profileSample from "../../../packages/api/samples/profile.json" with { type: "json" };
import profileSaved from "../../../packages/api/samples/profile-saved.json" with { type: "json" };
import { build } from "vite";
import { createApp, createRenderer, hasInput, visibleText } from "./render.mjs";

const NONE = { answers: [] };
const answered = (question, country, ...values) => ({
  question,
  country,
  reply: { state: "answered", values },
  savedAt: "2026-12-20T09:30:00.000Z",
});
const declined = (question, country) => ({
  question,
  country,
  reply: { state: "declined" },
  savedAt: "2026-12-20T09:30:00.000Z",
});

let app;
let samples;

before(async () => {
  samples = await createRenderer({ samples: true });
  app = await createApp();
});

after(async () => {
  await app.close();
  await samples.close();
});

// The Profile page with a saved profile, and the answers given.
async function open(answers = NONE, status = 200, options = {}) {
  const page = await app.mount("/profile", options);
  // Under StrictMode a first request is made and dropped, and only the one still waited for is answered.
  const answer = page.answer;
  page.answer = (...args) => {
    for (const request of page.requests) if (request.init.signal?.aborted) request.done = true;
    return answer(...args);
  };
  await page.answer("/api/profile", 200, profileSample);
  await page.answer("/api/answers", status, answers);
  if (page.requests.some((request) => request.url === "/api/delegated-submit" && !request.done)) {
    await page.answer("/api/delegated-submit", 200, { mode: "off", masterOn: false });
  }
  page.text = () => page.doc.body.textContent;
  page.byId = (id) => page.doc.getElementById(id);
  page.press = (name) => page.act(() => { page.button(name).click(); });
  page.change = (element, event = {}) =>
    page.act(() => { page.props(element).onChange({ target: event }); });
  page.submit = () =>
    page.act(() => { page.props(page.doc.body.querySelector("form")).onSubmit({ preventDefault() {} }); });
  page.sent = () => page.requests.filter((r) => r.init.method === "POST");
  page.body = () => JSON.parse(page.sent().at(-1).init.body);
  // The option of a question with this label.
  page.option = (key, label) =>
    page.byId(`aq-${key}`).closest("fieldset").querySelectorAll("label").find((l) => l.textContent === label)
      .querySelector("input");
  page.addCountry = async (code) => {
    await page.change(page.byId("aq-add-country"), { value: code });
    await page.press("Add");
  };
  return page;
}

const controls = (page) => page.doc.body.querySelector("form").querySelectorAll("input, textarea");

test("nothing is chosen in advance, and saving without a change sends nothing", async () => {
  const page = await open();
  assert.match(page.text(), /Application answers/);
  assert.match(page.text(), /No countries added yet/);
  const rows = page.doc.body.querySelectorAll("dl.answers-values").flatMap((list) => list.querySelectorAll("dd"));
  assert.equal(rows.length, 14);
  assert.ok(rows.every((row) => row.textContent === "Not answered yet"));

  await page.press("Edit answers");
  assert.match(page.text(), /Blank means you have not answered yet\./);
  assert.match(page.text(), /0 answered, 0 prefer not to say, 14 not answered/);
  assert.match(page.text(), /Saved for later use\. Job screening does not read these yet\./);
  assert.ok(controls(page).every((control) => !page.props(control).checked));
  assert.ok(controls(page).every((control) => (page.props(control).value ?? "") === "" || control.tagName !== "TEXTAREA"));
  assert.equal(page.byId("aq-start_availability").value, "");
  assert.equal(page.props(page.byId("aq-add-country")).value, "", "no country is suggested");
  assert.equal(page.doc.body.querySelectorAll('[role="group"]').length, 0, "no country has been added");
  assert.equal(page.button("Upload a new résumé"), undefined, "one form at a time");

  await page.submit();
  assert.equal(page.sent().length, 0);
  assert.ok(page.button("Edit answers"));
  await page.unmount();
});

test("answered, prefer not to say and not answered read differently", async () => {
  const page = await open({ answers: [answered("relocate", null, "no"), declined("gender", "US")] });
  const value = (label) =>
    page.doc.body.querySelectorAll("dt").find((dt) => dt.textContent === label).parentNode.querySelector("dd")
      .textContent;
  assert.equal(value("Are you willing to relocate?"), "No");
  assert.equal(value("Gender"), "Prefer not to say");
  assert.equal(value("Race"), "Not answered yet");
  await page.unmount();
});

test("a save sends each change with what was loaded, and announces it", async () => {
  const page = await open({ answers: [answered("relocate", null, "yes"), declined("gender", "US")] });
  await page.press("Edit answers");
  await page.change(page.option("relocate", "No"));
  await page.press("Clear: Gender");
  assert.equal(page.doc.activeElement, page.byId("aq-gender.US"), "the focus stays with the question");
  assert.equal(page.button("Clear: Gender"), undefined);
  await page.change(page.option("work_arrangement", "Remote"));
  await page.change(page.option("work_arrangement", "Prefer not to say"));
  assert.equal(page.props(page.option("work_arrangement", "Remote")).checked, false);
  await page.change(page.option("work_arrangement", "Hybrid"));
  assert.equal(page.props(page.option("work_arrangement", "Prefer not to say")).checked, false);
  await page.tick(400);
  assert.match(page.text(), /2 answered, 0 prefer not to say, 12 not answered/);

  await page.submit();
  assert.match(page.text(), /Saving your answers/);
  assert.equal(page.mood(), "work");
  await page.submit();
  assert.equal(page.sent().length, 1, "a second press sends nothing");
  assert.deepEqual(page.body().changes, [
    { question: "work_arrangement", country: null, from: null, to: { state: "answered", values: ["hybrid"] } },
    { question: "relocate", country: null, from: { state: "answered", values: ["yes"] }, to: { state: "answered", values: ["no"] } },
    { question: "gender", country: "US", from: { state: "declined" }, to: null },
  ]);
  await page.answer("/api/answers", 200, { answers: [answered("relocate", null, "no")] });
  assert.match(page.text(), /Answers saved/);
  assert.equal(page.mood(), "talk");
  assert.ok(page.button("Edit answers"));
  assert.equal(page.window.listeners.get("beforeunload")?.size ?? 0, 0);
  await page.unmount();
});

test("prefer not to say hides the typed text and unchecking it brings the text back", async () => {
  const page = await open();
  await page.press("Edit answers");
  const text = () => page.byId("aq-start_availability");
  await page.change(text(), { value: "In May" });
  const box = () => page.option("start_availability", "Prefer not to say");
  await page.change(box());
  assert.notEqual(text().getAttribute("hidden"), null);
  await page.change(box());
  assert.equal(text().getAttribute("hidden"), null);
  assert.equal(text().value, "In May");
  await page.unmount();
});

test("adding a country focuses its first question, and removing one leaves the focus nearby", async () => {
  const page = await open();
  await page.press("Edit answers");
  await page.addCountry("DE");
  assert.equal(page.doc.activeElement, page.byId("aq-work_authorized.DE"));
  assert.match(page.text(), /Do you need sponsorship now to work in Germany\?/);
  assert.equal(page.byId("aq-add-country").querySelectorAll("option").some((o) => o.textContent === "Germany"), false);
  await page.addCountry("US");
  await page.press("Remove Germany");
  assert.equal(page.doc.activeElement, page.byId("aq-undo-DE"));
  await page.press("Remove United States");
  assert.equal(page.doc.activeElement, page.byId("aq-undo-US"));
  await page.addCountry("FR");
  await page.submit();
  assert.equal(page.sent().length, 0, "a country left blank saves nothing");
  assert.doesNotMatch(page.text(), /France/);
  await page.unmount();
});

test("a removed country can be put back with what it held", async () => {
  const page = await open({ answers: [answered("sponsorship_now", "DE", "no")] });
  await page.press("Edit answers");
  await page.change(page.byId("aq-pay_expectation.DE"), { value: "EUR 90,000" });
  await page.press("Remove Germany");
  assert.match(page.text(), /Germany is removed\. Save answers to delete its saved answers\./);
  assert.equal(page.byId("aq-pay_expectation.DE"), null);
  await page.press("Undo removing Germany");
  assert.equal(page.doc.activeElement, page.byId("aq-remove-DE"));
  assert.equal(page.byId("aq-pay_expectation.DE").value, "EUR 90,000");

  await page.press("Remove Germany");
  await page.addCountry("DE");
  assert.equal(page.doc.activeElement, page.byId("aq-work_authorized.DE"));
  assert.equal(page.byId("aq-pay_expectation.DE").value, "EUR 90,000");

  await page.press("Remove Germany");
  await page.submit();
  assert.deepEqual(page.body().changes, [
    { question: "sponsorship_now", country: "DE", from: { state: "answered", values: ["no"] }, to: null },
  ]);
  await page.unmount();
});

test("Add with no country chosen says so", async () => {
  const page = await open();
  await page.press("Edit answers");
  await page.press("Add");
  const select = page.byId("aq-add-country");
  assert.equal(page.doc.activeElement, select);
  assert.equal(select.getAttribute("aria-describedby"), "aq-add-country-error");
  assert.equal(page.byId("aq-add-country-error").textContent, "Choose a country first.");
  await page.change(select, { value: "DE" });
  assert.equal(page.byId("aq-add-country-error"), null);
  assert.equal(select.getAttribute("aria-describedby"), null);
  await page.unmount();
});

// Every way out of the form: what is pressed, then what the server says if the answers are asked for again. `lands` is
// the control the focus is left on.
const typed = async (page) => {
  await page.change(page.byId("aq-start_availability"), { value: "In May" });
  await page.submit();
};
const unclear = async (page) => {
  await typed(page);
  await page.answer("/api/answers", 500, {});
  await page.press("Cancel");
  await page.press("Discard changes");
};
const stale = async (page) => {
  await typed(page);
  await page.answer("/api/answers", 409, { code: "answers_changed", message: "x" });
  await page.press("Load the saved answers");
};
const EXITS = [
  ["Cancel", (page) => page.press("Cancel"), undefined, "Edit answers"],
  ["Save with nothing changed", (page) => page.submit(), undefined, "Edit answers"],
  [
    "Save",
    async (page) => {
      await typed(page);
      await page.answer("/api/answers", 200, NONE);
    },
    undefined,
    "Edit answers",
  ],
  ["Cancel after an unclear save", unclear, [200, NONE], "Edit answers"],
  ["Cancel after an unclear save, offline", unclear, [500, {}], "Retry"],
  ["Load the saved answers", stale, [200, NONE], "Edit answers"],
  ["Load the saved answers, failing", stale, [500, {}], "Retry"],
];

for (const strict of [false, true]) {
  const mode = strict ? " in StrictMode" : "";
  for (const [name, leave, reply, lands] of EXITS) {
    test(`${name} comes back to the answers section${mode}`, async () => {
      const page = await open(NONE, 200, { strict });
      const section = () => page.byId("answers-title").closest("section");
      await page.press("Edit answers");
      await leave(page);
      if (reply !== undefined) {
        assert.match(section().textContent, /Loading your answers/);
        assert.ok(section().scrollCalls > 0, "the loading text is brought into view");
        section().scrollCalls = 0;
        await page.answer("/api/answers", ...reply);
      }
      assert.ok(section().scrollCalls > 0, "the section is brought into view");
      assert.equal(page.doc.activeElement, page.button(lands));
      await page.unmount();
    });
  }
}

test("Retry after a failed load lands on the answers it loaded", async () => {
  const page = await open({}, 500);
  const section = page.byId("answers-title").closest("section");
  assert.equal(section.scrollCalls ?? 0, 0, "opening the page does not move it");
  await page.press("Retry");
  await page.answer("/api/answers", 200, NONE);
  assert.ok(section.scrollCalls > 0);
  assert.equal(page.doc.activeElement, page.button("Edit answers"));
  await page.unmount();
});

test("a control moved to while the answers load keeps the focus", async () => {
  const page = await open();
  await page.press("Edit answers");
  await stale(page);
  const section = page.byId("answers-title").closest("section");
  const other = page.button("Edit");
  await page.act(() => { other.focus(); });
  section.scrollCalls = 0;
  await page.answer("/api/answers", 200, NONE);
  assert.equal(page.doc.activeElement, other);
  assert.equal(section.scrollCalls, 0);
  await page.unmount();
});

test("the section stops short of the toolbar, so the focus ring is whole", () => {
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  assert.match(css, /\.answers-section \{\s*scroll-margin-top: 16px;/);
});

test("cancelling after a save with no clear answer asks the server again", async () => {
  const page = await open();
  await page.press("Edit answers");
  await page.change(page.byId("aq-start_availability"), { value: "In May" });
  await page.submit();
  await page.answer("/api/answers", 500, {});
  await page.press("Cancel");
  await page.press("Discard changes");
  assert.doesNotMatch(page.text(), /In May/);
  await page.answer("/api/answers", 200, { answers: [answered("start_availability", null, "In May")] });
  assert.match(page.text(), /In May/);
  assert.equal(page.doc.activeElement, page.button("Edit answers"));
  await page.unmount();
});

test("a refused save moves to the question it names, with the message linked to it", async () => {
  const page = await open();
  await page.press("Edit answers");
  await page.addCountry("US");
  await page.change(page.byId("aq-pay_expectation.US"), { value: "SSN 123-45-6789" });
  await page.submit();
  await page.answer("/api/answers", 400, {
    code: "invalid_request",
    message: "pay_expectation.US: Remove the ID or passport number. AxoFlow does not keep them.",
  });
  const field = page.byId("aq-pay_expectation.US");
  assert.equal(page.doc.activeElement, field);
  assert.equal(field.getAttribute("aria-describedby"), "aq-pay_expectation.US-error");
  assert.match(page.byId("aq-pay_expectation.US-error").textContent, /does not keep them/);
  assert.equal(field.value, "SSN 123-45-6789");
  await page.unmount();
});

test("a stale save keeps what was typed and offers the saved answers", async () => {
  const page = await open();
  await page.press("Edit answers");
  await page.change(page.byId("aq-start_availability"), { value: "In May" });
  await page.submit();
  await page.answer("/api/answers", 409, { code: "answers_changed", message: "x" });
  assert.match(page.text(), /changed since you loaded them/);
  assert.equal(page.byId("aq-start_availability").value, "In May");
  await page.press("Load the saved answers");
  await page.answer("/api/answers", 200, { answers: [answered("start_availability", null, "In June")] });
  assert.match(page.text(), /In June/);
  await page.unmount();
});

test("unsaved answers survive a visit to Jobs, and leaving or cancelling asks first", async () => {
  const page = await open();
  await page.press("Edit answers");
  await page.change(page.byId("aq-start_availability"), { value: "In May" });
  assert.equal(page.window.listeners.get("beforeunload").size, 1);
  await page.go("Jobs");
  await page.go("Profile and criteria");
  assert.equal(page.byId("aq-start_availability").value, "In May");
  await page.press("Cancel");
  assert.match(page.text(), /Discarding throws away what you have not saved\./);
  await page.press("Discard changes");
  assert.ok(page.button("Edit answers"));
  assert.equal(page.window.listeners.get("beforeunload").size, 0);
  await page.unmount();
});

test("a save with no reply in 30 seconds keeps the answers", async (t) => {
  const limits = [];
  t.mock.method(AbortSignal, "timeout", (ms) => {
    const controller = new AbortController();
    limits.push({ ms, controller });
    return controller.signal;
  });
  const page = await open();
  await page.press("Edit answers");
  await page.change(page.byId("aq-start_availability"), { value: "In May" });
  await page.submit();
  assert.equal(limits.at(-1).ms, 30_000);
  await page.act(() => { limits.at(-1).controller.abort(); });
  assert.match(page.text(), /The answers were not saved\. Try again\./);
  assert.equal(page.byId("aq-start_availability").value, "In May");
  await page.unmount();
});

test("a load that fails is said, and is not an empty section", async () => {
  for (const [status, body, message] of [
    [500, {}, /Couldn't load your answers\./],
    [403, {}, /not allowed to use the dashboard/],
    [200, { answers: [{ question: "relocate" }] }, /Couldn't load your answers\./],
  ]) {
    const page = await open(body, status);
    assert.match(page.text(), message);
    assert.match(page.text(), /priya-raman\.pdf/, "the saved profile still shows");
    assert.doesNotMatch(page.text(), /Not answered yet/);
    assert.equal(page.button("Edit answers"), undefined);
    await page.press("Retry");
    await page.answer("/api/answers", 200, NONE);
    assert.ok(page.button("Edit answers"));
    await page.unmount();
  }
});

test("with no profile there is no answers section and no request for it", async () => {
  const page = await app.mount("/profile");
  await page.answer("/api/profile", 200, { profile: null, resumeReading: "ready" });
  assert.equal(page.requests.some((r) => r.url === "/api/answers"), false);
  assert.doesNotMatch(page.doc.body.textContent, /Application answers/);
  await page.unmount();
});

test("the sample build shows invented answers of all three states, read-only", () => {
  const html = samples.html("/profile");
  const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
  const text = visibleText(main);
  assert.match(text, /Application answers/);
  assert.match(text, /Example Staffing Co/);
  assert.match(text, /Prefer not to say/);
  assert.match(text, /Not answered yet/);
  assert.match(visibleText(html), /Sample data/);
  assert.doesNotMatch(main, /<button/);
  assert.equal(hasInput(main), false);
});

test("an API build holds none of the invented answers", async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const before = process.env.VITE_AXOFLOW_DATA;
  delete process.env.VITE_AXOFLOW_DATA;
  try {
    const built = await build({ root, configFile: path.join(root, "vite.config.ts"), logLevel: "silent", build: { write: false } });
    const code = [built].flat().flatMap((result) => result.output).map((file) => file.code ?? "").join("");
    assert.match(code, /Application answers/);
    for (const entry of answersSample.answers.filter((e) => e.question === "excluded_companies")) {
      assert.ok(!code.includes(entry.reply.values[0]), "no sample answer is in the API build");
    }
  } finally {
    if (before !== undefined) process.env.VITE_AXOFLOW_DATA = before;
  }
});

test("options and new rows are 44 pixels high below 900, and the rows wrap", () => {
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  const narrow = css.slice(css.indexOf("@media (max-width: 899px)"));
  assert.match(narrow, /\.opt \{\s*min-height: 44px;/);
  assert.match(css, /\.answers-values dd \{[^}]*overflow-wrap: anywhere;/);
});

test("cancelling the answers form does not announce an earlier profile save again", async () => {
  const page = await open();
  await page.press("Edit");
  await page.submit();
  await page.answer("/api/profile", 200, profileSaved);
  await page.answer("/api/answers", 200, NONE);
  assert.match(page.text(), /Profile saved/);
  await page.press("Edit answers");
  await page.press("Cancel");
  assert.ok(page.button("Edit answers"));
  assert.doesNotMatch(page.text(), /Profile saved/);
  await page.unmount();
});
