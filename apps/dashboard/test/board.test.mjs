// Column mapping, default-board filter, and the missing-application fallback.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { applicationView, load, loadDashboard, loadFromSamples } from "../src/api/load.ts";
import { schemaParseCalls } from "../src/api/schema.ts";
import { proofTableAt390, reducedMotionOnNavigation, withPrefersReducedMotion } from "./layout.mjs";
import { generateOpenApiTypes } from "./openapi-types.mjs";
import {
  actionControls,
  afterHeading,
  boardColumns,
  createRenderer,
  hasInput,
  jobCards,
  jobFieldList,
  visibleText,
} from "./render.mjs";
import { applicationHref, includeHidden, jobsHref } from "../src/components/hiddenFilter.ts";
import { jobHeading } from "../src/components/jobHeading.ts";
import { jobFields } from "../src/features/application/jobFields.ts";
import { columnForJob, onDefaultBoard } from "../src/features/board/columns.ts";
import { documentTitle, NAV, pageTitle } from "../src/features/shell/nav.ts";
import openapi from "../../../packages/api/openapi.json" with { type: "json" };
import applicationAwaitingApproval from "../../../packages/api/samples/application-awaiting-approval.json" with { type: "json" };
import applicationFound from "../../../packages/api/samples/application-found.json" with { type: "json" };
import applicationNeedsYou from "../../../packages/api/samples/application-needs-you.json" with { type: "json" };
import applicationSubmitted from "../../../packages/api/samples/application-submitted.json" with { type: "json" };
import applicationWithYou from "../../../packages/api/samples/application-with-you.json" with { type: "json" };
import jobsSample from "../../../packages/api/samples/jobs.json" with { type: "json" };

const SCORING = { state: "idle", sent: 0, waiting: 0, stale: 0, nextAt: null };

// A search that has not run, in the contract's shape.
const PULL = {
  on: true,
  titlesSaved: true,
  searched: false,
  running: null,
  lastFinished: null,
  againAt: null,
  nextAt: "2026-12-25T00:00:00.000Z",
  leftOutByLocation: 0,
  leftOutByOther: 0,
  notShown: 0,
};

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
  assert.throws(() => loadFromSamples({ jobs: [], pull: PULL, scoring: SCORING, writing: { on: true }, extra: true }, [], openapi));
  assert.throws(() => loadFromSamples({ jobs: "nope" }, [], openapi));
  const empty = loadFromSamples({ jobs: [], pull: PULL, scoring: SCORING, writing: { on: true } }, [], openapi);
  assert.deepEqual(empty.jobs, []);
  assert.equal(loadDashboard().jobs.length, 18);
});

test("the sample-loading path the board uses checks each sample against the contract", () => {
  assert.throws(() => load({ jobs: [], pull: PULL, scoring: SCORING, writing: { on: true }, extra: true }, [], openapi));
  assert.throws(() => load({ jobs: "nope" }, [], openapi));
  const data = load();
  assert.equal(data.jobs.length, 18);
  assert.ok(data.applications["j_013"]);
});

test("load() returns data only after parseAgainstSchema runs", () => {
  const invalid = {
    jobs: [{ ...jobsSample.jobs[0], stage: "not-a-stage" }],
  };
  const beforeThrow = schemaParseCalls();
  assert.throws(() => load(invalid, [], openapi), /enum/);
  assert.ok(schemaParseCalls() > beforeThrow);
  const beforeOk = schemaParseCalls();
  const data = load({ jobs: [], pull: PULL, scoring: SCORING, writing: { on: true } }, [], openapi);
  assert.deepEqual(data.jobs, []);
  assert.ok(schemaParseCalls() > beforeOk);
});

const APP_CSS = fileURLToPath(new URL("../src/app/app.css", import.meta.url));
const TYPES = fileURLToPath(new URL("../src/api/types.ts", import.meta.url));
const SHELL = fileURLToPath(new URL("../src/features/shell/Shell.tsx", import.meta.url));

test("opening a nav item or a job card names that view in the page title", () => {
  assert.equal(pageTitle("/jobs", undefined), "Jobs");
  assert.equal(pageTitle("/", undefined), "Home");
  assert.equal(
    pageTitle("/jobs/j_002", "Northwind Analytics · Data Platform Engineer"),
    "Northwind Analytics · Data Platform Engineer",
  );
  assert.equal(documentTitle("/jobs", undefined), "Jobs · AxoFlow");
  assert.equal(documentTitle("/review", undefined), "Review · AxoFlow");
  const shell = readFileSync(SHELL, "utf8");
  assert.match(shell, /document\.title/);
  assert.match(shell, /\.focus\(/);
});

test("the brand mark is the 44px mascot, beside the name", () => {
  const shell = readFileSync(SHELL, "utf8");
  assert.match(shell, /<Axolotl state=\{moodOf\(moods\.values\(\)\)\} size=\{44\} \/>\s*AxoFlow/);
});

test("a card header wraps company and platform instead of clipping them", () => {
  const css = readFileSync(APP_CSS, "utf8");
  for (const selector of ["\\.kn", "\\.kc \\.m"]) {
    const block = new RegExp(`${selector}\\s*\\{[^}]+\\}`).exec(css)?.[0] ?? "";
    assert.match(block, /overflow-wrap:\s*anywhere/, selector);
    assert.match(block, /min-width:\s*0/, selector);
    assert.doesNotMatch(block, /white-space:\s*nowrap/, selector);
  }
  assert.match(/\.kc \.m\s*\{[^}]+\}/.exec(css)?.[0] ?? "", /flex-wrap:\s*wrap/);
});

test("request and response types come from packages/api/openapi.json, not sample JSON", () => {
  const src = readFileSync(TYPES, "utf8");
  assert.doesNotMatch(src, /samples\//);
  assert.equal(src, generateOpenApiTypes(openapi));
});

test("a dashboard type that disagrees with packages/api/openapi.json fails the types check", () => {
  const mutated = structuredClone(openapi);
  mutated.components.schemas.Job.properties.column = { type: "string" };
  mutated.components.schemas.Job.required.push("column");
  assert.notEqual(generateOpenApiTypes(mutated), readFileSync(TYPES, "utf8"));
});

test("the saved-skipped-failed filter stays on the job link and the Jobs href", () => {
  assert.equal(includeHidden(""), false);
  assert.equal(includeHidden("?hidden=1"), true);
  assert.equal(jobsHref("?hidden=1"), "/jobs?hidden=1");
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

test("the Details rows include briefVersion from the list record", () => {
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

test("running text on the application page caps line length", () => {
  const css = readFileSync(APP_CSS, "utf8");
  assert.match(css, /\.jmain p\s*\{[^}]*max-width:\s*40rem/s);
});

// The current nav link, with its icon, is Jobs.
const JOBS_IS_CURRENT = /class="nav on"[^>]*>(?:(?!<\/a>)[\s\S])*<span>Jobs<\/span><\/a>/;
const SCHEMA = fileURLToPath(new URL("../src/api/schema.ts", import.meta.url));
const NAV_LABELS = ["Home", "Jobs", "Review", "Today", "Activity", "Outreach", "Sources", "Profile and criteria", "Controls"];
const PLACEHOLDERS = ["Review", "Today", "Sources", "Activity", "Outreach", "Controls"];

/** @type {{ html: (url: string) => string, close: () => Promise<void> } | undefined} */
let renderer;

before(async () => {
  renderer = await createRenderer({ samples: true });
});

after(async () => {
  await renderer?.close();
});

function screen(url, basename) {
  assert.ok(renderer, "renderer");
  return renderer.html(url, basename);
}

function assertNav(html) {
  const nav = /<nav id="side"[\s\S]*?<\/nav>/.exec(html)?.[0] ?? "";
  const labels = [...nav.matchAll(/<span>([^<]*)<\/span><\/a>/g)].map((match) => match[1]);
  assert.deepEqual(labels, NAV_LABELS);
}

function assertNoActions(html, where) {
  assert.deepEqual(actionControls(html), [], `${where} must not offer pipeline actions`);
  const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
  assert.equal(hasInput(main), false, `${where} must not offer inputs in the page`);
  // The one input is the toolbar's search, and only on the board.
  const inputs = [...html.matchAll(/<(?:input|textarea)\b[^>]*>/g)].map((match) => /aria-label="([^"]*)"/.exec(match[0])?.[1]);
  assert.deepEqual(inputs, where.startsWith("/jobs/") ? [] : ["Search jobs"], `${where} inputs`);
}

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

test("the Jobs board is at /jobs and the shell lists every nav item", () => {
  const html = screen("/jobs");
  const text = visibleText(html);
  assert.match(html, /id="bview"/);
  assert.match(html, /data-column="Found"/);
  assert.match(text, /Jobs/);
  assertNav(html);
  assert.deepEqual(
    NAV.map((item) => item.label),
    NAV_LABELS,
  );
});

test("nav routes other than Jobs are placeholders named for the page", () => {
  for (const name of PLACEHOLDERS) {
    const html = screen(`/${name.toLowerCase()}`);
    const text = visibleText(html);
    assert.match(text, new RegExp(`${name} is a placeholder`));
    assert.doesNotMatch(html, /id="bview"/);
    assert.doesNotMatch(html, /data-column=/);
    assert.doesNotMatch(text, /match card|Review batch/i);
    assertNav(html);
  }
});

function assertCardShowsSample(card, job) {
  assert.ok(card, `missing default-board card ${job.id}`);
  if (job.company !== null) {
    assert.equal(card.text.includes(job.company), true, `${job.id} company`);
  }
  if (job.title !== null) {
    assert.equal(card.text.includes(job.title), true, `${job.id} title`);
  }
  assert.equal(card.text.includes(job.platform), true, `${job.id} platform`);
  if (job.activity !== null) {
    assert.equal(card.text.includes(job.activity), true, `${job.id} activity`);
  }
}

const localTime = (value) => new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

// The Details rows for a sample job, without the pay range, which comes from the posting. A null value has no row.
function expectedFieldsFromSample(job) {
  return [
    ["Platform", job.platform],
    ["Source", job.source],
    ["Location", job.location],
    ["Remote", job.remote === null ? null : job.remote ? "Yes" : "No"],
    ["Found", localTime(job.foundAt)],
    ["Updated", localTime(job.updatedAt)],
    ["Applied", job.submittedAt === null ? null : localTime(job.submittedAt)],
    ["Outcome", job.outcome === null ? null : job.outcome[0].toUpperCase() + job.outcome.slice(1)],
    ["Reason", job.reason],
    ["Brief version", job.briefVersion === null ? null : String(job.briefVersion)],
  ];
}

function assertJobFieldsFromSample(html, job) {
  const fields = jobFieldList(html);
  for (const [label, value] of expectedFieldsFromSample(job)) {
    const got = fields.find((field) => field.label === label);
    if (value === null) {
      assert.equal(got, undefined, `${job.id} must leave out ${label}`);
      continue;
    }
    assert.ok(got, `${job.id} missing job field ${label}`);
    assert.equal(got.value, value.replace(/\s+/g, " "), `${job.id} ${label}`);
  }
}

function sectionText(html, heading) {
  return visibleText(afterHeading(html, heading));
}

test("rendered Jobs board columns follow the ARCHITECTURE.md table", () => {
  const html = screen("/jobs");
  const columns = boardColumns(html);
  assert.deepEqual(
    columns.map((column) => column.column),
    ["Found", "Preparing", "Needs you", "Ready", "Applied", "Replies"],
  );
  const shown = jobsSample.jobs.filter((job) => onDefaultBoard(job));
  const placed = [];
  for (const column of columns) {
    for (const card of column.cards) {
      assert.equal(COLUMN_BY_ID[card.id], column.column, `${card.id} rendered in ${column.column}`);
      placed.push(card.id);
    }
  }
  assert.deepEqual(
    [...placed].sort(),
    shown.map((job) => job.id).sort(),
  );
});

test("default-board cards show company, title, platform, and activity from the sample", () => {
  const html = screen("/jobs");
  const { jobs } = loadDashboard();
  const cards = jobCards(html);
  const shown = jobs.filter(onDefaultBoard);
  assert.equal(cards.length, shown.length);
  for (const job of shown) {
    assertCardShowsSample(
      cards.find((card) => card.id === job.id),
      job,
    );
  }
  const hidden = jobs.filter((job) => !onDefaultBoard(job));
  for (const job of hidden) {
    assert.equal(
      cards.some((card) => card.id === job.id),
      false,
      `${job.id} must stay off the default board`,
    );
  }
});

test("turning the filter on shows saved, skipped, and failed with no restore or bring-back action", () => {
  const off = visibleText(screen("/jobs"));
  assert.doesNotMatch(off, /Pinecrest Cloud/);
  assert.doesNotMatch(off, /Sable Retail/);
  assert.doesNotMatch(off, /Granite Robotics/);
  const html = screen("/jobs?hidden=1");
  const text = visibleText(html);
  assert.match(text, /Pinecrest Cloud/);
  assert.match(text, /Staff Engineer/);
  assert.match(text, /Ashby/);
  assert.match(text, /Sable Retail/);
  assert.match(text, /Backend Engineer/);
  assert.match(text, /Lever/);
  assert.match(text, /Granite Robotics/);
  assert.match(text, /Software Engineer/);
  assert.match(text, /Workable/);
  assert.match(html, /data-column="Saved"/);
  assert.match(html, /data-column="Skipped"/);
  assert.match(html, /data-column="Failed"/);
  assertNoActions(html, "/jobs?hidden=1 filtered board");
});

test("opening a matching application sample shows posting, brief review and resume, replies, history, and proof", () => {
  const j002Html = screen("/jobs/j_002");
  const j002 = visibleText(j002Html);
  assertJobFieldsFromSample(j002Html, applicationFound.job);
  assert.match(sectionText(j002Html, "Posting"), /https:\/\/boards\.example\.com\/northwind-analytics\/jobs\/4421/);
  assert.match(sectionText(j002Html, "Posting"), /Northwind Analytics is hiring a data platform engineer/);
  assert.match(sectionText(j002Html, "Replies"), /No replies in this sample/);
  assert.match(sectionText(j002Html, "History"), /Found on the Greenhouse feed/);
  assert.equal(afterHeading(j002Html, "Brief"), "");
  assert.equal(afterHeading(j002Html, "Proof"), "");
  assert.doesNotMatch(j002, /Answer sheet/);

  const j005Html = screen("/jobs/j_005");
  assertJobFieldsFromSample(j005Html, applicationAwaitingApproval.job);
  const j005Brief = sectionText(j005Html, "Brief");
  assert.match(sectionText(j005Html, "Posting"), /https:\/\/boards\.example\.com\/lumen-pay\/jobs\/1182/);
  assert.match(sectionText(j005Html, "Posting"), /Lumen Pay is hiring a platform engineer/);
  assert.match(j005Brief, /Review PASS/);
  assert.match(j005Brief, /Years of experience with Kubernetes/);
  assert.match(j005Brief, /Four years, running production clusters/);
  assert.match(j005Brief, /Why this company\?/);
  assert.match(j005Brief, /The payments team is rebuilding its ledger on event streams/);
  assert.match(j005Brief, /Notice period/);
  assert.match(j005Brief, /Four weeks/);
  assert.match(sectionText(j005Html, "Résumé"), /Built the ingestion service in Rust/);
  assert.match(sectionText(j005Html, "Résumé"), /Migrated 40 services to Kubernetes/);
  assert.match(sectionText(j005Html, "Replies"), /No replies in this sample/);
  assert.match(sectionText(j005Html, "History"), /Brief ready for approval/);

  const j011Html = screen("/jobs/j_011");
  assertJobFieldsFromSample(j011Html, applicationWithYou.job);
  const sheet = sectionText(j011Html, "Answer sheet");
  assert.match(sheet, /Are you legally able to work in the UK\?/);
  assert.match(sheet, /Moved a ledger service from batch to streaming/);
  assert.match(sectionText(j011Html, "Posting"), /https:\/\/jobs\.example\.com\/orchard-credit\/senior-backend/);
  assert.match(sectionText(j011Html, "Posting"), /Orchard Credit is hiring a senior backend engineer/);
  assert.match(sectionText(j011Html, "History"), /Chose guided mode/);
  assert.match(sectionText(j011Html, "Replies"), /No replies in this sample/);

  const j014Html = screen("/jobs/j_014");
  assertJobFieldsFromSample(j014Html, applicationNeedsYou.job);
  const unanswered = sectionText(j014Html, "Brief");
  assert.match(unanswered, /Years of experience with Terraform/);
  assert.match(unanswered, /No answer yet/);
  assert.match(unanswered, /Required/);
  assert.match(sectionText(j014Html, "Posting"), /https:\/\/boards\.example\.com\/ironbridge-health\/jobs\/5530/);
  assert.match(sectionText(j014Html, "History"), /New question sent to you/);
  assert.match(sectionText(j014Html, "Replies"), /No replies in this sample/);

  const j013Html = screen("/jobs/j_013");
  assertJobFieldsFromSample(j013Html, applicationSubmitted.job);
  const j013Brief = sectionText(j013Html, "Brief");
  assert.equal(j013Brief.includes("Notice period"), true, "j_013 brief Notice period");
  assert.equal(j013Brief.includes("Four weeks"), true, "j_013 brief Four weeks");
  assert.equal(j013Brief.includes("Years of experience with Go"), true, "j_013 brief Go");
  assert.equal(j013Brief.includes("Three years"), true, "j_013 brief Three years");
  for (const answer of applicationSubmitted.brief.answers) {
    assert.equal(j013Brief.includes(answer.question), true, `j_013 brief ${answer.question}`);
    if (answer.value !== null) {
      assert.equal(j013Brief.includes(answer.value), true, `j_013 brief ${answer.value}`);
    }
  }
  assert.match(sectionText(j013Html, "Posting"), /https:\/\/boards\.example\.com\/vantage-software\/jobs\/7716/);
  assert.match(sectionText(j013Html, "Replies"), /Thanks for applying/);
  assert.match(sectionText(j013Html, "History"), /Submitted with a confirmation page/);
  const proof = sectionText(j013Html, "Proof");
  assert.match(proof, /Match/);
  assert.match(proof, /sam\.rivera@example\.com/);
});

test("opening a card with no application sample shows list fields and does not invent application data", () => {
  for (const id of ["j_003", "j_018"]) {
    const html = screen(`/jobs/${id}`);
    const text = visibleText(html);
    const job = jobsSample.jobs.find((item) => item.id === id);
    assert.ok(job, id);
    assertJobFieldsFromSample(html, job);
    assert.match(text, /full application sample is not in the contract yet/i);
    assert.equal(afterHeading(html, "Posting"), "", id);
    assert.equal(afterHeading(html, "Brief"), "", id);
    assert.equal(afterHeading(html, "Answer sheet"), "", id);
    assert.equal(afterHeading(html, "Replies"), "", id);
    assert.equal(afterHeading(html, "History"), "", id);
    assert.equal(afterHeading(html, "Proof"), "", id);
    assert.equal(afterHeading(html, "Résumé"), "", id);
  }
});

test("the board and application view offer no skip, save, pause, resume, approve, send-back, answer, mark submitted, restore, or record-outcome action", () => {
  const urls = [
    "/jobs",
    "/jobs?hidden=1",
    "/jobs/j_004",
    "/jobs/j_005",
    "/jobs/j_011",
    "/jobs/j_013",
    "/jobs/j_014",
    "/jobs/j_015",
    "/jobs/j_016",
    "/jobs/j_017",
  ];
  for (const url of urls) {
    assertNoActions(screen(url), url);
  }
});

test("reduced-motion navigation uses a short cross-fade or a static change", () => {
  const css = readFileSync(APP_CSS, "utf8");
  const motion = withPrefersReducedMotion(() => {
    const screens = ["/jobs", "/review", "/jobs/j_002"].map((url) => {
      const html = screen(url);
      assert.match(html, /data-reduced-motion="reduce"/);
      return { html, text: visibleText(html) };
    });
    assert.match(screens[0].text, /Northwind Analytics/);
    assert.match(screens[1].text, /Review is a placeholder/);
    assert.match(screens[2].text, /Northwind Analytics is hiring a data platform engineer/);
    return reducedMotionOnNavigation(screens, css);
  });
  assert.equal(motion.screensChange, true);
  assert.equal(motion.slides, false);
  assert.equal(motion.loops, false);
  assert.equal(motion.springs, false);
  assert.equal(motion.staticOrFade, true);
});

test("reduced-motion navigation fails when the screens do not change", () => {
  const html = `<main class="route">same</main>`;
  const css = `@media (prefers-reduced-motion: reduce) { * { animation: none; } }`;
  const motion = reducedMotionOnNavigation(
    [
      { html, text: "same" },
      { html, text: "same" },
      { html, text: "same" },
    ],
    css,
  );
  assert.equal(motion.screensChange, false);
});

test("reduced-motion navigation fails when a used selector slides or loops", () => {
  const html = `<main class="route"><a class="kc" href="/jobs/j_002">card</a></main>`;
  const css = `
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { animation: none !important; transition: none !important; }
      .kc { animation: slide-in 400ms infinite; }
    }
    @keyframes slide-in {
      from { transform: translateX(40px); }
      to { transform: none; }
    }
  `;
  const motion = reducedMotionOnNavigation([{ html, text: "card" }], css);
  assert.equal(motion.slides, true, "a slide on .kc must fail the reduced-motion check");
  assert.equal(motion.loops, true, "a looping animation on .kc must fail the reduced-motion check");
});

test("reduced-motion navigation fails for a left slide that does not use slide, translate, spring, or infinite", () => {
  const html = `<main class="route">board</main>`;
  const css = `
    @media (prefers-reduced-motion: reduce) {
      .route { animation: go 400ms ease; }
    }
    @keyframes go {
      from { left: 40px; }
      to { left: 0; }
    }
  `;
  assert.doesNotMatch(css, /slide|translate|spring|infinite/);
  const motion = reducedMotionOnNavigation([{ html, text: "board" }], css);
  assert.equal(motion.slides, true, "a left animation must fail the reduced-motion check");
});

test("the j_013 proof table fits a 390px viewport without clipping Match or the email read-back", () => {
  const html = screen("/jobs/j_013");
  const css = readFileSync(APP_CSS, "utf8");
  const layout = proofTableAt390(html, css);
  assert.ok(layout.email?.includes("sam.rivera@example.com"), "email read-back must be in the table");
  assert.equal(layout.matchHeader, "Match");
  assert.ok(layout.tableWidth <= layout.cardWidth, `table ${layout.tableWidth}px wider than card ${layout.cardWidth}px`);
  assert.equal(layout.emailClipped, false, "email read-back is clipped");
  assert.equal(layout.matchClipped, false, "Match column is clipped");
});

test("the 390px proof-table check fails when table-layout:fixed is removed and the table grows past the card", () => {
  const html = `
    <table class="proof">
      <tr><th>Field</th><th>Approved</th><th>Read back</th><th>Match</th></tr>
      <tr><td>Email</td><td>sam.rivera@example.com</td><td>sam.rivera@example.com</td><td>Yes</td></tr>
    </table>
  `;
  const css = `
    .pad { padding: 12px 16px 16px; }
    .cardp { padding: 16px; }
    .card { border: 1px solid #000; }
    .proof { width: 100%; }
    .proof th, .proof td {
      padding: 8px 6px;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
  `;
  const layout = proofTableAt390(html, css);
  assert.ok(layout.email?.includes("sam.rivera@example.com"));
  assert.ok(
    layout.tableWidth > layout.cardWidth,
    `wrapping cells must not hide overflow: table ${layout.tableWidth}px card ${layout.cardWidth}px`,
  );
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

test("jobCards reads a prod-prefix card href as the job id, not the jobs path segment", () => {
  const html = `<a class="kc" href="/jobs/jobs/j_002">Northwind</a>`;
  const cards = jobCards(html);
  assert.equal(cards[0]?.id, "j_002");
  assert.match(cards[0]?.href ?? "", /\/jobs\/jobs\/j_002/);
});

test("App supplies BrowserRouter basename from Vite BASE_URL", () => {
  const src = readFileSync(new URL("../src/app/App.tsx", import.meta.url), "utf8");
  assert.match(src, /BrowserRouter/);
  assert.match(src, /import\.meta\.env\.BASE_URL/);
  assert.match(src, /basename=\{/);
});

test("a /job-dev basename keeps board and job routes as /jobs and /jobs/:id", () => {
  const board = screen("/job-dev/jobs", "/job-dev");
  assert.match(board, /id="bview"/);
  const cards = jobCards(board);
  assert.ok(cards.some((card) => card.href.startsWith("/job-dev/jobs/")));
  const jobsNav = /<nav id="side"[\s\S]*?<\/nav>/.exec(board)?.[0] ?? "";
  assert.match(jobsNav, JOBS_IS_CURRENT);

  const job = screen("/job-dev/jobs/j_002", "/job-dev");
  assert.match(visibleText(job), /Northwind Analytics is hiring a data platform engineer/);
  const jobNav = /<nav id="side"[\s\S]*?<\/nav>/.exec(job)?.[0] ?? "";
  assert.match(jobNav, JOBS_IS_CURRENT);
  assert.match(jobNav, /href="\/job-dev\/jobs"/);

  const filtered = screen("/job-dev/jobs?hidden=1", "/job-dev");
  const hidden = jobCards(filtered).find((card) => card.id === "j_015");
  assert.ok(hidden);
  assert.match(hidden.href, /\/job-dev\/jobs\/j_015/);
  assert.match(hidden.href, /hidden=1/);
});

test("App BrowserRouter basename for /job-dev/ keeps board and job routes", async () => {
  const published = await createRenderer({ samples: true, base: "/job-dev/" });
  try {
    const board = published.htmlFromApp("/job-dev/jobs");
    assert.match(board, /id="bview"/);
    const cards = jobCards(board);
    assert.ok(cards.some((card) => card.href.startsWith("/job-dev/jobs/")));
    const jobsNav = /<nav id="side"[\s\S]*?<\/nav>/.exec(board)?.[0] ?? "";
    assert.match(jobsNav, JOBS_IS_CURRENT);

    const job = published.htmlFromApp("/job-dev/jobs/j_002");
    assert.match(visibleText(job), /Northwind Analytics is hiring a data platform engineer/);
    const jobNav = /<nav id="side"[\s\S]*?<\/nav>/.exec(job)?.[0] ?? "";
    assert.match(jobNav, JOBS_IS_CURRENT);
    assert.match(jobNav, /href="\/job-dev\/jobs"/);

    const filtered = published.htmlFromApp("/job-dev/jobs?hidden=1");
    const hidden = jobCards(filtered).find((card) => card.id === "j_015");
    assert.ok(hidden);
    assert.match(hidden.href, /\/job-dev\/jobs\/j_015/);
    assert.match(hidden.href, /hidden=1/);
  } finally {
    await published.close();
  }
});

test("App BrowserRouter basename for local Vite BASE_URL / keeps board and job routes at /jobs", async () => {
  const local = await createRenderer({ samples: true, base: "/" });
  try {
    const board = local.htmlFromApp("/jobs");
    assert.match(board, /id="bview"/);
    const cards = jobCards(board);
    assert.ok(cards.some((card) => card.href.startsWith("/jobs/")));
    assert.equal(
      cards.some((card) => card.href.includes("/job-dev/")),
      false,
      "local board card hrefs must not use /job-dev/",
    );
    assert.equal(
      cards.some((card) => card.href.includes("/jobs/jobs/")),
      false,
      "local board card hrefs must not use /jobs/jobs/",
    );
    const jobsNav = /<nav id="side"[\s\S]*?<\/nav>/.exec(board)?.[0] ?? "";
    assert.match(jobsNav, JOBS_IS_CURRENT);

    const job = local.htmlFromApp("/jobs/j_002");
    assert.match(visibleText(job), /Northwind Analytics is hiring a data platform engineer/);
    const jobNav = /<nav id="side"[\s\S]*?<\/nav>/.exec(job)?.[0] ?? "";
    assert.match(jobNav, JOBS_IS_CURRENT);
    assert.match(jobNav, /href="\/jobs"/);
    assert.doesNotMatch(jobNav, /\/job-dev\//);

    const filtered = local.htmlFromApp("/jobs?hidden=1");
    const hidden = jobCards(filtered).find((card) => card.id === "j_015");
    assert.ok(hidden);
    assert.match(hidden.href, /\/jobs\/j_015/);
    assert.doesNotMatch(hidden.href, /\/job-dev\//);
    assert.doesNotMatch(hidden.href, /\/jobs\/jobs\//);
    assert.match(hidden.href, /hidden=1/);
  } finally {
    await local.close();
  }
});

test("a /jobs basename keeps board and job routes as /jobs and /jobs/:id", () => {
  const board = screen("/jobs/jobs", "/jobs");
  assert.match(board, /id="bview"/);
  const cards = jobCards(board);
  assert.ok(cards.some((card) => card.href.startsWith("/jobs/jobs/")));
  const jobsNav = /<nav id="side"[\s\S]*?<\/nav>/.exec(board)?.[0] ?? "";
  assert.match(jobsNav, JOBS_IS_CURRENT);

  const job = screen("/jobs/jobs/j_002", "/jobs");
  assert.match(visibleText(job), /Northwind Analytics is hiring a data platform engineer/);
  const jobNav = /<nav id="side"[\s\S]*?<\/nav>/.exec(job)?.[0] ?? "";
  assert.match(jobNav, JOBS_IS_CURRENT);
  assert.match(jobNav, /href="\/jobs\/jobs"/);

  const filtered = screen("/jobs/jobs?hidden=1", "/jobs");
  const hidden = jobCards(filtered).find((card) => card.id === "j_015");
  assert.ok(hidden);
  assert.match(hidden.href, /\/jobs\/jobs\/j_015/);
  assert.match(hidden.href, /hidden=1/);
});

test("App BrowserRouter basename for /jobs/ keeps board and job routes", async () => {
  const published = await createRenderer({ samples: true, base: "/jobs/" });
  try {
    const board = published.htmlFromApp("/jobs/jobs");
    assert.match(board, /id="bview"/);
    const cards = jobCards(board);
    assert.ok(cards.some((card) => card.href.startsWith("/jobs/jobs/")));
    const jobsNav = /<nav id="side"[\s\S]*?<\/nav>/.exec(board)?.[0] ?? "";
    assert.match(jobsNav, JOBS_IS_CURRENT);

    const job = published.htmlFromApp("/jobs/jobs/j_002");
    assert.match(visibleText(job), /Northwind Analytics is hiring a data platform engineer/);
    const jobNav = /<nav id="side"[\s\S]*?<\/nav>/.exec(job)?.[0] ?? "";
    assert.match(jobNav, JOBS_IS_CURRENT);
    assert.match(jobNav, /href="\/jobs\/jobs"/);

    const filtered = published.htmlFromApp("/jobs/jobs?hidden=1");
    const hidden = jobCards(filtered).find((card) => card.id === "j_015");
    assert.ok(hidden);
    assert.match(hidden.href, /\/jobs\/jobs\/j_015/);
    assert.match(hidden.href, /hidden=1/);
  } finally {
    await published.close();
  }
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
  assert.throws(() => loadFromSamples({ jobs: [], pull: PULL, scoring: SCORING, writing: { on: true } }, [tooLong], openapi), /maxLength/);
  const schema = readFileSync(SCHEMA, "utf8");
  assert.match(schema, /schema\.maxLength/);
});
