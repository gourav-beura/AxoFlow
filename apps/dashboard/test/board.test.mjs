// Column mapping, default-board filter, and the missing-application fallback.
import assert from "node:assert/strict";
import { test } from "node:test";
import { applicationView, loadDashboard, parseAgainstSchema } from "../src/api/load.ts";
import { columnForJob, onDefaultBoard } from "../src/features/board/columns.ts";
import openapi from "../../../packages/api/openapi.json" with { type: "json" };

/** ARCHITECTURE.md column for each id in packages/api/samples/jobs.json. */
const COLUMN_BY_ID = {
  j_001: "Found",
  j_002: "Found",
  j_003: "Preparing",
  j_004: "Preparing",
  j_005: "Needs you",
  j_006: "Needs you",
  j_007: "Ready",
  j_008: "Ready",
  j_009: "Ready",
  j_010: "Ready",
  j_011: "Needs you",
  j_012: "Applied",
  j_013: "Replies",
  j_014: "Needs you",
  j_015: "Saved",
  j_016: "Skipped",
  j_017: "Failed",
  j_018: "Replies",
};

const HIDDEN = new Set(["j_015", "j_016", "j_017"]);
const APPLICATION_IDS = new Set(["j_002", "j_005", "j_011", "j_013", "j_014"]);

test("each sample job is placed in the ARCHITECTURE.md column for its stage and outcome", () => {
  const { jobs } = loadDashboard();
  assert.equal(jobs.length, 18);
  for (const job of jobs) {
    const expected = COLUMN_BY_ID[job.id];
    assert.equal(typeof expected, "string", `missing expected column for ${job.id}`);
    assert.equal(columnForJob(job), expected, job.id);
  }
});

test("saved, skipped, and failed jobs are absent from the default board", () => {
  const { jobs } = loadDashboard();
  const shown = jobs.filter(onDefaultBoard).map((job) => job.id);
  assert.deepEqual(
    shown.filter((id) => HIDDEN.has(id)),
    [],
  );
  assert.deepEqual(
    jobs.filter((job) => !onDefaultBoard(job)).map((job) => job.id),
    ["j_015", "j_016", "j_017"],
  );
});

test("a missing application sample is not filled with invented application data", () => {
  const data = loadDashboard();
  for (const id of ["j_003", "j_018"]) {
    const view = applicationView(id, data);
    assert.equal(view.kind, "list-only", id);
    assert.equal(view.job.id, id);
    assert.equal(Object.hasOwn(view, "posting"), false, id);
    assert.equal(Object.hasOwn(view, "brief"), false, id);
    assert.equal(Object.hasOwn(view, "replies"), false, id);
    assert.equal(Object.hasOwn(view, "history"), false, id);
    assert.equal(Object.hasOwn(view, "proof"), false, id);
    assert.match(view.message, /full application sample is not in the contract yet/i);
  }
});

test("an unknown job id does not invent a job", () => {
  const view = applicationView("j_999", loadDashboard());
  assert.equal(view.kind, "unknown");
  assert.equal(Object.hasOwn(view, "job"), false);
});

test("matching GET /api/jobs/{id} samples load as applications", () => {
  const data = loadDashboard();
  for (const id of APPLICATION_IDS) {
    const view = applicationView(id, data);
    assert.equal(view.kind, "application", id);
    assert.equal(view.application.job.id, id);
  }
});

test("sample JSON is checked against the contract before the board reads it", () => {
  const data = loadDashboard();
  assert.equal(data.jobs.length, 18);
  assert.throws(() => parseAgainstSchema({ jobs: [], extra: true }, "JobsResponse", openapi));
});
