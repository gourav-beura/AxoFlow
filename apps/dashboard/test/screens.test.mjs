// AC5, AC6, AC10 and AC11 as server-rendered screens: the failure states, the sample build's labels and wording, and the
// API build's first page. The loading line, the refresh line and the live wiring run in the browser's effects, so
// livePages.test.mjs checks them on the rendered app. Effects do not run on the server.
import assert from "node:assert/strict";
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

test("the API build's first page has no count, columns or sample label, and the job page keeps its Jobs link", () => {
  const board = live.html("/");
  assert.doesNotMatch(board, /id="bview"/);
  assert.doesNotMatch(board, /data-column=/);
  assert.doesNotMatch(visibleText(board), /\b0 jobs?\b/);
  assert.doesNotMatch(visibleText(board), SUBTITLE_NO_SAMPLE);

  const job = live.html("/jobs/12");
  assert.match(job, />Jobs</, "the job page keeps its Jobs link");
  assert.doesNotMatch(job, /Northwind/);
  assert.doesNotMatch(visibleText(job), SUBTITLE_NO_SAMPLE);
});

test("the API build's preview pages may show Preview, sample data, and Home still shows no sample label", () => {
  for (const page of ["/", "/jobs", "/profile"]) {
    assert.doesNotMatch(visibleText(live.html(page)), SUBTITLE_NO_SAMPLE, page);
  }
  for (const page of ["/review", "/today", "/sources", "/activity", "/outreach", "/controls"]) {
    assert.match(visibleText(live.html(page)), /Preview, sample data/, page);
    assert.doesNotMatch(live.html(page), />Sample data</, page);
  }
});

test("the sample build labels every page as sample data, including job pages and placeholders", () => {
  for (const page of ["/", "/jobs", "/jobs/j_002", "/jobs/j_999"]) {
    const html = samples.html(page);
    assert.match(html, /Sample data/, page);
  }
});

test("the sample build keeps the sample wording for empty replies and history", async () => {
  const html = await samples.component(
    "/src/features/application/ApplicationPage.tsx",
    "ApplicationBody",
    { application: { ...applicationFound, replies: [], history: [] }, sample: true },
  );
  assert.match(visibleText(html), /No replies in this sample\./);
  assert.match(visibleText(html), /No history in this sample\./);
});

test("the board's loaded state shows the jobs the API returned, with no sample wording", async () => {
  const html = await live.component("/src/features/board/BoardPage.tsx", "BoardView", { jobs: jobsSample.jobs });
  assert.match(html, /id="bview"/);
  assert.doesNotMatch(visibleText(html), SUBTITLE_NO_SAMPLE);
  assert.ok(jobCards(html).length > 0);
});

test("an empty list is a success: the columns stay, with the count at zero", async () => {
  const html = await live.component("/src/features/board/BoardPage.tsx", "BoardView", { jobs: [] });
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
    assert.doesNotMatch(html, />Jobs</, failure);
  }
});

test("the Jobs link is in the job page's toolbar with a back chevron, not in the page content", () => {
  const html = live.html("/jobs/12");
  const toolbar = /<header id="toolbar">[\s\S]*?<\/header>/.exec(html)?.[0] ?? "";
  assert.match(toolbar, /<a [^>]*class="btn ghost"[^>]*><svg data-icon="back"[\s\S]*?<\/svg>Jobs<\/a>/);
  assert.doesNotMatch(html.slice(html.indexOf("<main"), html.indexOf("</main>")), />Jobs</);
});

test("the application body says no replies or history yet, not in a sample", async () => {
  const html = await live.component("/src/features/application/ApplicationPage.tsx", "ApplicationBody", {
    application: { ...applicationFound, replies: [], history: [] },
    sample: false,
  });
  assert.match(visibleText(html), /No replies yet\./);
  assert.match(visibleText(html), /No history yet\./);
  assert.doesNotMatch(visibleText(html), SUBTITLE_NO_SAMPLE);
});
