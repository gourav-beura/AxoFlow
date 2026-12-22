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
import { columnForJob, columnsToShow, onDefaultBoard } from "../src/features/board/columns.ts";
import { documentTitle, NAV, pageTitle } from "../src/features/shell/nav.ts";
import openapi from "../../../packages/api/openapi.json" with { type: "json" };
import applicationFound from "../../../packages/api/samples/application-found.json" with { type: "json" };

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
  const loadSrc = readFileSync(new URL("../src/api/load.ts", import.meta.url), "utf8");
  const loadFn = /function load\(\)[\s\S]*?\n\}/.exec(loadSrc)?.[0] ?? "";
  assert.match(loadFn, /loadFromSamples|parseAgainstSchema/);
  assert.match(loadSrc, /parseAgainstSchema\(jobsValue, "JobsResponse"/);
  assert.match(loadSrc, /parseAgainstSchema\(sample, "Application"/);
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

const APP = fileURLToPath(new URL("../src/app/App.tsx", import.meta.url));
const PLACEHOLDER = fileURLToPath(new URL("../src/features/shell/PlaceholderPage.tsx", import.meta.url));
const JOBCARD = fileURLToPath(new URL("../src/components/JobCard.tsx", import.meta.url));
const BOARD = fileURLToPath(new URL("../src/features/board/BoardPage.tsx", import.meta.url));
const APPLICATION = fileURLToPath(new URL("../src/features/application/ApplicationPage.tsx", import.meta.url));
const SCHEMA = fileURLToPath(new URL("../src/api/schema.ts", import.meta.url));
const NAV_SRC = fileURLToPath(new URL("../src/features/shell/nav.ts", import.meta.url));

function declarationsFor(css, selector) {
  const blocks = [];
  const re = /([^{}@]+)\{([^{}]+)\}/g;
  let match = re.exec(css);
  while (match !== null) {
    const selectors = match[1].split(",").map((item) => item.trim());
    if (selectors.includes(selector)) blocks.push(match[2]);
    match = re.exec(css);
  }
  return blocks;
}

function hasDecl(blocks, property, value) {
  const pattern = new RegExp(`${property}:\\s*${value}`);
  return blocks.some((block) => pattern.test(block));
}

test("the Jobs board is the first page and the shell lists every nav item", () => {
  const app = readFileSync(APP, "utf8");
  assert.match(app, /path="\/" element=\{<BoardPage \/>\}/);
  assert.doesNotMatch(app, /path="\/" element=\{<PlaceholderPage/);
  assert.deepEqual(
    NAV.map((item) => item.label),
    ["Home", "Jobs", "Review", "Today", "Sources", "Activity", "Outreach", "Controls"],
  );
  const shell = readFileSync(SHELL, "utf8");
  assert.match(shell, /NAV\.map/);
  const nav = readFileSync(NAV_SRC, "utf8");
  for (const label of ["Home", "Jobs", "Review", "Today", "Sources", "Activity", "Outreach", "Controls"]) {
    assert.match(nav, new RegExp(`label: "${label}"`));
  }
});

test("nav routes other than Jobs are placeholders named for the page", () => {
  const app = readFileSync(APP, "utf8");
  for (const name of ["Home", "Review", "Today", "Sources", "Activity", "Outreach", "Controls"]) {
    assert.match(app, new RegExp(`path="/${name.toLowerCase()}" element=\\{<PlaceholderPage name="${name}" />\\}`));
  }
  const page = readFileSync(PLACEHOLDER, "utf8");
  assert.match(page, /\{name\} is a placeholder/);
  assert.doesNotMatch(page, /BoardPage|JobCard|match card|batch/i);
});

test("default-board cards show company, title, platform, and activity from the sample", () => {
  const { jobs } = loadDashboard();
  const byId = Object.fromEntries(jobs.map((job) => [job.id, job]));
  const j001 = byId["j_001"];
  const j004 = byId["j_004"];
  const j011 = byId["j_011"];
  assert.ok(j001);
  assert.ok(j004);
  assert.ok(j011);
  assert.equal(j001.company, null);
  assert.equal(j001.title, null);
  assert.equal(j001.platform, "Greenhouse");
  assert.equal(j001.activity, "reading link");
  assert.equal(j004.paused, true);
  assert.equal(j004.activity, "paused by you");
  assert.equal(j011.guided, true);
  const card = readFileSync(JOBCARD, "utf8");
  assert.match(card, /company \?\? platform/);
  assert.match(card, /title !== null \? <span className="r">\{title\}/);
  assert.match(card, /\{platform\}/);
  assert.match(card, /activity !== null \? <span className="m">\{activity\}/);
  assert.match(card, /label="Paused"/);
  assert.match(card, /label="Guided"/);
  const board = readFileSync(BOARD, "utf8");
  assert.match(board, /company=\{job\.company\}/);
  assert.match(board, /title=\{job\.title\}/);
  assert.match(board, /platform=\{job\.platform\}/);
  assert.match(board, /activity=\{job\.activity\}/);
  assert.match(board, /paused=\{job\.paused\}/);
  assert.match(board, /guided=\{job\.guided\}/);
});

test("turning the filter on shows saved, skipped, and failed with no restore or bring-back action", () => {
  const { jobs } = loadDashboard();
  assert.deepEqual(
    jobs.filter((job) => !onDefaultBoard(job)).map((job) => job.id),
    ["j_015", "j_016", "j_017"],
  );
  assert.deepEqual([...columnsToShow(true)].slice(-3), ["Saved", "Skipped", "Failed"]);
  assert.equal(includeHidden("?hidden=1"), true);
  const board = readFileSync(BOARD, "utf8");
  assert.match(board, /showHidden \? jobs : jobs\.filter\(onDefaultBoard\)/);
  assert.doesNotMatch(board, /Bring back|Restore/);
  const application = readFileSync(APPLICATION, "utf8");
  assert.doesNotMatch(application, /Bring back|Restore/);
});

test("opening a matching application sample shows posting, brief review and resume, replies, history, and proof", () => {
  const src = readFileSync(APPLICATION, "utf8");
  assert.match(src, /<h2 className="h">Posting<\/h2>/);
  assert.match(src, /<h2 className="h">Replies<\/h2>/);
  assert.match(src, /<h2 className="h">History<\/h2>/);
  assert.match(src, /<h2 className="h">Proof<\/h2>/);
  assert.match(src, /brief\.review/);
  assert.match(src, /brief\.resume/);
  assert.match(src, /review\.verdict/);
  assert.match(src, /resume\.sections/);
  const data = loadDashboard();
  const j005 = applicationView("j_005", data);
  assert.equal(j005.kind, "application");
  assert.equal(j005.application.brief?.review?.verdict, "PASS");
  assert.equal(j005.application.brief?.resume?.sections[0]?.name, "Experience");
  const j011 = applicationView("j_011", data);
  assert.equal(j011.kind, "application");
  assert.equal(j011.application.job.guided, true);
  assert.match(src, /job\.guided \? "Answer sheet" : "Brief"/);
  const j014 = applicationView("j_014", data);
  assert.equal(j014.kind, "application");
  assert.ok(j014.application.brief?.answers.some((answer) => answer.required && answer.value === null));
  assert.match(src, /unanswered/);
  const j013 = applicationView("j_013", data);
  assert.equal(j013.kind, "application");
  assert.equal(j013.application.replies.length, 1);
  assert.ok(j013.application.proof);
  assert.match(src, /reply\.body/);
  assert.match(src, /proof\.fields/);
  const j002 = applicationView("j_002", data);
  assert.equal(j002.kind, "application");
  assert.equal(j002.application.brief, null);
});

test("the board and application view offer no skip, save, pause, resume, approve, send-back, answer, mark submitted, restore, or record-outcome action", () => {
  const files = [BOARD, APPLICATION, JOBCARD, SHELL, PLACEHOLDER];
  const forbidden = [
    "Bring back",
    "Mark submitted",
    "Send back",
    "Record outcome",
    ">Skip<",
    ">Save<",
    ">Pause<",
    ">Resume<",
    ">Approve<",
    ">Restore<",
    'label="Skip"',
    'label="Save"',
    'label="Pause"',
    'label="Resume"',
    'label="Approve"',
    'label="Restore"',
  ];
  for (const file of files) {
    const src = readFileSync(file, "utf8");
    for (const phrase of forbidden) {
      assert.equal(src.includes(phrase), false, `${path.basename(file)} must not offer ${phrase}`);
    }
    assert.doesNotMatch(src, /<input|<textarea/);
  }
});

test("reduced-motion navigation uses a short cross-fade or a static change", () => {
  const css = readFileSync(APP_CSS, "utf8");
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation:\s*none\s*!important/);
  const fade = /@keyframes fade\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
  assert.match(fade, /opacity/);
  assert.doesNotMatch(fade, /translate|scale|rotate|spring/i);
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\)[\s\S]*\.route\s*\{[^}]*animation:\s*fade 180ms ease/s);
  assert.doesNotMatch(css, /\.route\s*\{[^}]*infinite/s);
  assert.doesNotMatch(css, /\.route\s*\{[^}]*translate/s);
});

test("a.kc in the control reset does not beat board card surface, accent, or inset", () => {
  const css = readFileSync(APP_CSS, "utf8");
  const aKc = declarationsFor(css, "a.kc");
  assert.equal(hasDecl(aKc, "padding", "0(?!\\s+8px)"), false);
  assert.equal(hasDecl(aKc, "border", "0"), false);
  assert.equal(hasDecl(aKc, "background", "none"), false);
  const kc = declarationsFor(css, ".kc");
  assert.equal(hasDecl(kc, "padding", "10px"), true);
  assert.equal(hasDecl(kc, "background", "var\\(--surface\\)"), true);
  assert.match(css, /\.kc\s*\{[^}]*border-left:\s*3px solid/s);
});

test("a.nav in the control reset does not beat sidebar nav padding", () => {
  const css = readFileSync(APP_CSS, "utf8");
  const aNav = declarationsFor(css, "a.nav");
  assert.equal(hasDecl(aNav, "padding", "0(?!\\s+8px)"), false);
  const nav = declarationsFor(css, ".nav");
  assert.equal(hasDecl(nav, "padding", "0 8px"), true);
});

test("sample checking refuses a Url longer than the contract maxLength", () => {
  const tooLong = {
    ...applicationFound,
    posting: {
      ...applicationFound.posting,
      url: `https://example.com/${"x".repeat(2048)}`,
    },
  };
  assert.ok(tooLong.posting.url.length > 2048);
  assert.throws(() => loadFromSamples({ jobs: [] }, [tooLong], openapi), /maxLength/);
  const schema = readFileSync(SCHEMA, "utf8");
  assert.match(schema, /schema\.maxLength/);
});
