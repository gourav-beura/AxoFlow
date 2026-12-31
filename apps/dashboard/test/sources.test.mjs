import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import jobsSample from "../../../packages/api/samples/jobs.json" with { type: "json" };
import { createRenderer, visibleText } from "./render.mjs";
import { createFakeWindow, installGlobals } from "./fakeDom.mjs";
import { fakeClock } from "./fakes.mjs";

const css = readFileSync(new URL("../src/features/sources/sources.css", import.meta.url), "utf8");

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

const pull = jobsSample.pull;

test("Sources keeps the real pull line apart from invented coverage, cards, and run settings", async () => {
  const html = await live.component("/src/features/sources/SourcesView.tsx", "SourcesView", {
    pull,
    sources: undefined,
  }, "/sources");
  const text = visibleText(html);
  assert.match(text, /Preview, sample data/);
  assert.match(text, /Last search finished/);
  assert.match(text, /1021/);
  assert.match(text, /1068/);
  assert.match(text, /Run settings/);
  assert.match(text, /These are sample settings/);
  assert.match(text, /The real run did not change/);
  assert.match(html, /href="\/controls"/);
  assert.match(text, /Search coverage/);
  assert.match(text, /Greenhouse company boards/);
  assert.match(text, /Ashby company boards/);
  assert.match(text, /Lever company boards/);
  assert.match(text, /Workday sites/);
  assert.match(text, /We fill these/);
  assert.match(text, /Guided/);
  assert.match(text, /Your criteria run first/);
  assert.match(html, /href="\/profile"/);
  assert.doesNotMatch(text, /Run now/);
  assert.doesNotMatch(text, /Add a source/);
  assert.doesNotMatch(text, /Search across job platforms/);
  assert.doesNotMatch(text, /Last search finished[^.]*38 found/);
  assert.match(text, /38 found, 7 kept/);
});

test("Sources says when search is off or no titles are saved, with a Profile link", async () => {
  const off = await live.component("/src/features/sources/SourcesView.tsx", "SourcesView", {
    pull: { ...pull, on: false },
  }, "/sources");
  assert.match(visibleText(off), /Automatic job search is off/);
  assert.match(off, /href="\/profile"/);

  const noTitles = await live.component("/src/features/sources/SourcesView.tsx", "SourcesView", {
    pull: { ...pull, titlesSaved: false },
  }, "/sources");
  assert.match(visibleText(noTitles), /No job titles saved/);
  assert.match(visibleText(noTitles), /Add job titles/);
  assert.match(noTitles, /href="\/profile"/);
});

test("Sources loading, empty, and error keep the preview label", async () => {
  const loading = live.html("/sources");
  assert.match(visibleText(loading), /Preview, sample data/);
  assert.doesNotMatch(visibleText(loading), /Search coverage/);
  assert.doesNotMatch(visibleText(loading), /Sources is a preview page/);

  const empty = await live.component("/src/features/sources/SourcesView.tsx", "SourcesView", {
    pull,
    sources: [],
  }, "/sources");
  assert.match(visibleText(empty), /No preview sources/);
  const emptyPage = await live.component("/src/features/sources/SourcesPage.tsx", "SourcesStateView", {
    state: { status: "ready", value: { pull } },
    retry: () => undefined,
  }, "/sources");
  assert.match(visibleText(emptyPage), /Preview, sample data/);

  const failed = await live.component("/src/features/sources/SourcesPage.tsx", "SourcesStateView", {
    state: { status: "failed", failure: "failed" },
    retry: () => undefined,
  }, "/sources");
  assert.match(visibleText(failed), /Preview, sample data/);
  assert.match(visibleText(failed), /Couldn't load this page/);
  assert.match(failed, />Retry</);
});

test("Sources phone layout keeps the 560px table in a horizontal scroller with day cells in a row", () => {
  assert.match(css, /\.sources-cov \{[^}]*min-width:\s*560px;/);
  assert.match(css, /\.sources-cov-scroll \{[^}]*overflow-x:\s*auto;/);
  assert.match(css, /\.sources-cov-scroll \{[^}]*mask-image:|linear-gradient/);
  assert.match(css, /\.sources-cv \{[^}]*min-height:\s*44px;/);
  assert.match(css, /\.sources-cv \{[^}]*min-width:\s*44px;/);
  assert.match(css, /@media \(max-width: 430px\) \{[\s\S]*\.sources-card-h \{[^}]*flex-direction:\s*column;/);
});

test("the sample site Sources page uses sample pull and keeps invented cards", () => {
  const text = visibleText(samples.html("/sources"));
  assert.match(text, /Preview, sample data/);
  assert.match(text, /Last search finished/);
  assert.match(text, /Greenhouse company boards/);
  assert.doesNotMatch(text, /Sources is a preview page/);
});

test("a source switch, coverage select, or week change stays in page memory and says the real setting did not change", async () => {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter } = await live.load("react-router");
  const { SourcesView } = await live.load("/src/features/sources/SourcesView.tsx");
  const clock = fakeClock();
  const window = createFakeWindow(clock);
  const restore = installGlobals(window);
  const requests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (path) => {
    requests.push(path);
    return Promise.reject(new Error("Sources must not request"));
  };
  const container = window.document.createElement("div");
  window.document.body.appendChild(container);
  const root = createRoot(container);
  React.act(() => {
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ["/sources"] },
        React.createElement(SourcesView, { pull }),
      ),
    );
  });
  const text = () => window.document.body.textContent ?? "";
  assert.match(text(), /Swipe sideways to see later days/);
  assert.ok(window.document.querySelector("[data-today-col]"));

  const lever = window.document.querySelectorAll("button").find((button) =>
    (button.getAttribute("aria-label") ?? "").startsWith("Lever company boards is "));
  assert.ok(lever);
  await React.act(async () => { lever.click(); });
  assert.match(text(), /The real source did not change/);

  const earlier = window.document.querySelectorAll("button").find((button) => button.textContent === "Earlier");
  assert.ok(earlier);
  await React.act(async () => { earlier.click(); });
  assert.match(text(), /The real coverage did not change/);

  const cell = window.document.querySelectorAll("button.sources-cv")[0];
  assert.ok(cell);
  await React.act(async () => { cell.click(); });
  assert.match(text(), /The real coverage did not change/);

  assert.equal(requests.length, 0);
  React.act(() => { root.unmount(); });
  restore();
  globalThis.fetch = originalFetch;
});
