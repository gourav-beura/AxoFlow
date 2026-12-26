// The Profile page's parts that need no screen: the requests, the form's values and the file checks.
import assert from "node:assert/strict";
import { test } from "node:test";
import { getProfile, readResume, saveProfile } from "../src/api/client.ts";
import { contract } from "../src/api/contract.ts";
import { parseAgainstSchema } from "../src/api/schema.ts";
import { fieldError, fieldId, isBlank, toDetails, toForm } from "../src/features/profile/formValues.ts";
import { fileProblem, MAX_FILE_BYTES, toBase64 } from "../src/features/profile/readFile.ts";
import profileSample from "../../../packages/api/samples/profile.json" with { type: "json" };
import readingSample from "../../../packages/api/samples/resume-reading.json" with { type: "json" };

const details = profileSample.profile.details;
const signal = new AbortController().signal;

function answering(status, body) {
  const requests = [];
  const fetch = async (url, init) => {
    requests.push({ url, init });
    return new Response(body === undefined ? "" : JSON.stringify(body), { status });
  };
  return { fetch, requests };
}

test("the writes post JSON to their own paths, and each status is its own failure", async () => {
  const read = answering(200, readingSample);
  const body = { fileName: "cv.pdf", contentBase64: "JVBERi0=" };
  assert.deepEqual(await readResume(body, { signal, fetch: read.fetch }), { ok: true, value: readingSample });
  assert.equal(read.requests[0].url, "/api/profile/resume");
  assert.equal(read.requests[0].init.method, "POST");
  assert.equal(read.requests[0].init.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(read.requests[0].init.body), body);
  for (const [status, failure] of [[403, "forbidden"], [409, "busy"], [413, "too-large"], [422, "unreadable"], [503, "unavailable"], [500, "failed"], [400, "rejected"]]) {
    const got = await readResume(body, { signal, fetch: answering(status).fetch });
    assert.deepEqual(got, { ok: false, failure }, String(status));
  }

  const save = { version: null, resumeId: null, details };
  const saved = answering(200, profileSample.profile);
  assert.deepEqual(await saveProfile(save, { signal, fetch: saved.fetch }), { ok: true, value: profileSample.profile });
  assert.equal(saved.requests[0].url, "/api/profile");
  assert.deepEqual(await saveProfile(save, { signal, fetch: answering(409).fetch }), { ok: false, failure: "changed" });
  const refused = answering(400, { code: "invalid_request", message: "name: This is needed to save." });
  assert.deepEqual(await saveProfile(save, { signal, fetch: refused.fetch }), {
    ok: false,
    failure: "invalid",
    message: "name: This is needed to save.",
  });
  const got = await getProfile({ signal, fetch: answering(200, profileSample).fetch });
  assert.deepEqual(got, { ok: true, value: profileSample });
});

test("a save that gets no answer ends, so the form can be used again", async (t) => {
  const asked = [];
  t.mock.method(AbortSignal, "timeout", (ms) => {
    asked.push(ms);
    return AbortSignal.abort();
  });
  const fetch = (url, init) =>
    new Promise((resolve, reject) => {
      // With no time limit the request never ends, which the test shows as an answer of its own.
      if (init.signal.aborted) reject(new Error("aborted"));
      else setTimeout(() => { resolve(new Response("", { status: 418 })); }, 50);
    });
  const got = await saveProfile({ version: null, resumeId: null, details }, { signal, fetch });
  assert.deepEqual(asked, [30_000]);
  assert.deepEqual(got, { ok: false, failure: "failed" });
});

test("lengths count characters, not UTF-16 units, and a list over maxItems is refused", () => {
  const check = (change) => parseAgainstSchema({ ...details, ...change }, "ProfileDetails", contract);
  assert.doesNotThrow(() => check({ name: "\u{1F600}".repeat(200) }));
  assert.throws(() => check({ name: "\u{1F600}".repeat(201) }), /maxLength/);
  assert.doesNotThrow(() => check({ skills: Array(200).fill("a") }));
  assert.throws(() => check({ skills: Array(201).fill("a") }), /maxItems/);
});

test("the form shows exactly what the details state, and gives the same details back", () => {
  assert.deepEqual(toDetails(toForm(details)), details);
  const values = toForm(details);
  assert.equal(values.fields.website, "");
  assert.equal(values.fields.skills, "Rust\nPostgres\nTypeScript");
  const blank = toDetails({ ...values, fields: { ...values.fields, phone: "  ", skills: "Go\n\n  SQL \n" } });
  assert.equal(blank.phone, null);
  assert.deepEqual(blank.skills, ["Go", "SQL"]);
  assert.equal(isBlank(details), false);
});

test("a refused field names the control to move to", () => {
  assert.equal(fieldError("name: This is needed to save.").path, "name");
  assert.equal(fieldError("experience[1].start: Use at most 200 characters.").path, "experience[1].start");
  assert.equal(fieldError("skills[3]: x").path, "skills");
  assert.equal(fieldError("projects[0].highlights[2]: x").path, "projects[0].highlights");
  assert.equal(fieldError("education: Use at most 30 entries.").path, "education.add");
  assert.equal(fieldError("The request is not valid."), undefined);
  assert.equal(fieldId("address.postalCode"), "pf-address-postalCode");
  assert.equal(fieldId("experience[1].start"), "pf-experience-1-start");
});

test("a file of the wrong type or size is refused before anything is sent", async () => {
  const file = (name, type, size) => ({ name, type, size });
  assert.equal(fileProblem(file("cv.pdf", "application/pdf", 10)), undefined);
  assert.equal(fileProblem(file("CV.PDF", "", MAX_FILE_BYTES)), undefined);
  assert.equal(fileProblem(file("cv.docx", "application/msword", 10)), "Choose a PDF file.");
  assert.equal(fileProblem(file("cv.pdf", "application/pdf", 0)), "This file is empty.");
  assert.equal(fileProblem(file("cv.pdf", "application/pdf", MAX_FILE_BYTES + 1)), "This file is larger than 5 MB.");
  const bytes = new Uint8Array(100_000).map((_, index) => index % 251);
  assert.equal(await toBase64(new Blob([bytes])), Buffer.from(bytes).toString("base64"));
});
