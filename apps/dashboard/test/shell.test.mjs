// The shell and the job page: the prototype's sidebar, toolbar, tab bar, placeholders and job sections.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import applicationFound from "../../../packages/api/samples/application-found.json" with { type: "json" };
import applicationSubmitted from "../../../packages/api/samples/application-submitted.json" with { type: "json" };
import { createApp, createRenderer, jobFieldList, visibleText } from "./render.mjs";

const PLACEHOLDERS = [["/home", "Home"], ["/review", "Review"], ["/today", "Today"], ["/activity", "Activity"],
  ["/outreach", "Outreach"], ["/sources", "Sources"], ["/controls", "Controls"]];
const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");

let samples;
let app;

before(async () => {
  samples = await createRenderer({ samples: true });
  app = await createApp();
});
after(async () => {
  await app.close();
  await samples.close();
});

const toolbar = (html) => /<header id="toolbar">[\s\S]*?<\/header>/.exec(html)[0];
const side = (html) => /<nav id="side"[\s\S]*?<\/nav>/.exec(html)[0];
const tabbar = (html) => /<nav id="tabbar"[\s\S]*?<\/nav>/.exec(html)[0];

test("the sidebar has the mascot, the Pipeline and Setup groups and an icon for each link", () => {
  const nav = side(samples.html("/"));
  assert.match(nav, /class="brand"><svg [^>]*class="axo [a-z]+"[^>]*width="44"/);
  const groups = [...nav.matchAll(/class="navh">([^<]*)</g)].map((match) => match[1]);
  assert.deepEqual(groups, ["Pipeline", "Setup"]);
  const links = [...nav.matchAll(/<a [^>]*>([\s\S]*?)<\/a>/g)];
  assert.equal(links.length, 9);
  for (const [, inner] of links) assert.match(inner, /^<svg data-icon="[a-z]+"/);
  assert.match(css, /#side\s*\{[^}]*216px/);
});

test("the tab bar has six links, each at least 44px, with Profile named Profile and criteria", () => {
  const bar = tabbar(samples.html("/"));
  const links = [...bar.matchAll(/<a ([^>]*)>([\s\S]*?)<\/a>/g)];
  assert.deepEqual(links.map(([, , inner]) => visibleText(inner)), ["Home", "Jobs", "Review", "Today", "Outreach", "Profile"]);
  assert.match(links.at(-1)[1], /aria-label="Profile and criteria"/);
  assert.match(css, /#tabbar a\s*\{[^}]*min-height:\s*44px/);
});

test("every page has the theme button last in the toolbar and a Sample data chip on samples; only Jobs has a search", () => {
  for (const url of ["/", "/jobs/j_002", "/profile", ...PLACEHOLDERS.map(([path]) => path)]) {
    const bar = toolbar(samples.html(url));
    assert.match(bar, /aria-label="Switch to dark theme"[\s\S]*?<\/button><\/div><\/header>$/, url);
    assert.match(bar, />Sample data</, url);
    assert.equal(bar.includes('aria-label="Search jobs"'), url === "/", url);
  }
});

test("a placeholder page is its sentence in a centred card under a 72px resting mascot", () => {
  for (const [url, name] of PLACEHOLDERS) {
    const main = /<main[\s\S]*<\/main>/.exec(samples.html(url))[0];
    assert.match(main, /class="pad placeholder">[\s\S]*class="axo idle"[^>]*width="72"/, url);
    assert.equal(visibleText(main), `${name} is a placeholder. This page is not built yet.`);
  }
});

test("the job toolbar names the job, shows its status and opens the posting in a new tab", async () => {
  const page = await app.mount(`/jobs/${applicationFound.job.id}`);
  await page.answer(`/api/jobs/${applicationFound.job.id}`, 200, applicationFound);
  const bar = page.doc.getElementById("toolbar");
  assert.equal(bar.querySelector("h1").textContent, `${applicationFound.job.company} · ${applicationFound.job.title}`);
  assert.ok(bar.querySelector("span.chip"));
  const posting = bar.querySelectorAll("a").find((a) => a.textContent === "Open posting");
  assert.equal(posting.getAttribute("target"), "_blank");
  assert.equal(posting.getAttribute("rel"), "noopener noreferrer");
  await page.unmount();
});

test("the job page shows one section at a time, keeps the choice over a refresh, and keeps the rest in the page", async () => {
  const address = `/api/jobs/${applicationFound.job.id}`;
  const page = await app.mount(`/jobs/${applicationFound.job.id}`);
  await page.answer(address, 200, applicationFound);
  const tabs = () => page.doc.querySelector('[aria-label="Job sections"]').querySelectorAll("button");
  const panels = () => page.doc.querySelectorAll("div[data-tab]");
  const shown = () => panels().filter((panel) => !panel.hasAttribute("hidden")).map((panel) => panel.getAttribute("data-tab"));
  const names = tabs().map((tab) => tab.textContent);
  assert.equal(panels().length, names.length);
  assert.ok(names.length > 1);
  assert.equal(shown().length, 1);
  await page.click(tabs().at(-1));
  const chosen = shown()[0];
  assert.equal(chosen, panels().at(-1).getAttribute("data-tab"));
  assert.equal(tabs().at(-1).getAttribute("aria-pressed"), "true");
  await page.tick(30_000);
  await page.answer(address, 200, applicationFound);
  assert.deepEqual(shown(), [chosen]);
  await page.unmount();
});

test("the Details card is 330px wide and goes below the main column under 1100px", () => {
  assert.match(css, /\.jside\s*\{[^}]*flex:\s*0 0 330px/);
  assert.match(css, /@media \(max-width: 1100px\)\s*\{\s*\.jside\s*\{\s*flex:\s*1 1 100%/);
});

test("a refresh that removes the chosen section goes back to the first one", async () => {
  const id = applicationSubmitted.job.id;
  const address = `/api/jobs/${id}`;
  const page = await app.mount(`/jobs/${id}`);
  await page.answer(address, 200, applicationSubmitted);
  const tabs = () => page.doc.querySelector('[aria-label="Job sections"]').querySelectorAll("button");
  const shown = () => page.doc.querySelectorAll("div[data-tab]").filter((panel) => !panel.hasAttribute("hidden")).map((panel) => panel.getAttribute("data-tab"));
  await page.click(tabs().find((tab) => tab.textContent === "Proof"));
  assert.deepEqual(shown(), ["proof"]);
  await page.tick(30_000);
  await page.answer(address, 200, { ...applicationSubmitted, proof: null });
  assert.deepEqual(shown(), ["brief"]);
  assert.equal(tabs()[0].getAttribute("aria-pressed"), "true");
  // The section coming back does not take the choice back.
  await page.tick(30_000);
  await page.answer(address, 200, applicationSubmitted);
  assert.deepEqual(shown(), ["brief"]);
  await page.unmount();
});

test("the mascot works on the page of a job being submitted, unless it is paused", async () => {
  const id = applicationFound.job.id;
  const address = `/api/jobs/${id}`;
  const page = await app.mount(`/jobs/${id}`);
  const answer = (change) => page.answer(address, 200, { ...applicationFound, job: { ...applicationFound.job, ...change } });
  await answer({ stage: "submitting" });
  assert.equal(page.mood(), "work");
  await page.tick(30_000);
  await answer({ stage: "submitting", paused: true });
  assert.equal(page.mood(), "idle");
  await page.tick(30_000);
  await answer({ stage: "submitting" });
  assert.equal(page.mood(), "work");
  await page.go("Home");
  assert.equal(page.mood(), "idle", "leaving the job ends it");
  await page.unmount();
});

test("a pay range with one end says which end it is", async () => {
  const pay = async (salary) => {
    const html = await samples.component("/src/features/application/ApplicationPage.tsx", "ApplicationBody", {
      application: { ...applicationFound, posting: { ...applicationFound.posting, salary } },
      sample: false,
    });
    return jobFieldList(html).find((field) => field.label === "Pay range")?.value;
  };
  const amount = (value) => value.toLocaleString();
  assert.equal(await pay({ min: 70000, max: 85000, currency: "GBP" }), `${amount(70000)}–${amount(85000)} GBP`);
  assert.equal(await pay({ min: 70000, max: null, currency: "GBP" }), `From ${amount(70000)} GBP`);
  assert.equal(await pay({ min: null, max: 85000, currency: "GBP" }), `Up to ${amount(85000)} GBP`);
  assert.equal(await pay({ min: null, max: null, currency: "GBP" }), undefined);
  assert.equal(await pay(null), undefined);
});

test("the running-text cap does not narrow a paragraph that is a card", () => {
  assert.match(css, /\.jmain p\.card,\s*\.jmain p\.note\s*\{\s*max-width: none;/);
});

test("under reduced motion a press still shows, without moving", () => {
  const still = [".nav", ".btn", ".ibtn", ".seg button", ".kc", ".sw", "#tabbar a"];
  for (const prefix of ["", '[data-reduced-motion="reduce"] ']) {
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , body]) => /transform:\s*none/.test(body) && /opacity:\s*0\.7/.test(body));
    const selectors = rules.flatMap(([, list]) => list.split(",").map((item) => item.trim()));
    for (const name of still) assert.ok(selectors.includes(`${prefix}${name}:active`), `${prefix}${name}`);
  }
});

test("a press on a card being submitted scales its light with it", () => {
  assert.match(css, /\.star-border:active[\s,][^{}]*\{\s*transform: scale\(0\.97\)/);
  assert.match(css, /\.star-border \.kc:active\s*\{\s*transform: none;/);
});

test("Jobs is the current page on the board and on a job page, in the sidebar and the tab bar", () => {
  for (const url of ["/", "/jobs/j_002"]) {
    const html = samples.html(url);
    for (const nav of [side(html), tabbar(html)]) {
      const current = [...nav.matchAll(/<a [^>]*aria-current="page"[^>]*>([\s\S]*?)<\/a>/g)];
      assert.deepEqual(current.map(([, inner]) => visibleText(inner)), ["Jobs"], url);
    }
  }
});

test("a link styled as a button keeps the button's weight", () => {
  assert.match(css, /\na\.btn \{\s*font-weight: 600;/);
});

test("the Details list has the prototype's spacing, not the browser's", () => {
  assert.match(css, /\n\.dl \{\s*margin: 4px 0 0;/);
});

test("a switched-off button does not brighten when pressed under reduced motion", () => {
  assert.match(css, /\n\.btn\[aria-disabled="true"\]:active \{[^}]*opacity: 0\.5;/);
  assert.match(css, /\[data-reduced-motion="reduce"\] \.btn\[aria-disabled="true"\]:active \{\s*opacity: 0\.5;/);
});

test("a wide window gives the History time enough room for a full date", () => {
  assert.match(css, /@media \(min-width: 900px\) \{[\s\S]*?\.hist \.at \{\s*flex-basis: 150px;/);
});

test("each section tab has a 44px place to press, and two wrapped rows do not share any of it", () => {
  assert.match(css, /\n\.seg button::after \{[^}]*inset: -10px 0;/);
  assert.match(css, /\n\.seg button \{\s*position: relative;\s*height: 24px;/);
  assert.match(css, /\n\.seg \{[^}]*row-gap: 20px;/);
});

test("in forced colours the focused search field has an outline", () => {
  assert.match(css, /@media \(forced-colors: active\) \{\s*\.search:focus-within \{\s*outline: 2px solid Highlight;/);
});

test("each tab is marked current on its own page", () => {
  for (const [url, label] of [["/home", "Home"], ["/review", "Review"], ["/today", "Today"], ["/outreach", "Outreach"], ["/profile", "Profile"]]) {
    const current = [...tabbar(samples.html(url)).matchAll(/<a [^>]*aria-current="page"[^>]*>([\s\S]*?)<\/a>/g)];
    assert.deepEqual(current.map(([, inner]) => visibleText(inner)), [label], url);
  }
});

test("on a narrow window the status wraps, the search is a 44px place to press and the tabs need no wide gap", () => {
  assert.match(css, /\.think \.status \{\s*flex: 1 1 0;\s*min-width: 0;/);
  const narrow = css.slice(css.indexOf("@media (max-width: 899px)"), css.indexOf("@media (max-width: 700px)"));
  assert.match(narrow, /\.search::after \{[^}]*inset: -8px 0;\s*z-index: -1;/);
  assert.match(narrow, /\.search \{\s*position: relative;\s*isolation: isolate;/);
  assert.match(narrow, /#toolbar \{\s*row-gap: 16px;/);
  assert.match(narrow, /\.seg \{\s*row-gap: 2px;/);
  assert.match(narrow, /\.seg button \{\s*height: 44px;/);
  assert.doesNotMatch(narrow, /\border:/);
});


// The narrow search field is positioned and comes later in the toolbar, so a panel with no level of its own is under it.
test("the open account panel lies above the search field", () => {
  const panel = /\n\.account-panel \{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(panel, /z-index: [1-9]\d*;/);
});

test("the login check's heading takes the focus without drawing a ring", () => {
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  assert.match(css, /\.account-name:focus,\n\.account-name:focus-visible \{\n {2}outline: none;/);
});
