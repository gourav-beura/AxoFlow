// The shell and the job page: the prototype's sidebar, toolbar, tab bar, placeholders and job sections.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import applicationFound from "../../../packages/api/samples/application-found.json" with { type: "json" };
import { createApp, createRenderer, visibleText } from "./render.mjs";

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
