// Column mapping, default-board filter, and the missing-application fallback.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { applicationView, loadDashboard, loadFromSamples } from "../src/api/load.ts";
import { applicationHref, includeHidden, jobsHref } from "../src/components/hiddenFilter.ts";
import { jobHeading } from "../src/components/jobHeading.ts";
import { jobFields } from "../src/features/application/jobFields.ts";
import { columnForJob, onDefaultBoard } from "../src/features/board/columns.ts";
import { documentTitle, pageTitle } from "../src/features/shell/nav.ts";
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
  assert.throws(() => loadFromSamples({ jobs: [], extra: true }, [], openapi));
  assert.throws(() => loadFromSamples({ jobs: "nope" }, [], openapi));
  const empty = loadFromSamples({ jobs: [] }, [], openapi);
  assert.deepEqual(empty.jobs, []);
  assert.equal(loadDashboard().jobs.length, 18);
});

const APP_CSS = fileURLToPath(new URL("../src/app/app.css", import.meta.url));
const TYPES = fileURLToPath(new URL("../src/api/types.ts", import.meta.url));
const SHELL = fileURLToPath(new URL("../src/features/shell/Shell.tsx", import.meta.url));

test("opening a nav item or a job card names that view in the page title", () => {
  assert.equal(pageTitle("/", undefined), "Jobs");
  assert.equal(pageTitle("/home", undefined), "Home");
  assert.equal(
    pageTitle("/jobs/j_002", "Northwind Analytics · Data Platform Engineer"),
    "Northwind Analytics · Data Platform Engineer",
  );
  assert.equal(documentTitle("/", undefined), "Jobs · AxoFlow");
  assert.equal(documentTitle("/review", undefined), "Review · AxoFlow");
  const shell = readFileSync(SHELL, "utf8");
  assert.match(shell, /document\.title/);
  assert.match(shell, /\.focus\(/);
});

test("the brand mark url resolves to the 30px AxoFlow icon file", () => {
  const css = readFileSync(APP_CSS, "utf8");
  const match = /url\("([^"]*axoflow-icon-64\.png)"\)/.exec(css);
  assert.ok(match?.[1], "app.css must name axoflow-icon-64.png");
  const resolved = path.resolve(path.dirname(APP_CSS), match[1]);
  assert.equal(existsSync(resolved), true, resolved);
});

test("a card header wraps company and platform instead of clipping them", () => {
  const css = readFileSync(APP_CSS, "utf8");
  assert.match(css, /\.kc \.t\s*\{[^}]*flex-wrap:\s*wrap/s);
  const platform = /\.kc \.t (?:span:last-child|\.pl)\s*\{[^}]+\}/.exec(css)?.[0] ?? "";
  assert.doesNotMatch(platform, /white-space:\s*nowrap/);
});

test("request and response types come from packages/api/openapi.json, not sample JSON", () => {
  const src = readFileSync(TYPES, "utf8");
  assert.doesNotMatch(src, /samples\//);
  assert.match(src, /JobsResponse/);
  assert.match(src, /briefVersion/);
});

test("the saved-skipped-failed filter stays on the job link and the Jobs href", () => {
  assert.equal(includeHidden(""), false);
  assert.equal(includeHidden("?hidden=1"), true);
  assert.equal(jobsHref("?hidden=1"), "/?hidden=1");
  assert.equal(applicationHref("j_015", "?hidden=1"), "/jobs/j_015?hidden=1");
  assert.equal(applicationHref("j_015", ""), "/jobs/j_015");
});

test("a job with null company uses the platform once, not as both heading and platform line", () => {
  const job = loadDashboard().jobs.find((item) => item.id === "j_001");
  assert.ok(job);
  assert.equal(job.company, null);
  assert.equal(jobHeading(job), job.platform);
  const card = readFileSync(new URL("../src/components/JobCard.tsx", import.meta.url), "utf8");
  assert.match(card, /company \?\? platform/);
  assert.match(card, /company !== null \? <span className="pl">\{platform\}/);
});

test("the job field list includes briefVersion from the list record", () => {
  const job = loadDashboard().jobs.find((item) => item.id === "j_004");
  assert.ok(job);
  assert.equal(job.briefVersion, 1);
  assert.deepEqual(
    jobFields(job).find((field) => field.label === "Brief version"),
    { label: "Brief version", value: "1" },
  );
});

test("job field labels are associated with their values for a screen reader", () => {
  const src = readFileSync(new URL("../src/components/FieldList.tsx", import.meta.url), "utf8");
  assert.match(src, /<dt>\{field\.label\}<\/dt>/);
  assert.match(src, /<dd>\{field\.value\}<\/dd>/);
});

test("the application column caps line length", () => {
  const css = readFileSync(APP_CSS, "utf8");
  assert.match(css, /\.jmain\s*\{[^}]*max-width:\s*40rem/s);
});
