// The job page's letter (ADR-0061): each state, approve, ask again, take back, what is announced, and the faster reload
// while a letter is being written. Every job and letter here is invented.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import applicationFound from "../../../packages/api/samples/application-found.json" with { type: "json" };
import { createApp } from "./render.mjs";

let app;

before(async () => { app = await createApp(); });
after(async () => { await app.close(); });

const URL = "/api/jobs/j_040";

const sentence = (text, evidence = [], startsParagraph = false) => ({
  text,
  evidence: evidence.map(([phrase, place]) => ({ phrase, place })),
  startsParagraph,
});

const LETTER = {
  greeting: "Dear Lumen Pay team,",
  sentences: [
    sentence("I am applying for the Platform Engineer role.", [], true),
    sentence("At Northwind I migrated 40 services.", [["migrated 40 services", "Experience: Engineer, Northwind"]], true),
    sentence("I would like to talk."),
  ],
  name: "Sam Example",
  comment: null,
  writtenAt: "2026-12-21T06:45:00Z",
  approvedAt: null,
  profileChanged: false,
  postingChanged: false,
};

const STAGES = {
  queued_before: "shortlisted",
  writing: "shortlisted",
  fact_check: "drafted",
  reviewing: "drafted",
  waiting_approval: "awaiting_approval",
  approved: "ready",
  needs_you: "needs_you",
};

function page(state, { writing = {}, job = {}, letter, passed = true, findings = [], minute = 0 } = {}) {
  const checked = !["queued_before", "writing", "fact_check", "reviewing"].includes(state);
  const shown = letter === undefined ? (checked ? LETTER : null) : letter;
  return {
    ...applicationFound,
    job: {
      ...applicationFound.job,
      id: "j_040",
      company: "Lumen Pay",
      stage: STAGES[state],
      applyQueue: state === "queued_before" ? "queued" : "started",
      updatedAt: `2026-12-21T07:${String(minute).padStart(2, "0")}:00Z`,
      briefVersion: shown === null && findings.length === 0 ? null : 3,
      writing: { state, round: 1, blocked: null, nextAt: null, timeZone: "America/Chicago", problem: null, ...writing },
      ...job,
    },
    brief:
      shown === null && findings.length === 0
        ? null
        : {
            version: 3,
            answers: [],
            factCheck: { passed, unsupportedClaims: passed ? [] : findings },
            review: passed ? { verdict: findings.length === 0 ? "PASS" : "CHANGES", findings } : null,
            resume: null,
            ...(shown === null ? {} : { letter: shown }),
          },
  };
}

async function open(body) {
  const view = await app.mount("/jobs/j_040");
  await view.answer(URL, 200, body);
  return view;
}

const content = (view) => view.doc.getElementById("content").textContent;
const announced = (view) => view.doc.body.querySelector('[aria-live="polite"]').textContent;
const toast = (view) => view.doc.body.querySelector(".toast")?.textContent ?? "";
const comment = (view) => view.doc.body.querySelector("input.comment");
const type = (view, text) => view.act(() => { view.props(comment(view)).onChange({ target: { value: text } }); });
const posted = (view, url) => view.requests.filter((request) => request.url === url && request.init.method === "POST");

test("a letter that waits is shown with its claims, its checks and the three actions", async () => {
  const view = await open(page("waiting_approval"));
  const text = content(view);
  for (const words of [
    "Dear Lumen Pay team,",
    "I would like to talk.",
    "Best regards,",
    "Sam Example",
    "Fact check: pass",
    "Reviewer: pass",
    "Fact check: 1 claim, 1 found in your profile",
    "Experience: Engineer, Northwind",
    "Only you can approve. AxoFlow can't send applications yet.",
    "Waiting for you",
  ]) assert.ok(text.includes(words), words);
  for (const name of ["Approve the letter", "Ask again", "Take back", "Copy"]) assert.ok(view.button(name), name);
  assert.equal(view.mood(), "talk");
});

test("approve names the version on the screen, then says that nothing was sent", async () => {
  const view = await open(page("waiting_approval"));
  await view.click(view.button("Approve the letter"));
  await view.click(view.button("Approving"));
  const [request, second] = posted(view, "/api/approvals");
  assert.deepEqual(JSON.parse(request.init.body), { approvals: [{ jobId: "j_040", briefVersion: 3 }] });
  assert.equal(second, undefined);
  const approved = page("approved", { minute: 5 });
  await view.answer("/api/approvals", 200, { results: [{ jobId: "j_040", result: "approved", job: approved.job }] });
  assert.equal(announced(view), "Approved. Nothing has been sent.");
  assert.equal(toast(view), "Approved. Nothing has been sent.");
  assert.ok(content(view).includes("Approved. Nothing has been sent."));
  assert.equal(view.button("Approve the letter"), undefined);
  // The page is read again at once, and an older copy does not bring the button back.
  await view.answer(URL, 200, page("waiting_approval"));
  assert.equal(view.button("Approve the letter"), undefined);
  await view.tick(3_800);
  assert.equal(toast(view), "");
});

test("a letter that changed is refused, said so, and read again", async () => {
  const view = await open(page("waiting_approval"));
  await view.click(view.button("Approve the letter"));
  await view.answer("/api/approvals", 200, {
    results: [{ jobId: "j_040", result: "refused", error: { code: "brief_changed", message: "Changed." } }],
  });
  assert.equal(toast(view).startsWith("This letter changed. Read the new one before you approve."), true);
  assert.equal(view.requests.filter((request) => request.url === URL).length, 2);
});

test("ask again sends the comment, keeps it when it fails, and clears it when it works", async () => {
  const view = await open(page("waiting_approval"));
  await type(view, "Shorter, please.");
  await view.click(view.button("Ask again"));
  assert.deepEqual(JSON.parse(posted(view, `${URL}/send-back`)[0].init.body), { comment: "Shorter, please." });
  await view.answer(`${URL}/send-back`, 500, {});
  assert.ok(toast(view).startsWith("Couldn't ask again. Try again."));
  assert.equal(view.props(comment(view)).value, "Shorter, please.");
  await view.answer(URL, 200, page("waiting_approval"));
  await view.click(view.button("Ask again"));
  const writing = page("writing", { minute: 9 });
  await view.answer(`${URL}/send-back`, 200, writing.job);
  assert.ok(content(view).includes("Writing the letter"));
  await view.answer(URL, 200, writing);
  assert.equal(view.mood(), "work");
  assert.equal(comment(view), null);
});

test("while a letter is written or checked the page reloads every 5 seconds, then every 30", async () => {
  const view = await open(page("writing"));
  const reads = () => view.requests.filter((request) => request.url === URL).length;
  await view.tick(5_000);
  assert.equal(reads(), 2);
  await view.answer(URL, 200, page("reviewing", { minute: 1 }));
  assert.ok(content(view).includes("Reviewer is checking"));
  assert.equal(announced(view), "Reviewer is checking");
  await view.tick(5_000);
  await view.answer(URL, 200, page("waiting_approval", { minute: 2 }));
  assert.equal(announced(view), "Waiting for your approval");
  await view.tick(5_000);
  assert.equal(reads(), 3);
  await view.tick(25_000);
  assert.equal(reads(), 4);
});

test("a second round says that it came back, with the findings", async () => {
  const view = await open(page("writing", { writing: { round: 2 }, letter: null, passed: false, findings: ["\"Six years\" is not in your profile."] }));
  const text = content(view);
  assert.ok(text.includes("Back with findings, round 2"));
  assert.ok(text.includes("\"Six years\" is not in your profile."));
});

test("what stops a letter is said, and it is not called writing", async () => {
  const cases = [
    ["no_key", "This server has no Claude key, so no letter is written."],
    ["no_profile", "Save your profile so the Writer can write the letter."],
    ["no_description", "This posting has no description, so no letter can be written."],
    ["limit_reached", "Today's writing limit is reached. Writing goes on after midnight (America/Chicago)."],
    ["unavailable", "Claude can't be reached. Writing goes on later."],
  ];
  for (const [blocked, line] of cases) {
    const view = await open(page("writing", { writing: { blocked } }));
    assert.ok(content(view).includes(line), blocked);
    assert.ok(!content(view).includes("Writing the letter"), blocked);
    await view.unmount();
  }
});

test("a job that needs you shows why, and cannot be approved", async () => {
  const view = await open(
    page("needs_you", { writing: { problem: "Three letters had findings." }, findings: ["Sentence 2 is not in your profile."] }),
  );
  assert.ok(content(view).includes("Three letters had findings."));
  assert.ok(content(view).includes("Sentence 2 is not in your profile."));
  assert.equal(view.button("Approve the letter"), undefined);
  assert.ok(view.button("Ask again"));
  assert.ok(view.button("Take back"));
});

test("an older letter says what changed and can be written again", async () => {
  const view = await open(page("approved", { letter: { ...LETTER, profileChanged: true, postingChanged: true } }));
  assert.ok(content(view).includes("Written before your profile changed. Written before the posting changed."));
  await view.click(view.button("Write it again"));
  assert.deepEqual(JSON.parse(posted(view, `${URL}/send-back`)[0].init.body), { comment: "" });
});

test("a job queued before letters were written waits for Write the letter", async () => {
  const view = await open(page("queued_before"));
  assert.ok(content(view).includes("Queued before letters were written"));
  assert.equal(view.doc.body.querySelector(".queued-note"), null);
  await view.click(view.button("Write the letter"));
  assert.equal(posted(view, `${URL}/queue`).length, 1);
});

test("Copy puts the whole letter on the clipboard and says so", async () => {
  const written = [];
  const had = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const view = await open(page("waiting_approval"));
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { ...globalThis.navigator, clipboard: { writeText: async (text) => { written.push(text); } } },
  });
  try {
    await view.click(view.button("Copy"));
    assert.equal(
      written[0],
      "Dear Lumen Pay team,\n\nI am applying for the Platform Engineer role.\n\nAt Northwind I migrated 40 services. I would like to talk.\n\nBest regards,\nSam Example",
    );
    assert.ok(view.button("Copied"));
  } finally {
    Object.defineProperty(globalThis, "navigator", had);
  }
});

test("Home offers Review for a letter that waits, and says Apply started writing", async () => {
  const waiting = page("waiting_approval").job;
  const found = { ...applicationFound.job, id: "j_041", company: "Acme", stage: "found", applyQueue: "can_add", writing: null };
  const view = await app.mount("/");
  const list = (jobs) => ({
    jobs,
    pull: { on: true, titlesSaved: true, searched: true, running: null, lastFinished: { at: "2026-12-24T18:31:00.000Z", boardsRead: 1, boards: 1, newJobs: null }, againAt: null, nextAt: "2026-12-25T00:00:00.000Z", leftOutByLocation: 0, leftOutByOther: 0, notShown: 0 },
    scoring: { state: "idle", sent: 0, waiting: 0, stale: 0, nextAt: null },
    writing: { on: true },
  });
  await view.answer("/api/jobs", 200, list([waiting, found]));
  const review = view.doc.getElementById("content").querySelectorAll("a").find((link) => link.textContent === "Review");
  assert.match(review.getAttribute("href"), /^\/jobs\/j_040/);
  assert.equal(view.mood(), "talk");
  const apply = view.doc.body.querySelectorAll("button").find((button) => button.textContent === "Apply");
  await view.click(apply);
  const started = { ...page("writing", { minute: 3 }).job, id: "j_041", company: "Acme" };
  await view.answer("/api/jobs/j_041/queue", 200, started);
  assert.equal(view.doc.body.querySelector("[data-said]").textContent, "Queued. AxoFlow is writing a letter. Nothing is sent.");
});

const flashed = (view) => view.doc.body.querySelectorAll(".flash").map((element) => element.textContent);
const toasts = (view) => view.doc.body.querySelectorAll(".toast").map((element) => element.textContent);
const head = (view) => view.doc.body.querySelector("[data-letter-head]");

test("Take back says so once, moves to the new state's heading and keeps the Brief", async () => {
  const view = await open(page("waiting_approval"));
  await view.act(() => { view.button("Take back").focus(); });
  await view.click(view.button("Take back"));
  const found = { ...applicationFound.job, id: "j_040", company: "Lumen Pay", updatedAt: "2026-12-21T07:05:00Z", writing: null };
  await view.answer(`${URL}/take-back`, 200, found);
  const line = "Taken back. No letter is being written.";
  assert.equal(announced(view), line);
  assert.equal(toast(view), line);
  assert.equal(head(view).textContent, "Taken back");
  assert.equal(view.doc.activeElement, head(view));
  assert.equal(flashed(view).length, 1);
  await view.answer(URL, 200, { ...applicationFound, job: found, brief: null });
  assert.equal(head(view).textContent, "Taken back");
  assert.equal(view.doc.activeElement, head(view));
  assert.equal(view.doc.body.querySelector('[data-tab="history"]').getAttribute("hidden") !== null, true);
});

test("only the card that changed flashes, for 1.4 seconds", async () => {
  const view = await open(page("waiting_approval"));
  assert.deepEqual(flashed(view), []);
  await view.click(view.button("Approve the letter"));
  const approved = page("approved", { minute: 5 });
  await view.answer("/api/approvals", 200, { results: [{ jobId: "j_040", result: "approved", job: approved.job }] });
  assert.deepEqual(flashed(view), ["Approved. Nothing has been sent."]);
  await view.tick(1_400);
  assert.deepEqual(flashed(view), []);
});

test("an approval answered without the job reads the page again", async () => {
  const view = await open(page("waiting_approval"));
  await view.click(view.button("Approve the letter"));
  await view.answer("/api/approvals", 200, { results: [{ jobId: "j_040", result: "approved" }] });
  assert.equal(announced(view), "Approved. Nothing has been sent.");
  await view.answer(URL, 200, page("approved", { minute: 5 }));
  assert.ok(content(view).includes("Approved. Nothing has been sent."));
  assert.equal(view.button("Approve the letter"), undefined);
});

test("what is announced stands outside the part marked busy", async () => {
  const view = await open(page("reviewing"));
  const busy = view.doc.body.querySelector(".letter-part");
  assert.equal(busy.getAttribute("aria-busy"), "true");
  assert.equal(busy.contains(view.doc.body.querySelector('[aria-live="polite"]')), false);
});

test("Write it again keeps an unsent comment and alone says it is asking", async () => {
  const older = page("approved", { letter: { ...LETTER, profileChanged: true } });
  const view = await open(older);
  await type(view, "Mention Rust.");
  await view.click(view.button("Write it again"));
  assert.ok(view.button("Asking"));
  assert.ok(view.button("Ask again"), "the other button keeps its words");
  await view.answer(`${URL}/send-back`, 500, {});
  await view.answer(URL, 200, older);
  await view.click(view.button("Write it again"));
  await view.answer(`${URL}/send-back`, 200, page("writing", { minute: 9 }).job);
  await view.answer(URL, 200, page("waiting_approval", { minute: 10 }));
  assert.equal(view.props(comment(view)).value, "Mention Rust.");
});

test("a job that needs you asks again from the card with the findings", async () => {
  const view = await open(page("needs_you", { writing: { problem: "Three letters had findings." } }));
  const card = head(view).parentNode;
  assert.ok(card.textContent.includes("Three letters had findings."));
  assert.ok(card.contains(comment(view)));
  assert.equal(comment(view).getAttribute("placeholder"), "Add a comment for the Writer");
  assert.ok(card.contains(view.button("Ask again")));
  assert.equal(view.button("Ask again").getAttribute("class"), "btn pri");
  assert.equal(view.doc.body.querySelectorAll("input.comment").length, 1);
});

test("with nothing to approve the field does not start with Or", async () => {
  const view = await open(page("approved"));
  assert.equal(comment(view).getAttribute("placeholder"), "Send it back with a comment");
});

test("a failed press takes the place of the message about the one before it", async () => {
  const view = await open(page("waiting_approval"));
  await view.click(view.button("Approve the letter"));
  const approved = page("approved", { minute: 3 });
  await view.answer("/api/approvals", 200, { results: [{ jobId: "j_040", result: "approved", job: approved.job }] });
  await view.answer(URL, 200, approved);
  assert.equal(toasts(view).length, 1);
  await view.click(view.button("Ask again"));
  await view.answer(`${URL}/send-back`, 500, {});
  assert.equal(toasts(view).length, 1);
  assert.ok(toasts(view)[0].startsWith("Couldn't ask again."));
  await view.click(view.button("Dismiss"));
  assert.deepEqual(toasts(view), []);
});

test("a reload that removes the focused button keeps the focus in the letter", async () => {
  const view = await open(page("waiting_approval"));
  await view.act(() => { view.button("Approve the letter").focus(); });
  await view.tick(30_000);
  await view.answer(URL, 200, page("writing", { minute: 2 }));
  // Not assert.equal: printing two fake DOM elements that differ takes about a minute.
  assert.ok(view.doc.activeElement === head(view));
});

test("Copy is announced, and a blocked letter shows an icon and the way to the profile", async () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const view = await open(page("waiting_approval"));
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { ...globalThis.navigator, clipboard: { writeText: async () => {} } },
  });
  try {
    await view.click(view.button("Copy"));
    assert.ok(view.doc.body.querySelector('[role="status"].sr').textContent.includes("Letter copied."));
  } finally {
    Object.defineProperty(globalThis, "navigator", had);
  }
  await view.unmount();
  const blocked = await open(page("writing", { writing: { blocked: "no_profile" } }));
  const note = blocked.doc.body.querySelector(".note");
  assert.ok(note.querySelector("svg"));
  assert.equal(note.querySelector("a").getAttribute("href"), "/profile");
});

const taken = (applyQueue) => ({
  ...applicationFound.job,
  id: "j_040",
  company: "Lumen Pay",
  applyQueue,
  updatedAt: "2026-12-21T07:05:00Z",
  writing: null,
});
const toolbar = (view) => view.doc.getElementById("toolbar").textContent;

test("a press on a job taken back elsewhere keeps the message that says why it did nothing", async () => {
  const view = await open(page("waiting_approval"));
  await view.click(view.button("Approve the letter"));
  await view.answer("/api/approvals", 200, {
    results: [{ jobId: "j_040", result: "refused", error: { code: "wrong_stage", message: "This job is not in a stage where you can do that." } }],
  });
  await view.answer(URL, 200, { ...applicationFound, job: taken("can_add"), brief: null });
  assert.equal(toast(view).includes("This job is not in a stage where you can do that."), true);
  assert.equal(head(view).textContent, "Taken back");
  await view.click(view.button("Dismiss"));
  assert.equal(toast(view), "");
  assert.equal(head(view).textContent, "Taken back");
});

test("after Take back the toolbar and the mascot follow the answer, also when the reload fails", async () => {
  const view = await open(page("waiting_approval"));
  assert.equal(toolbar(view).includes("Waiting for your approval"), true);
  await view.click(view.button("Take back"));
  await view.answer(`${URL}/take-back`, 200, taken("can_add"));
  assert.equal(toolbar(view).includes("Waiting for your approval"), false);
  assert.notEqual(view.mood(), "talk");
  await view.answer(URL, 500);
  assert.equal(toolbar(view).includes("Waiting for your approval"), false);
});

test("a taken back job points to Apply above only when the page has it", async () => {
  for (const [applyQueue, offered] of [["can_add", true], ["not_offered", false]]) {
    const view = await open(page("waiting_approval"));
    await view.click(view.button("Take back"));
    await view.answer(`${URL}/take-back`, 200, taken(applyQueue));
    assert.equal(content(view).includes("No letter is being written."), true);
    assert.equal(content(view).includes("Apply, above, queues the job again."), offered);
    await view.unmount();
  }
});

const UNLISTED = "Your last search didn't list it. The posting may have closed, or your answers changed.";

test("a job the last search did not list warns above the tabs, and Write the letter still works", async () => {
  const view = await open(page("queued_before", { job: { applyQueue: "queued_unlisted" } }));
  const text = content(view);
  assert.equal(text.split(UNLISTED).length - 1, 1);
  assert.ok(text.indexOf(UNLISTED) < text.indexOf("Queued before letters were written"));
  assert.ok(text.includes("Queued before letters were written"));
  await view.click(view.button("Write the letter"));
  assert.equal(posted(view, `${URL}/queue`).length, 1);
  const started = page("writing", { minute: 5 });
  await view.answer(`${URL}/queue`, 200, started.job);
  assert.ok(!content(view).includes(UNLISTED));
  await view.answer(URL, 200, started);
  assert.ok(!content(view).includes(UNLISTED));
  await view.unmount();
});

test("the warning stays visible on every tab of a job the last search did not list", async () => {
  const view = await open(page("queued_before", { job: { applyQueue: "queued_unlisted" } }));
  const tabs = [...view.doc.body.querySelector('[aria-label="Job sections"]').querySelectorAll("button")];
  assert.ok(tabs.length > 1);
  for (const tab of tabs) {
    await view.click(tab);
    const note = view.doc.body.querySelectorAll("p.note").find((p) => p.textContent === UNLISTED);
    assert.ok(note, tab.textContent);
    assert.equal(note.closest("[data-tab]"), null, tab.textContent);
    assert.equal(note.closest("[hidden]"), null, tab.textContent);
  }
  await view.unmount();
});

test("a job the last search did not list shows its queued note and the warning, each once and in that order", async () => {
  const view = await open(page("queued_before", { job: { writing: null, applyQueue: "queued_unlisted" } }));
  const text = content(view);
  assert.equal(text.split(UNLISTED).length - 1, 1);
  assert.equal(text.split("Queued. AxoFlow can't submit").length - 1, 1);
  assert.ok(text.indexOf("Queued. AxoFlow") < text.indexOf(UNLISTED));
  await view.unmount();
});

test("the job page shows the warning for no other queued state", async () => {
  for (const applyQueue of ["queued", "started", "can_add", "not_offered"]) {
    const view = await open(page("queued_before", { job: { applyQueue } }));
    assert.ok(!content(view).includes(UNLISTED));
    await view.unmount();
  }
});

test("the job page has one Take back at every step of the letter", async () => {
  for (const state of Object.keys(STAGES)) {
    const view = await open(page(state));
    const found = view.doc.body.querySelectorAll("button").filter((button) => button.textContent === "Take back");
    assert.equal(found.length, 1, state);
    await view.unmount();
  }
});

const above = (view) => view.doc.body.querySelectorAll("button").find((button) => button.textContent === "Take back");
const heading = (view) => view.doc.getElementById("toolbar").querySelector("h1");

test("when a press removes the button above the tabs, the focus goes to the page heading", async () => {
  const view = await open(page("writing"));
  const button = above(view);
  await view.act(() => { button.focus(); });
  await view.click(button);
  await view.answer(`${URL}/take-back`, 200, taken("not_offered"));
  assert.equal(above(view), undefined);
  // Not assert.equal: printing two fake DOM elements that differ takes about a minute.
  assert.ok(view.doc.activeElement === heading(view));
  await view.unmount();
});

test("a press above the tabs on a job that has changed says that the page was updated", async () => {
  const view = await open(page("writing"));
  await view.click(above(view));
  await view.answer(`${URL}/take-back`, 409, { error: { code: "wrong_stage", message: "No." } });
  assert.match(toast(view), /Lumen Pay's job has changed\. The page was updated\./);
  await view.unmount();
});
