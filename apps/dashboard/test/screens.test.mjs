// AC4 to AC8 and AC10 to AC11 as rendered screens: the API build's loading and failure lines, the refresh line, and the
// sample build's label. Effects do not run on the server, so the loaded states are rendered from their props.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import jobsSample from "../../../packages/api/samples/jobs.json" with { type: "json" };
import applicationFound from "../../../packages/api/samples/application-found.json" with { type: "json" };
import { createRenderer, jobCards, visibleText } from "./render.mjs";

const SUBTITLE_NO_SAMPLE = /sample/i;
let live;
let samples;

before(async () => {
  live = await createRenderer({ samples: false });
  samples = await createRenderer({ samples: true });
});

after(async () => {
  await live?.close();
  await samples?.close();
});

test("the API build shows Loading jobs on the board and the job page, with no count, columns or sample label", () => {
  const board = live.html("/");
  assert.match(visibleText(board), /Loading jobs/);
  assert.doesNotMatch(board, /id="bview"/);
  assert.doesNotMatch(board, /data-column=/);
  assert.doesNotMatch(visibleText(board), /\b0 jobs?\b/);
  assert.doesNotMatch(visibleText(board), SUBTITLE_NO_SAMPLE);

  const job = live.html("/jobs/12");
  assert.match(visibleText(job), /Loading jobs/);
  assert.match(job, />Jobs</, "the job page keeps its Jobs link");
  assert.doesNotMatch(job, /Northwind/);
  assert.doesNotMatch(visibleText(job), SUBTITLE_NO_SAMPLE);
});

test("the API build's placeholder pages and nav show no sample label", () => {
  for (const page of ["/home", "/review", "/controls"]) {
    assert.doesNotMatch(visibleText(live.html(page)), SUBTITLE_NO_SAMPLE, page);
  }
});

test("the sample build labels every page as sample data, including job pages and placeholders", () => {
  for (const page of ["/", "/home", "/jobs/j_002", "/jobs/j_999"]) {
    const html = samples.html(page);
    assert.match(html, /Sample data/, page);
  }
});

test("the sample build keeps the sample wording for empty replies and history", async () => {
  const html = await samples.component(
    "/src/features/application/ApplicationPage.tsx",
    "ApplicationBody",
    { application: { ...applicationFound, replies: [], history: [] }, sample: true, notice: undefined },
  );
  assert.match(visibleText(html), /No replies in this sample\./);
  assert.match(visibleText(html), /No history in this sample\./);
});

test("the board's loaded state shows the jobs the API returned, with the refresh line only after a failed refresh", async () => {
  const board = "/src/features/board/BoardPage.tsx";
  const html = await live.component(board, "BoardView", { jobs: jobsSample.jobs, refreshedAt: undefined });
  assert.match(html, /id="bview"/);
  assert.doesNotMatch(visibleText(html), /Couldn't refresh/);
  assert.doesNotMatch(visibleText(html), SUBTITLE_NO_SAMPLE);
  assert.ok(jobCards(html).length > 0);

  const refreshed = await live.component(board, "BoardView", {
    jobs: jobsSample.jobs,
    refreshedAt: new Date(2026, 11, 23, 9, 5).getTime(),
  });
  assert.match(visibleText(refreshed), /Couldn't refresh, last updated at \d/);
  assert.ok(jobCards(refreshed).length > 0, "the data stays on screen");
});

test("an empty list is a success: the columns stay, with the count at zero", async () => {
  const html = await live.component("/src/features/board/BoardPage.tsx", "BoardView", {
    jobs: [],
    refreshedAt: undefined,
  });
  assert.match(html, /data-column="Found"/);
  assert.match(visibleText(html), /0 jobs/);
  assert.doesNotMatch(visibleText(html), /Couldn't load/);
});

test("a failed first load on the board shows its message with Retry, and a 403 gets the forbidden message", async () => {
  const board = "/src/features/board/BoardPage.tsx";
  const failed = await live.component(board, "BoardStateView", { state: { status: "failed", failure: "failed" }, retry: () => undefined });
  assert.match(failed, /role="alert"/);
  assert.match(visibleText(failed), /Couldn.t load jobs\./);
  assert.match(failed, />Retry</);
  assert.doesNotMatch(failed, /id="bview"/);
  const forbidden = await live.component(board, "BoardStateView", { state: { status: "failed", failure: "forbidden" }, retry: () => undefined });
  assert.match(visibleText(forbidden), /This login or address is not allowed to use the dashboard\./);
  assert.doesNotMatch(visibleText(forbidden), /Couldn.t load jobs/);
  assert.match(forbidden, />Retry</);
});

test("the board and the job page keep one polite status line that carries Loading jobs, so the text is announced", async () => {
  const board = await live.component("/src/features/board/BoardPage.tsx", "BoardStateView", { state: { status: "loading" }, retry: () => undefined });
  assert.match(board, /<p role="status"[^>]*>Loading jobs<\/p>/);
  const failed = await live.component("/src/features/board/BoardPage.tsx", "BoardStateView", { state: { status: "failed", failure: "failed" }, retry: () => undefined });
  assert.match(failed, /<p role="status"[^>]*><\/p>/, "the same region stays in the page when loading ends in a failure");
  const job = await live.component("/src/features/application/ApplicationPage.tsx", "ApplicationStateView", { state: { status: "loading" }, retry: () => undefined }, "/jobs/12");
  assert.match(job, /<p role="status"[^>]*>Loading jobs<\/p>/);
});

test("a failed first load on the job page shows its message, Retry and the Jobs link, for each failure", async () => {
  const page = "/src/features/application/ApplicationPage.tsx";
  const cases = [
    ["failed", "Couldn.t load this job\\."],
    ["not-found", "No job has this id\\."],
    ["forbidden", "This login or address is not allowed to use the dashboard\\."],
  ];
  for (const [failure, message] of cases) {
    const html = await live.component(page, "ApplicationStateView", { state: { status: "failed", failure }, retry: () => undefined }, "/jobs/12");
    assert.match(visibleText(html), new RegExp(message), failure);
    assert.match(html, /role="alert"/, failure);
    assert.match(html, />Retry</, failure);
    assert.match(html, />Jobs</, failure);
  }
});

test("the Jobs link sits in its own row on the job page, so the button is not stretched across the column", async () => {
  const page = "/src/features/application/ApplicationPage.tsx";
  const loading = await live.component(page, "ApplicationStateView", { state: { status: "loading" }, retry: () => undefined }, "/jobs/12");
  assert.match(loading, /<div class="row[^"]*"><a [^>]*class="btn ghost"[^>]*>Jobs<\/a><\/div>/);
  const failed = await live.component(page, "ApplicationStateView", { state: { status: "failed", failure: "failed" }, retry: () => undefined }, "/jobs/12");
  assert.match(failed, /<div class="row[^"]*"><a [^>]*class="btn ghost"[^>]*>Jobs<\/a><\/div>/);
});

test("the live job page asks for the id in its URL and reports its heading only when the job is loaded", () => {
  const source = readFileSync(new URL("../src/features/application/ApplicationPage.tsx", import.meta.url), "utf8");
  assert.match(source, /useLiveResource<Application, Failure>\(\{\s*cacheKey: `application:\$\{id\}`,\s*load: applicationLoad\(id\),/);
  assert.match(source, /useReportJobHeading\(\s*applicationHeading\(state\)\s*\)/);
});

test("the application body names null fields and says no replies or history yet, not in a sample", async () => {
  const html = await live.component("/src/features/application/ApplicationPage.tsx", "ApplicationBody", {
    application: { ...applicationFound, replies: [], history: [] },
    sample: false,
    notice: new Date(2026, 11, 23, 9, 5).getTime(),
  });
  assert.match(visibleText(html), /No replies yet\./);
  assert.match(visibleText(html), /No history yet\./);
  assert.doesNotMatch(visibleText(html), SUBTITLE_NO_SAMPLE);
  assert.match(visibleText(html), /Couldn't refresh, last updated at/);
});
