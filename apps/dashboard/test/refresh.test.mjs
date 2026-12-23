// AC5 to AC9 and the edge cases for loading, failure and refresh, run with a controlled clock and visibility.
import assert from "node:assert/strict";
import { test } from "node:test";
import { formatLoadedAt, startRefresh } from "../src/components/refresh.ts";

const INTERVAL = 30_000;
const TIMEOUT = 10_000;

function fakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout(run, ms) {
      const id = nextId++;
      timers.set(id, { at: now + ms, run, every: undefined });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    setInterval(run, ms) {
      const id = nextId++;
      timers.set(id, { at: now + ms, run, every: ms });
      return id;
    },
    clearInterval: (id) => timers.delete(id),
    timerCount: () => timers.size,
    advance(ms) {
      const end = now + ms;
      for (;;) {
        let next;
        for (const [id, timer] of timers) {
          if (timer.at <= end && (next === undefined || timer.at < timers.get(next).at)) next = id;
        }
        if (next === undefined) break;
        const timer = timers.get(next);
        now = timer.at;
        if (timer.every === undefined) timers.delete(next);
        else timer.at += timer.every;
        timer.run();
      }
      now = end;
    },
  };
}

function fakeVisibility(initial = true) {
  let visible = initial;
  const listeners = new Set();
  return {
    visible: () => visible,
    onChange(run) {
      listeners.add(run);
      return () => listeners.delete(run);
    },
    listeners: () => listeners.size,
    set(next) {
      visible = next;
      for (const run of [...listeners]) run();
    },
  };
}

// Each call to load is a request the test answers by hand.
function scriptedLoader() {
  const calls = [];
  return {
    calls,
    load(signal) {
      return new Promise((resolve, reject) => {
        calls.push({ signal, resolve, reject });
      });
    },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function setup({ initial, visible = true } = {}) {
  const clock = fakeClock();
  const visibility = fakeVisibility(visible);
  const loader = scriptedLoader();
  const states = [];
  const refresh = startRefresh({
    load: loader.load,
    failed: "failed",
    intervalMs: INTERVAL,
    timeoutMs: TIMEOUT,
    clock,
    visibility,
    ...(initial === undefined ? {} : { initial }),
    onChange: (state) => states.push(state),
  });
  return { clock, visibility, loader, states, refresh };
}

const ok = (value) => ({ ok: true, value });
const no = (failure) => ({ ok: false, failure });

test("the first load starts at once, shows loading, then the data", async () => {
  const { loader, states } = setup();
  assert.equal(loader.calls.length, 1);
  assert.equal(states.length, 0, "loading is the state before any answer, not an event");
  loader.calls[0].resolve(ok("jobs"));
  await flush();
  assert.equal(states.at(-1).status, "ready");
  assert.equal(states.at(-1).value, "jobs");
  assert.equal(states.at(-1).refreshFailed, false);
});

test("a visible tab asks again every 30 seconds, and not before", async () => {
  const { clock, loader } = setup();
  loader.calls[0].resolve(ok(1));
  await flush();
  clock.advance(INTERVAL - 1);
  assert.equal(loader.calls.length, 1);
  clock.advance(1);
  assert.equal(loader.calls.length, 2);
  loader.calls[1].resolve(ok(2));
  await flush();
  clock.advance(INTERVAL);
  assert.equal(loader.calls.length, 3);
});

test("a hidden tab sends no timed requests, and a return to it sends one at once", async () => {
  const { clock, visibility, loader } = setup({ visible: false });
  assert.equal(loader.calls.length, 1, "opening the page still asks once");
  loader.calls[0].resolve(ok(1));
  await flush();
  clock.advance(5 * INTERVAL);
  assert.equal(loader.calls.length, 1);
  assert.equal(clock.timerCount(), 0);
  visibility.set(true);
  assert.equal(loader.calls.length, 2, "returning to the tab asks at once");
  loader.calls[1].resolve(ok(2));
  await flush();
  clock.advance(INTERVAL);
  assert.equal(loader.calls.length, 3, "the timer runs again once visible");
  visibility.set(false);
  clock.advance(5 * INTERVAL);
  assert.equal(loader.calls.length, 3, "hiding the tab stops the timer");
});

test("stopping the page ends its timer and listener, aborts the request and ignores a late answer", async () => {
  const { clock, visibility, loader, states, refresh } = setup();
  loader.calls[0].resolve(ok(1));
  await flush();
  const before = states.length;
  clock.advance(INTERVAL);
  const pending = loader.calls[1];
  refresh.stop();
  assert.equal(pending.signal.aborted, true);
  assert.equal(clock.timerCount(), 0);
  assert.equal(visibility.listeners(), 0);
  pending.resolve(ok(2));
  await flush();
  assert.equal(states.length, before, "no state after stop");
  clock.advance(5 * INTERVAL);
  assert.equal(loader.calls.length, 2, "no request after stop");
});

test("a second Retry or a return to the tab during a request starts no second request", () => {
  const { visibility, loader, refresh } = setup();
  assert.equal(loader.calls.length, 1);
  refresh.retry();
  assert.equal(loader.calls.length, 1, "retry while a request runs does nothing");
  visibility.set(false);
  visibility.set(true);
  assert.equal(loader.calls.length, 1, "a return to the tab waits for the running request");
});

test("a request that never answers times out before the next tick and counts as a failure", async () => {
  const { clock, loader, states } = setup();
  clock.advance(TIMEOUT);
  assert.equal(states.at(-1).status, "failed");
  assert.equal(states.at(-1).failure, "failed");
  assert.equal(loader.calls[0].signal.aborted, true);
  clock.advance(INTERVAL - TIMEOUT);
  assert.equal(loader.calls.length, 2, "the next tick is not blocked");
  loader.calls[1].resolve(ok("back"));
  await flush();
  assert.equal(states.at(-1).status, "ready");
  loader.calls[0].resolve(ok("late"));
  await flush();
  assert.equal(states.at(-1).value, "back", "a late answer after a timeout is ignored");
});

test("a first load that fails shows the failure, and timed reloads keep it until one succeeds", async () => {
  const { clock, loader, states } = setup();
  loader.calls[0].reject(new TypeError("network"));
  await flush();
  assert.deepEqual(states.at(-1), { status: "failed", failure: "failed" });
  clock.advance(INTERVAL);
  assert.equal(loader.calls.length, 2);
  assert.equal(states.at(-1).status, "failed", "a timed reload does not go back to loading");
  assert.equal(states.some((state) => state.status === "loading"), false);
  loader.calls[1].resolve(ok("data"));
  await flush();
  assert.equal(states.at(-1).status, "ready");
});

test("Retry after a failed first load shows loading and asks again", async () => {
  const { loader, states, refresh } = setup();
  loader.calls[0].resolve(no("forbidden"));
  await flush();
  assert.deepEqual(states.at(-1), { status: "failed", failure: "forbidden" });
  refresh.retry();
  assert.equal(states.at(-1).status, "loading");
  assert.equal(loader.calls.length, 2);
  loader.calls[1].resolve(ok("data"));
  await flush();
  assert.equal(states.at(-1).status, "ready");
});

test("a 403 or 404 on a refresh keeps the loaded data and marks the refresh as failed", async () => {
  const { clock, loader, states } = setup();
  loader.calls[0].resolve(ok("shown"));
  await flush();
  const loadedAt = states.at(-1).loadedAt;
  clock.advance(INTERVAL);
  loader.calls[1].resolve(no("not-found"));
  await flush();
  assert.deepEqual(states.at(-1), { status: "ready", value: "shown", loadedAt, refreshFailed: true });
  clock.advance(INTERVAL);
  loader.calls[2].resolve(ok("fresh"));
  await flush();
  assert.deepEqual(states.at(-1), { status: "ready", value: "fresh", loadedAt: clock.now(), refreshFailed: false });
});

test("a page with cached data starts ready and does not show loading", async () => {
  const { loader, states } = setup({ initial: { value: "cached", loadedAt: 123 } });
  assert.equal(loader.calls.length, 1, "it still asks again");
  assert.equal(states.length, 0);
  loader.calls[0].reject(new Error("down"));
  await flush();
  assert.deepEqual(states.at(-1), {
    status: "ready",
    value: "cached",
    loadedAt: 123,
    refreshFailed: true,
  });
});

test("a second start in the same tab (React StrictMode) leaves one timer, and the first page ignores its answers", async () => {
  const clock = fakeClock();
  const visibility = fakeVisibility(true);
  const first = scriptedLoader();
  const second = scriptedLoader();
  const firstStates = [];
  const secondStates = [];
  const one = startRefresh({ load: first.load, failed: "failed", intervalMs: INTERVAL, timeoutMs: TIMEOUT, clock, visibility, onChange: (s) => firstStates.push(s) });
  one.stop();
  assert.equal(clock.timerCount(), 0, "the first page's timers are cleared");
  assert.equal(visibility.listeners(), 0);
  const two = startRefresh({ load: second.load, failed: "failed", intervalMs: INTERVAL, timeoutMs: TIMEOUT, clock, visibility, onChange: (s) => secondStates.push(s) });
  assert.equal(visibility.listeners(), 1, "one listener");
  first.calls[0].resolve(ok("old"));
  second.calls[0].resolve(ok("new"));
  await flush();
  assert.deepEqual(firstStates, []);
  assert.equal(secondStates.at(-1).value, "new");
  assert.equal(clock.timerCount(), 1, "one timer left: the 30-second interval");
  two.stop();
  assert.equal(clock.timerCount(), 0);
});

test("the refresh time reads as a clock time on the same day and includes the date on an earlier day", () => {
  const loadedAt = new Date(2026, 11, 22, 9, 5).getTime();
  const sameDay = formatLoadedAt(new Date(2026, 11, 22, 17, 0).getTime(), new Date(2026, 11, 22, 17, 0).getTime());
  const earlier = formatLoadedAt(loadedAt, new Date(2026, 11, 23, 10, 0).getTime());
  assert.match(sameDay, /\d:\d\d/);
  assert.doesNotMatch(sameDay, /22/);
  assert.match(earlier, /22/);
  assert.match(earlier, /\d:\d\d/);
});
