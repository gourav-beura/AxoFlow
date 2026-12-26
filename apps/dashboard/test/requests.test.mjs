// AC1 to AC3 and AC6: what the dashboard asks for, and which answers it shows. The fetch is a fake.
import assert from "node:assert/strict";
import { test } from "node:test";
import { getApplication, getJobs, getResume } from "../src/api/client.ts";
import jobsSample from "../../../packages/api/samples/jobs.json" with { type: "json" };
import applicationFound from "../../../packages/api/samples/application-found.json" with { type: "json" };

const SCORING = { state: "idle", sent: 0, waiting: 0, stale: 0, nextAt: null };

// A search that has not run, in the contract's shape.
const PULL = {
  on: true,
  titlesSaved: true,
  searched: false,
  running: null,
  lastFinished: null,
  nextAt: "2026-12-25T00:00:00.000Z",
  leftOutByLocation: 0,
  leftOutByOther: 0,
  notShown: 0,
};

function fakeFetch(answer) {
  const requests = [];
  const fetch = async (url, init) => {
    requests.push({ url, init });
    if (answer instanceof Error) throw answer;
    return answer(url);
  };
  return { fetch, requests };
}

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const signal = new AbortController().signal;

test("the board asks for exactly GET /api/jobs, with no login or token added", async () => {
  const { fetch, requests } = fakeFetch(() => json(200, jobsSample));
  await getJobs({ signal, fetch });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "/api/jobs");
  assert.equal(requests[0].init.method, "GET");
  assert.equal(requests[0].init.cache, "no-store");
  assert.deepEqual(Object.keys(requests[0].init.headers).sort(), ["Accept"]);
  assert.equal(requests[0].init.headers.Accept, "application/json");
  assert.equal(requests[0].init.signal, signal);
});

test("a job page asks for /api/jobs/{id} with the id as one encoded path segment", async () => {
  const { fetch, requests } = fakeFetch(() => json(200, applicationFound));
  await getApplication("12", { signal, fetch });
  await getApplication("a/b c?d", { signal, fetch });
  assert.equal(requests[0].url, "/api/jobs/12");
  assert.equal(requests[1].url, "/api/jobs/a%2Fb%20c%3Fd");
});

test("a valid 200 answer is returned checked, and the board shows an empty list as a success", async () => {
  const board = await getJobs({ signal, fetch: fakeFetch(() => json(200, jobsSample)).fetch });
  assert.equal(board.ok, true);
  assert.equal(board.value.jobs.length, jobsSample.jobs.length);
  const empty = await getJobs({ signal, fetch: fakeFetch(() => json(200, { jobs: [], pull: PULL, scoring: SCORING })).fetch });
  assert.deepEqual(empty, { ok: true, value: { jobs: [], pull: PULL, scoring: SCORING } });
  const job = await getApplication("12", { signal, fetch: fakeFetch(() => json(200, applicationFound)).fetch });
  assert.equal(job.ok, true);
  assert.equal(job.value.job.id, applicationFound.job.id);
});

test("a 200 answer that breaks the contract counts as a failed load, and nothing from it is returned", async () => {
  const extra = await getJobs({ signal, fetch: fakeFetch(() => json(200, { jobs: [], pull: PULL, scoring: SCORING, extra: true })).fetch });
  assert.deepEqual(extra, { ok: false, failure: "failed" });
  const badStage = await getJobs({
    signal,
    fetch: fakeFetch(() => json(200, { jobs: [{ ...jobsSample.jobs[0], stage: "not-a-stage" }] })).fetch,
  });
  assert.deepEqual(badStage, { ok: false, failure: "failed" });
  const notJson = await getJobs({
    signal,
    fetch: fakeFetch(() => new Response("<html>", { status: 200 })).fetch,
  });
  assert.deepEqual(notJson, { ok: false, failure: "failed" });
});

test("403 is forbidden and 404 is not-found, whatever the body says", async () => {
  const forbidden = await getJobs({ signal, fetch: fakeFetch(() => new Response("", { status: 403 })).fetch });
  assert.deepEqual(forbidden, { ok: false, failure: "forbidden" });
  const noJob = await getApplication("j_001", {
    signal,
    fetch: fakeFetch(() => new Response("not json", { status: 404 })).fetch,
  });
  assert.deepEqual(noJob, { ok: false, failure: "not-found" });
  const forbiddenWithBody = await getJobs({
    signal,
    fetch: fakeFetch(() => json(403, { code: "forbidden", message: "anything" })).fetch,
  });
  assert.deepEqual(forbiddenWithBody, { ok: false, failure: "forbidden" });
});

test("other statuses, a network error and a body that is not JSON are all a failed load", async () => {
  for (const status of [500, 405, 302]) {
    const got = await getJobs({ signal, fetch: fakeFetch(() => new Response("", { status })).fetch });
    assert.deepEqual(got, { ok: false, failure: "failed" }, String(status));
  }
  const network = await getJobs({ signal, fetch: fakeFetch(new TypeError("offline")).fetch });
  assert.deepEqual(network, { ok: false, failure: "failed" });
});

test("the résumé is asked for with no ID, and only a PDF answer is taken", async () => {
  const pdf = () => new Response("%PDF-1.7", { status: 200, headers: { "Content-Type": "application/pdf" } });
  const { fetch, requests } = fakeFetch(pdf);
  const got = await getResume({ signal, fetch });
  assert.equal(requests[0].url, "/api/profile/resume");
  assert.equal(requests[0].init.method, "GET");
  assert.equal(requests[0].init.cache, "no-store");
  assert.equal(got.ok, true);
  assert.equal(await got.value.text(), "%PDF-1.7");

  for (const [status, failure] of [[403, "forbidden"], [404, "not-found"], [503, "failed"], [200, "failed"]]) {
    const outcome = await getResume({ signal, fetch: fakeFetch(() => json(status, {})).fetch });
    assert.deepEqual(outcome, { ok: false, failure }, String(status));
  }
  const offline = await getResume({ signal, fetch: fakeFetch(new Error("offline")).fetch });
  assert.deepEqual(offline, { ok: false, failure: "failed" });
});
