// The application answers without a page: what the dashboard asks for, what a draft would save, and that the labels
// cover the contract's questions.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import contract from "../../../packages/api/openapi.json" with { type: "json" };
import answersSample from "../../../packages/api/samples/answers.json" with { type: "json" };
import { parseAgainstSchema } from "../src/api/schema.ts";
import { getAnswers, saveAnswers } from "../src/api/client.ts";
import { createRenderer } from "./render.mjs";

let renderer;
let draft;
let questions;

before(async () => {
  renderer = await createRenderer({ samples: false });
  draft = await renderer.load("/src/features/profile/answersDraft.ts");
  questions = await renderer.load("/src/features/profile/answerQuestions.ts");
});

after(async () => { await renderer.close(); });

const signal = new AbortController().signal;
const json = (status, body) => async () => new Response(JSON.stringify(body), { status });

test("the answers are read and saved at /api/answers, and each outcome is told apart", async () => {
  const requests = [];
  const read = await getAnswers({
    signal,
    fetch: async (url, init) => { requests.push({ url, init }); return new Response(JSON.stringify(answersSample)); },
  });
  assert.deepEqual(read, { ok: true, value: answersSample });
  await saveAnswers({ changes: [] }, {
    signal,
    fetch: async (url, init) => { requests.push({ url, init }); return new Response("", { status: 500 }); },
  });
  assert.deepEqual(requests.map((r) => [r.init.method, r.url]), [["GET", "/api/answers"], ["POST", "/api/answers"]]);
  const outcome = async (status, body) => saveAnswers({ changes: [] }, { signal, fetch: json(status, body) });
  assert.deepEqual(await outcome(409, { code: "answers_changed", message: "x" }), { ok: false, failure: "changed" });
  assert.deepEqual(await outcome(403, {}), { ok: false, failure: "forbidden" });
  assert.deepEqual(await outcome(413, {}), { ok: false, failure: "failed" });
  assert.deepEqual(await outcome(400, { code: "invalid_request", message: "relocate: No." }), {
    ok: false,
    failure: "invalid",
    message: "relocate: No.",
  });
  assert.equal((await outcome(200, { answers: [{ question: "relocate" }] })).ok, false);
});

test("a list with fewer items than the contract's minimum breaks it", () => {
  const entry = { ...answersSample.answers[0], reply: { state: "answered", values: [] } };
  assert.throws(() => parseAgainstSchema({ answers: [entry] }, "AnswersResponse", contract), /anyOf/);
  assert.throws(() => parseAgainstSchema({ changes: [] }, "SaveAnswersRequest", contract), /minItems/);
});

test("every question of the contract has a label and a place in one group", () => {
  const ids = contract.components.schemas.AnswerQuestion.enum;
  assert.deepEqual(questions.QUESTIONS.map((q) => q.id), ids);
  for (const id of ids) assert.ok(questions.labelOf(id, "DE").length > 0, id);
  const grouped = ["country", "work", "jobs", "voluntary"].flatMap((group) => questions.questionsIn(group));
  assert.deepEqual(grouped.map((q) => q.id), ids);
  assert.equal(questions.COUNTRIES.length, contract.components.schemas.CountryCode.enum.length);
});

test("a form opened on saved answers and left alone changes nothing", () => {
  const values = draft.toValues(answersSample.answers);
  assert.deepEqual(values.countries, ["DE", "US"]);
  assert.deepEqual(draft.changesOf(answersSample.answers, values), []);
  assert.deepEqual(draft.changesOf([], draft.toValues([])), []);
});

test("a change says what was loaded and what is new, and tidies lists as the server does", () => {
  const values = draft.toValues([]);
  const changed = {
    countries: ["DE"],
    removed: [],
    slots: {
      ...values.slots,
      target_titles: { text: " Engineer \n\nEngineer\nLead", choice: [], declined: false },
      work_arrangement: { text: "", choice: ["remote", "on_site"], declined: false },
      start_availability: { text: "typed, then declined", choice: [], declined: true },
    },
  };
  assert.deepEqual(draft.changesOf([], changed), [
    { question: "work_arrangement", country: null, from: null, to: { state: "answered", values: ["on_site", "remote"] } },
    { question: "start_availability", country: null, from: null, to: { state: "declined" } },
    { question: "target_titles", country: null, from: null, to: { state: "answered", values: ["Engineer", "Lead"] } },
  ]);
});

test("removing a country clears its answers and leaves the voluntary ones", () => {
  const values = draft.toValues(answersSample.answers);
  const without = { ...values, countries: values.countries.filter((code) => code !== "US") };
  const changes = draft.changesOf(answersSample.answers, without);
  const cleared = answersSample.answers.filter(
    (entry) => entry.country === "US" && !["gender", "race", "veteran_status"].includes(entry.question),
  );
  assert.deepEqual(changes.map((c) => c.question).sort(), cleared.map((e) => e.question).sort());
  assert.ok(changes.every((c) => c.to === null && c.country === "US"));
});

test("the counts are over the questions shown", () => {
  assert.deepEqual(draft.countsOf(draft.toValues([])), { answered: 0, declined: 0, blank: 14 });
  const counts = draft.countsOf(draft.toValues(answersSample.answers));
  assert.deepEqual(counts, { answered: 14, declined: 2, blank: 24 - 16 });
});
