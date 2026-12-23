// AC7 and the edge cases of the live hook's wiring, run with a controlled clock, visibility and fetch. The React hook
// only passes the browser's clock and visibility to startLiveResource, so these tests cover its timing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { cachedState, REFRESH_INTERVAL_MS, REQUEST_TIMEOUT_MS, startLiveResource } from "../src/components/liveResource.ts";
import { getJobs } from "../src/api/client.ts";
import jobsSample from "../../../packages/api/samples/jobs.json" with { type: "json" };
import { fakeClock, fakeVisibility, flush } from "./fakes.mjs";

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

// Every request the page makes goes through this fake fetch, so the test sees each one and answers it by hand.
function controlledFetch() {
  const requests = [];
  const fetch = (url, init) =>
    new Promise((resolve, reject) => {
      requests.push({ url, init, resolve, reject });
    });
  return { fetch, requests };
}

function start(key, { visible = true } = {}) {
  const clock = fakeClock();
  const visibility = fakeVisibility(visible);
  const net = controlledFetch();
  const states = [];
  const refresh = startLiveResource({
    cacheKey: key,
    load: (signal) => getJobs({ signal, fetch: net.fetch }),
    failed: "failed",
    clock,
    visibility,
    onChange: (state) => states.push(state),
  });
  return { clock, visibility, net, states, refresh };
}

test("the page asks every 30 seconds while the tab is visible, and the timeout is 10 seconds", async () => {
  assert.equal(REFRESH_INTERVAL_MS, 30_000);
  assert.equal(REQUEST_TIMEOUT_MS, 10_000);
  const { clock, net, states } = start("test:interval");
  net.requests[0].resolve(json(200, jobsSample));
  await flush();
  assert.equal(states.at(-1).status, "ready");
  clock.advance(REFRESH_INTERVAL_MS - 1);
  assert.equal(net.requests.length, 1, "no request before 30 seconds");
  clock.advance(1);
  assert.equal(net.requests.length, 2, "the request at 30 seconds");
  assert.equal(net.requests[1].url, "/api/jobs");
});

test("a page that is hidden at the 30-second tick sends nothing, and leaving the page ends the timer and the listener", async () => {
  const { clock, visibility, net, refresh } = start("test:hidden");
  net.requests[0].resolve(json(200, jobsSample));
  await flush();
  visibility.set(false);
  clock.advance(5 * REFRESH_INTERVAL_MS);
  assert.equal(net.requests.length, 1, "a hidden tab sends no timed request");
  visibility.set(true);
  assert.equal(net.requests.length, 2, "returning to the tab asks at once");
  net.requests[1].resolve(json(200, jobsSample));
  await flush();
  refresh.stop();
  assert.equal(clock.timerCount(), 0);
  assert.equal(visibility.listeners(), 0);
  clock.advance(5 * REFRESH_INTERVAL_MS);
  visibility.set(false);
  visibility.set(true);
  assert.equal(net.requests.length, 2, "no request after the page is left");
});

test("a request that never answers is aborted at 10 seconds and the next 30-second tick still asks", async () => {
  const { clock, net, states } = start("test:timeout");
  clock.advance(REQUEST_TIMEOUT_MS);
  assert.equal(states.at(-1).status, "failed");
  assert.equal(net.requests[0].init.signal.aborted, true);
  clock.advance(REFRESH_INTERVAL_MS - REQUEST_TIMEOUT_MS);
  assert.equal(net.requests.length, 2);
});

test("a page with a cached list starts from it, and the cache keeps the last successful load", async () => {
  const { net, states } = start("test:cache");
  assert.equal(cachedState("test:cache"), undefined, "nothing is cached before the first answer");
  net.requests[0].resolve(json(200, jobsSample));
  await flush();
  const cached = cachedState("test:cache");
  assert.equal(cached?.status, "ready");
  assert.equal(cached?.value.jobs.length, jobsSample.jobs.length);
  assert.equal(states.at(-1).status, "ready");
});

test("placeholder pages request nothing: they import no client, hook or fetch", () => {
  const placeholder = readFileSync(new URL("../src/features/shell/PlaceholderPage.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(placeholder, /api\/client|useLiveResource|liveResource|getJobs|getApplication|fetch\(/);
});
