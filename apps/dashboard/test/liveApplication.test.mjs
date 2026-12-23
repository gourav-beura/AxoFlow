// AC2 for the live job page: the request is for the id in the URL, and the toolbar heading is reported only once the
// job is loaded. The page wires these two functions; the screen tests check the wiring in its source.
import assert from "node:assert/strict";
import { test } from "node:test";
import { applicationHeading, applicationLoad } from "../src/features/application/liveApplication.ts";
import { jobHeading } from "../src/components/jobHeading.ts";
import applicationFound from "../../../packages/api/samples/application-found.json" with { type: "json" };

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function requestedUrl(id) {
  const original = globalThis.fetch;
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(url);
    return json(200, applicationFound);
  };
  try {
    await applicationLoad(id)(new AbortController().signal);
  } finally {
    globalThis.fetch = original;
  }
  return urls;
}

test("the live job page asks for the id it was given, as one encoded path segment", async () => {
  assert.deepEqual(await requestedUrl("12"), ["/api/jobs/12"]);
  assert.deepEqual(await requestedUrl("a/b c"), ["/api/jobs/a%2Fb%20c"]);
});

test("the toolbar heading is the job's name once it is loaded, and nothing while loading or failed", () => {
  const ready = { status: "ready", value: applicationFound, loadedAt: 1, refreshFailed: false };
  assert.equal(applicationHeading(ready), jobHeading(applicationFound.job));
  assert.equal(applicationHeading({ status: "loading" }), undefined);
  assert.equal(applicationHeading({ status: "failed", failure: "not-found" }), undefined);
});
