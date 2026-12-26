// The parts of the Live tab and of the fill list that hold no screen: the picture loop, the list's pace and what the
// person is told, with a controlled clock.
import assert from "node:assert/strict";
import { test } from "node:test";
import { alertsBetween, ordinal, watchFills } from "../src/components/fills.ts";
import { watchFrames } from "../src/features/application/liveFrames.ts";
import { fakeClock, fakeVisibility, flush } from "./fakes.mjs";

const timers = (clock) => ({
  setTimeout: (run, ms) => clock.setTimeout(run, ms),
  clearTimeout: (id) => clock.clearTimeout(id),
});

test("a failed picture request is tried again after 1, 2 and then every 5 seconds, and is marked", async () => {
  const clock = fakeClock();
  const asked = [];
  const marks = [];
  let outcome = { kind: "failed" };
  const stop = watchFrames({
    get: async (after) => { asked.push(after); return outcome; },
    onPicture: () => {},
    onReconnecting: (value) => { marks.push(value); },
    once: false,
    ...timers(clock),
  });
  await flush();
  for (const [wait, count] of [[1000, 2], [2000, 3], [5000, 4], [5000, 5]]) {
    clock.advance(wait - 1);
    await flush();
    assert.equal(asked.length, count - 1);
    clock.advance(1);
    await flush();
    assert.equal(asked.length, count);
  }
  assert.equal(marks.at(-1), true);
  outcome = { kind: "frame", number: 7, picture: "jpeg" };
  clock.advance(5000);
  await flush();
  assert.equal(marks.at(-1), false);
  clock.advance(100);
  await flush();
  assert.equal(asked.at(-1), 7, "the next request names the picture it has");
  stop();
  const count = asked.length;
  clock.advance(60_000);
  await flush();
  assert.equal(asked.length, count);
});

test("a finished fill's picture is asked for once", async () => {
  const clock = fakeClock();
  let count = 0;
  watchFrames({
    get: async () => { count += 1; return { kind: "frame", number: 1, picture: "jpeg" }; },
    onPicture: () => {},
    onReconnecting: () => {},
    once: true,
    ...timers(clock),
  });
  await flush();
  clock.advance(60_000);
  await flush();
  assert.equal(count, 1);
});

const row = (jobId, state) => ({
  jobId, company: null, title: null, state, reason: null, position: null, filled: 0, total: 0,
  startedAt: "2026-12-26T12:00:00.000Z",
});

test("a job that needs you is told once, and the end of the last fill once", () => {
  const kinds = (before, after) => alertsBetween(before, after).map((alert) => alert.kind);
  assert.deepEqual(kinds(undefined, [row("1", "needs_you")]), [], "nothing about the first read");
  assert.deepEqual(kinds([row("1", "filling")], [row("1", "needs_you")]), ["needs-you"]);
  assert.deepEqual(kinds([row("1", "needs_you")], [row("1", "needs_you")]), []);
  assert.deepEqual(kinds([row("1", "filling"), row("2", "waiting")], [row("1", "done"), row("2", "filling")]), []);
  assert.deepEqual(kinds([row("1", "filling"), row("2", "done")], [row("1", "done"), row("2", "done")]), ["finished"]);
  assert.deepEqual(kinds([row("1", "done")], [row("1", "done")]), []);
  assert.deepEqual(kinds([row("1", "filling"), row("2", "needs_you")], [row("1", "done"), row("2", "needs_you")]), ["finished"],
    "finished once nothing waits or runs, though one needs you");
  assert.deepEqual(kinds([row("1", "filling")], [row("1", "paused")]), [], "a paused fill is not over");
  assert.deepEqual(kinds([row("1", "done"), row("2", "needs_you")], [row("1", "done"), row("2", "ended")]), ["finished"],
    "the later end of a fill that needed you is told");
});

test("with the page hidden and a fill that needs you, the list is still read, slowly, so its end is told", async () => {
  const clock = fakeClock();
  const visibility = fakeVisibility(true);
  let fills = [row("1", "filling"), row("2", "needs_you")];
  let reads = 0;
  const alerts = [];
  const stop = watchFills({
    load: async () => { reads += 1; return { ok: true, value: { fills } }; },
    onAlert: (alert) => { alerts.push(alert.kind); },
    visibility,
    now: () => clock.now(),
    ...timers(clock),
  });
  await flush();
  visibility.set(false);
  fills = [row("1", "done"), row("2", "needs_you")];
  clock.advance(2000);
  await flush();
  assert.deepEqual(alerts, ["finished"]);
  fills = [row("1", "done"), row("2", "filling")];
  clock.advance(30_000);
  await flush();
  fills = [row("1", "done"), row("2", "done")];
  clock.advance(2000);
  await flush();
  assert.deepEqual(alerts, ["finished", "finished"]);
  clock.advance(120_000);
  await flush();
  assert.equal(reads, 4);
  stop();
});

test("the list is read every 2 seconds while a fill runs, hidden page included, and not while hidden and idle", async () => {
  const clock = fakeClock();
  const visibility = fakeVisibility(true);
  let fills = [row("1", "filling")];
  let reads = 0;
  const alerts = [];
  const stop = watchFills({
    load: async () => { reads += 1; return { ok: true, value: { fills } }; },
    onAlert: (alert) => { alerts.push(alert.kind); },
    visibility,
    now: () => clock.now(),
    ...timers(clock),
  });
  await flush();
  visibility.set(false);
  clock.advance(2000);
  await flush();
  assert.equal(reads, 2);
  fills = [row("1", "done")];
  clock.advance(2000);
  await flush();
  assert.deepEqual(alerts, ["finished"]);
  clock.advance(120_000);
  await flush();
  assert.equal(reads, 3);
  stop();
});

test("places in line are written as words are", () => {
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21].map(ordinal), ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st"]);
});
