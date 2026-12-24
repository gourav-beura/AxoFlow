// The Profile page on the real app routes: React's client renders into the fake DOM, and the test answers each request.
// An input is changed by calling the handler React was given, because the fake DOM has no typing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import profileSample from "../../../packages/api/samples/profile.json" with { type: "json" };
import readingSample from "../../../packages/api/samples/resume-reading.json" with { type: "json" };
import jobsSample from "../../../packages/api/samples/jobs.json" with { type: "json" };
import { createRenderer, hasInput, visibleText } from "./render.mjs";
import { createFakeWindow, installGlobals } from "./fakeDom.mjs";
import { fakeClock, flush } from "./fakes.mjs";

const NO_PROFILE = { profile: null, resumeReading: "ready" };
const PDF = new File(["%PDF-1.7 invented"], "cv.pdf", { type: "application/pdf" });

let renderer;
let samples;
let React;
let createRoot;
let app;
let router;
let draft;
let answersDraft;
let live;
let originalFetch;
let restoreGlobals;

before(async () => {
  originalFetch = globalThis.fetch;
  samples = await createRenderer({ samples: true });
  renderer = await createRenderer({ samples: false });
  app = await renderer.load("/src/app/App.tsx");
  router = await renderer.load("react-router");
  ({ draft } = await renderer.load("/src/features/profile/draft.ts"));
  live = await renderer.load("/src/components/liveResource.ts");
  ({ answersDraft } = await renderer.load("/src/features/profile/answersDraft.ts"));
  React = await import("react");
  restoreGlobals = installGlobals(createFakeWindow(fakeClock()));
  ({ createRoot } = await import("react-dom/client"));
});

after(async () => {
  restoreGlobals();
  globalThis.fetch = originalFetch;
  await renderer.close();
  await samples.close();
});

async function mount(url) {
  live.forgetCachedPages();
  const window = createFakeWindow(fakeClock());
  installGlobals(window);
  draft.reset();
  answersDraft.reset();
  const requests = [];
  globalThis.fetch = (path, init) =>
    new Promise((resolve, reject) => {
      // The answers section below a saved profile loads on its own, and answersPage.test.mjs tests it. Its request
      // stays unanswered here and is not counted among the profile's.
      if (path === "/api/answers") return;
      requests.push({ url: path, init, resolve, reject });
      init.signal.addEventListener("abort", () => { reject(new Error("aborted")); });
    });
  const doc = window.document;
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container);
  const tree = React.createElement(router.MemoryRouter, { initialEntries: [url] }, React.createElement(app.AppRoutes));
  React.act(() => { root.render(tree); });
  const act = (run) => React.act(async () => { run(); await flush(); await flush(); });
  const props = (element) => element[Object.keys(element).find((key) => key.startsWith("__reactProps$"))];
  const page = {
    window,
    doc,
    requests,
    act,
    text: () => doc.body.textContent,
    byId: (id) => doc.getElementById(id),
    button: (name) =>
      doc.body.querySelectorAll("button").find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name),
    link: (name) => doc.getElementById("side").querySelectorAll("a").find((a) => a.textContent === name),
    click: (name) => act(() => { page.button(name).click(); }),
    go: (name) => act(() => { page.link(name).click(); }),
    type: (id, value) => act(() => { props(page.byId(id)).onChange({ target: { value } }); }),
    choose: async (file) => {
      await act(() => { props(page.byId("resume-file")).onChange({ target: { files: [file], value: "" } }); });
      await act(() => {});
    },
    submit: () => act(() => { props(doc.body.querySelector("form")).onSubmit({ preventDefault() {} }); }),
    answer: (index, status, body) =>
      act(() => { requests[index].resolve(new Response(body === undefined ? "" : JSON.stringify(body), { status })); }),
    unmount: () => { React.act(() => { root.unmount(); }); },
  };
  return page;
}

test("with no profile the portal opens on the upload step, once", async () => {
  const page = await mount("/");
  assert.deepEqual(page.requests.map((r) => r.url), ["/api/jobs", "/api/profile"]);
  await page.answer(1, 200, NO_PROFILE);
  await page.answer(2, 200, NO_PROFILE);
  assert.match(page.text(), /Start with your résumé/);
  assert.match(page.text(), /PDF, up to 5 MB/);
  assert.match(page.text(), /sent to Anthropic's Claude API to be read, and stored on your server/);
  await page.go("Jobs");
  await page.answer(page.requests.length - 1, 200, jobsSample);
  assert.equal(page.requests.filter((r) => r.url === "/api/profile").length, 2, "Jobs asks for no profile");
  assert.doesNotMatch(page.text(), /Start with your résumé/);
  page.unmount();
});

test("the board stays with a saved profile or a failed request, and other addresses open as asked", async () => {
  for (const [status, body] of [[200, profileSample], [500, undefined]]) {
    const page = await mount("/");
    await page.answer(1, status, body);
    await page.answer(0, 200, jobsSample);
    assert.ok(page.doc.body.querySelector('[data-column="Found"]'));
    page.unmount();
  }
  const job = await mount("/jobs/12");
  assert.deepEqual(job.requests.map((r) => r.url), ["/api/jobs/12"]);
  job.unmount();
});

test("a reading fills the form, and Save sends the edited values once", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  await page.choose(PDF);
  assert.equal(page.requests[1].url, "/api/profile/resume");
  assert.match(page.text(), /Reading your résumé\. This can take a minute or two\./);
  assert.ok(page.button("Cancel"));
  await page.answer(1, 200, readingSample);
  assert.match(page.text(), /Nothing is saved until you press Save profile/);
  assert.match(page.text(), /An ID or passport number was left out/);
  assert.match(page.text(), /Compare these details with your résumé/);
  assert.equal(page.byId("pf-name").value, "Priya Raman");
  assert.equal(page.byId("pf-website").value, "");
  assert.equal(page.window.listeners.get("beforeunload").size, 1, "leaving the tab asks first");

  await page.type("pf-name", "Priya R.");
  await page.click("Remove project 1");
  await page.submit();
  await page.submit();
  assert.equal(page.requests.length, 3, "one request for two presses");
  const sent = JSON.parse(page.requests[2].init.body);
  assert.equal(sent.version, null);
  assert.equal(sent.resumeId, "7");
  assert.equal(sent.details.name, "Priya R.");
  assert.deepEqual(sent.details.projects, []);
  await page.answer(2, 200, profileSample.profile);
  assert.ok(page.button("Edit"));
  assert.ok(page.button("Upload a new résumé"));
  assert.match(page.text(), /priya-raman\.pdf/);
  assert.match(page.text(), /Not given/);
  assert.equal(page.window.listeners.get("beforeunload").size, 0);
  page.unmount();
});

test("unsaved values survive a visit to Jobs", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  await page.click("Fill in by hand");
  await page.type("pf-name", "Ada");
  await page.go("Jobs");
  await page.go("Profile and criteria");
  assert.equal(page.byId("pf-name").value, "Ada");
  page.unmount();
});

test("a failed reading offers the same file again, or the form", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  await page.choose(PDF);
  await page.answer(1, 503, { code: "parser_unavailable", message: "x" });
  assert.match(page.text(), /not available right now/);
  await page.click("Try again");
  await page.act(() => {});
  assert.equal(page.requests[2].init.body, page.requests[1].init.body);
  await page.answer(2, 422, { code: "resume_unreadable", message: "x" });
  assert.match(page.text(), /could not be read/);
  await page.click("Fill in by hand");
  assert.equal(page.byId("pf-name").value, "");
  page.unmount();
});

test("leaving the page or pressing Cancel ends the reading", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  await page.choose(PDF);
  await page.click("Cancel");
  assert.equal(page.requests[1].init.signal.aborted, true);
  await page.choose(PDF);
  await page.go("Jobs");
  assert.equal(page.requests[2].init.signal.aborted, true);
  page.unmount();
});

test("a wrong file sends nothing, and a server with no key offers the form", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  await page.choose(new File(["x"], "cv.docx", { type: "application/msword" }));
  assert.match(page.text(), /Choose a PDF file\./);
  assert.equal(page.requests.length, 1);
  page.unmount();

  const off = await mount("/profile");
  await off.answer(0, 200, { profile: null, resumeReading: "not_set_up" });
  assert.match(off.text(), /not set up on the server/);
  assert.equal(off.byId("resume-file"), null);
  await off.click("Fill in by hand");
  assert.ok(off.byId("pf-name"));
  off.unmount();
});

test("a refused save moves to the field, and a stale one keeps what was typed", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, profileSample);
  await page.click("Edit");
  await page.type("pf-name", "Someone Else");
  await page.submit();
  assert.equal(JSON.parse(page.requests[1].init.body).version, 1);
  await page.answer(1, 400, { code: "invalid_request", message: "email: Enter an email address such as name@example.com." });
  assert.equal(page.doc.activeElement, page.byId("pf-email"));
  assert.equal(page.byId("pf-email").getAttribute("aria-describedby"), "pf-email-error");
  await page.submit();
  await page.answer(2, 409, { code: "profile_changed", message: "x" });
  assert.equal(page.byId("pf-name").value, "Someone Else");
  await page.click("Load the saved profile");
  await page.answer(3, 200, profileSample);
  assert.ok(page.button("Edit"));
  page.unmount();
});

test("adding an entry focuses its first field, and removing one focuses the next or the Add button", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  await page.click("Fill in by hand");
  await page.click("Add experience");
  assert.equal(page.doc.activeElement, page.byId("pf-experience-0-company"));
  await page.click("Add experience");
  await page.click("Remove experience 1");
  assert.equal(page.doc.activeElement, page.byId("pf-experience-0-company"));
  await page.click("Remove experience 1");
  assert.equal(page.doc.activeElement, page.byId("pf-experience-add"));
  page.unmount();
});

test("a profile that cannot be loaded shows a failure with Retry, not the upload step", async () => {
  const page = await mount("/profile");
  await page.answer(0, 500);
  assert.match(page.text(), /Couldn't load your profile\./);
  assert.ok(page.button("Retry"));
  assert.doesNotMatch(page.text(), /Start with your résumé/);
  page.unmount();
});

test("the sample build shows one invented profile and no control to change it", () => {
  const html = samples.html("/profile");
  const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
  assert.match(visibleText(main), /Priya Raman/);
  assert.match(visibleText(main), /Uploading and editing work only on the live dashboard/);
  assert.match(visibleText(html), /Sample data/);
  assert.doesNotMatch(main, /<button/);
  assert.equal(hasInput(main), false);
});

const locked = (element) => element.getAttribute("readOnly") !== null;

test("a new résumé over a saved profile says it replaces it, Cancel returns, and Save sends the version", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, profileSample);
  await page.click("Upload a new résumé");
  await page.choose(PDF);
  await page.answer(1, 200, readingSample);
  assert.match(page.text(), /Saving replaces your saved profile\./);
  await page.click("Cancel");
  await page.click("Discard changes");
  assert.ok(page.button("Edit"), "Cancel returns to the saved profile");
  assert.match(page.text(), /priya-raman\.pdf/);
  await page.click("Upload a new résumé");
  await page.choose(PDF);
  await page.answer(2, 200, { ...readingSample, resumeId: "9" });
  await page.submit();
  const sent = JSON.parse(page.requests[3].init.body);
  assert.equal(sent.version, profileSample.profile.version);
  assert.equal(sent.resumeId, "9");
  page.unmount();
});

test("nothing can be changed while a save runs", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  await page.click("Fill in by hand");
  await page.click("Add experience");
  await page.type("pf-name", "Ada");
  await page.submit();
  assert.ok(locked(page.byId("pf-name")));
  assert.ok(locked(page.byId("pf-experience-0-company")));
  assert.notEqual(page.button("Add experience").getAttribute("disabled"), null);
  assert.notEqual(page.button("Remove experience 1").getAttribute("disabled"), null);
  await page.type("pf-name", "typed too late");
  assert.equal(page.byId("pf-name").value, "Ada");
  await page.answer(1, 500);
  assert.ok(!locked(page.byId("pf-name")));
  page.unmount();
});

test("a refused entry's message stays with that entry, and goes when it is removed", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  await page.click("Fill in by hand");
  await page.click("Add experience");
  await page.click("Add experience");
  await page.type("pf-experience-1-location", "Pune");
  await page.submit();
  await page.answer(1, 400, { code: "invalid_request", message: "experience[1].company: Enter a company or a job title." });
  await page.click("Remove experience 1");
  assert.equal(page.byId("pf-experience-0-company").getAttribute("aria-invalid"), "true");
  assert.match(page.text(), /Not saved\./);
  await page.click("Remove experience 1");
  await page.click("Add experience");
  assert.equal(page.byId("pf-experience-0-company").getAttribute("aria-invalid"), null);
  assert.doesNotMatch(page.text(), /Not saved/);
  page.unmount();
});

test("a file the server or the page rejects does not offer to try again", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  await page.choose(new File(["not one"], "cv.pdf", { type: "application/pdf" }));
  assert.match(page.text(), /This file is not a PDF\./);
  await page.choose(new File(["%PDF-"], `${"a".repeat(197)}.pdf`, { type: "application/pdf" }));
  assert.match(page.text(), /name is longer than 200 characters/);
  assert.equal(page.requests.length, 1);
  await page.choose(PDF);
  await page.answer(1, 400, { code: "invalid_request", message: "x" });
  assert.match(page.text(), /was not accepted/);
  assert.equal(page.button("Try again"), undefined);
  assert.ok(page.button("Choose another file"));
  page.unmount();
});

test("the same problem twice is announced again", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  const big = (name) => new File([new Uint8Array(5 * 1024 * 1024 + 1)], name, { type: "application/pdf" });
  const alert = () => page.doc.body.querySelector('[role="alert"]');
  await page.choose(big("one.pdf"));
  const first = alert();
  assert.match(first.textContent, /one\.pdf: This file is larger than 5 MB\./);
  await page.choose(big("one.pdf"));
  assert.notEqual(alert(), first, "a new alert is put in the page");
  page.unmount();
});

test("after a stale save, Cancel shows the profile as it is now", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, profileSample);
  await page.click("Edit");
  await page.submit();
  await page.answer(1, 409, { code: "profile_changed", message: "x" });
  await page.click("Cancel");
  assert.equal(page.requests[2].init.method, "GET");
  const details = { ...profileSample.profile.details, name: "Saved Elsewhere" };
  await page.answer(2, 200, { ...profileSample, profile: { ...profileSample.profile, version: 2, details } });
  assert.match(page.text(), /Saved Elsewhere/);
  await page.click("Edit");
  await page.submit();
  assert.equal(JSON.parse(page.requests[3].init.body).version, 2);
  page.unmount();
});

test("a save whose file a later upload removed keeps what was typed and can be saved", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  await page.choose(PDF);
  await page.answer(1, 200, readingSample);
  assert.match(page.text(), /Your résumé was read\./);
  assert.doesNotMatch(page.text(), /Check the details/);
  await page.submit();
  await page.answer(2, 409, { code: "profile_changed", message: "x" });
  await page.answer(3, 200, NO_PROFILE);
  assert.match(page.text(), /Upload the file again/);
  assert.equal(page.byId("pf-name").value, "Priya Raman");
  assert.equal(page.window.listeners.get("beforeunload").size, 1);
  await page.submit();
  assert.equal(JSON.parse(page.requests[4].init.body).resumeId, null);
  page.unmount();
});

const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");

test("on the read-only profile a value of several lines takes the full width of its card", () => {
  const html = samples.html("/profile");
  for (const label of ["Summary", "Highlights", "Skills"]) {
    assert.match(html, new RegExp(`<div class="wide"><dt>${label}</dt>`), label);
  }
  assert.doesNotMatch(html, /<div class="wide"><dt>Name</);
  assert.match(css, /\.values > \.wide \{\s*display: block;/);
});

test("the saved profile is two columns, with its sections in the prototype's places", () => {
  const html = samples.html("/profile");
  // The profile's columns end where the application answers begin.
  const profile = html.slice(html.indexOf('<div class="two">'), html.indexOf('id="answers-title"'));
  const columns = profile.split('<div class="stack">').slice(1);
  const names = columns.map((column) => [...column.matchAll(/<section class="stack" aria-label="([^"]*)"/g)].map((match) => match[1]));
  assert.deepEqual(names, [["Contact", "Links", "Summary", "Skills"], ["Experience", "Education", "Projects", "Certifications"]]);
  assert.match(css, /\.two \{\s*display: flex;/);
  assert.match(css, /\.two > div \{\s*flex: 1 1 440px;/);
});

test("a 409 on a form with a résumé, when the stored profile did change, offers to load it", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  await page.choose(PDF);
  await page.answer(1, 200, readingSample);
  await page.submit();
  await page.answer(2, 409, { code: "profile_changed", message: "x" });
  await page.answer(3, 200, profileSample);
  assert.match(page.text(), /The profile changed since you loaded it/);
  assert.doesNotMatch(page.text(), /Upload the file again/);
  assert.equal(page.byId("pf-name").value, "Priya Raman");
  assert.ok(page.button("Load the saved profile"));
  page.unmount();
});

test("a long file name wraps wherever it is shown", async () => {
  const html = samples.html("/profile");
  assert.match(html, /<p class="small plain">Résumé: /);
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  await page.choose(new File(["x"], `${"a".repeat(190)}.doc`, { type: "application/msword" }));
  assert.ok(page.doc.body.querySelector('[role="alert"]').getAttribute("class").split(" ").includes("plain"));
  page.unmount();
});

test("the drop highlight stays while the file moves inside the card", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  const card = () => page.doc.body.querySelector("section");
  const drag = (name, relatedTarget) =>
    page.act(() => {
      const element = card();
      const key = Object.keys(element).find((k) => k.startsWith("__reactProps$"));
      element[key][name]({ preventDefault() {}, currentTarget: element, relatedTarget, dataTransfer: { types: ["Files"] } });
    });
  await drag("onDragOver");
  await drag("onDragLeave", page.byId("resume-file"));
  assert.match(card().getAttribute("class"), /\bover\b/);
  await drag("onDragLeave", page.doc.body);
  assert.doesNotMatch(card().getAttribute("class"), /\bover\b/);
  page.unmount();
});

test("dragging text or a link over the upload card, not a file, changes nothing", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  const card = () => page.doc.body.querySelector("section");
  const dataTransfer = { types: ["text/plain", "text/uri-list"], dropEffect: "copy" };
  let prevented = false;
  await page.act(() => {
    const element = card();
    const key = Object.keys(element).find((k) => k.startsWith("__reactProps$"));
    element[key].onDragOver({ preventDefault() { prevented = true; }, currentTarget: element, dataTransfer });
  });
  assert.doesNotMatch(card().getAttribute("class"), /\bover\b/);
  assert.doesNotMatch(page.text(), /Drop your résumé here/);
  // The drop is refused, so the browser does not open a dragged link in place of the page.
  assert.ok(prevented);
  assert.equal(dataTransfer.dropEffect, "none");
  page.unmount();
});

test("Cancel asks before it throws away a reading or typed values, and a change takes the question back", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  await page.click("Fill in by hand");
  await page.click("Cancel");
  assert.ok(page.button("Fill in by hand"), "an untouched form closes at once");
  await page.click("Fill in by hand");
  await page.type("pf-name", "Asha Rao");
  await page.click("Cancel");
  assert.match(page.text(), /Discarding throws away what you have not saved\./);
  assert.equal(page.byId("pf-name").value, "Asha Rao");
  await page.click("Keep editing");
  assert.equal(page.doc.activeElement, page.button("Cancel"));
  assert.doesNotMatch(page.text(), /Discarding/);
  await page.click("Cancel");
  await page.type("pf-name", "Asha R");
  assert.ok(page.button("Cancel"), "typing takes the question back");
  await page.click("Cancel");
  await page.click("Discard changes");
  assert.ok(page.button("Fill in by hand"));
  page.unmount();
});

test("Save takes the discard question back, and a failed save does not bring it back", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  await page.click("Fill in by hand");
  await page.type("pf-name", "Asha Rao");
  await page.click("Cancel");
  await page.submit();
  await page.answer(1, 500);
  assert.doesNotMatch(page.text(), /Discarding/);
  assert.ok(page.button("Cancel"));
  page.unmount();
});

test("a reading that found nothing is announced by a new element", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  await page.choose(PDF);
  const before = page.doc.body.querySelector("p.plain");
  const blank = (value) => {
    if (Array.isArray(value)) return [];
    if (value === null || typeof value !== "object") return null;
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, blank(inner)]));
  };
  const empty = blank(readingSample.details);
  await page.answer(1, 200, { ...readingSample, details: empty, notices: [] });
  const alert = page.doc.body.querySelectorAll("p").find((p) => p.getAttribute("role") === "alert");
  assert.match(alert.textContent, /Nothing was found/);
  assert.ok(alert !== before);
  page.unmount();
});

test("a check after a 409 that gets no answer ends, and the form can be used again", async (t) => {
  const limits = [];
  t.mock.method(AbortSignal, "timeout", () => {
    const controller = new AbortController();
    limits.push(controller);
    return controller.signal;
  });
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  await page.choose(PDF);
  await page.answer(1, 200, readingSample);
  await page.submit();
  const before = limits.length;
  await page.answer(2, 409, { code: "profile_changed", message: "x" });
  assert.equal(limits.length, before + 1, "the check has a time limit of its own");
  await page.act(() => { limits.at(-1).abort(); });
  assert.match(page.text(), /The profile changed since you loaded it/);
  assert.equal(page.button("Save profile").getAttribute("aria-disabled"), null);
  page.unmount();
});

test("with more contrast the inputs and the Save bar take the ink border", () => {
  const block = css.slice(css.indexOf("@media (prefers-contrast: more)"));
  assert.match(block, /\.inp[^{}]*\{\s*border-color: var\(--ink\);/);
  assert.match(block, /\.pbar \{\s*border-color: var\(--ink\);/);
});

test("Save keeps the focus while it runs, and a second press sends nothing", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  await page.click("Fill in by hand");
  page.button("Save profile").focus();
  await page.submit();
  for (const name of ["Save profile", "Cancel"]) {
    assert.equal(page.button(name).getAttribute("disabled"), null, name);
    assert.equal(page.button(name).getAttribute("aria-disabled"), "true", name);
  }
  await page.submit();
  await page.click("Cancel");
  assert.equal(page.requests.length, 2);
  await page.answer(1, 500);
  assert.equal(page.doc.activeElement, page.button("Save profile"));
  assert.equal(page.button("Save profile").getAttribute("aria-disabled"), null);
  page.unmount();
});

test("on the profile page the upload card is lit by a spotlight and the reading line shines, and nothing else there does", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  const card = page.doc.body.querySelector("section");
  assert.match(card.getAttribute("class"), /\bspotlight-card\b/);
  await page.choose(PDF);
  const shiny = page.doc.body.querySelectorAll(".shiny-text");
  assert.deepEqual(shiny.map((e) => e.textContent), ["Reading your résumé. This can take a minute or two."]);
  await page.answer(1, 200, readingSample);
  assert.equal(page.doc.body.querySelectorAll(".shiny-text").length, 0);
  assert.equal(page.doc.body.querySelectorAll(".spotlight-card").length, 0);
  page.unmount();
});

test("the two effects use the app's colours and hold still under reduced motion and more contrast", () => {
  const read = (name) => readFileSync(new URL(`../src/components/react-bits/${name}.css`, import.meta.url), "utf8");
  for (const name of ["SpotlightCard", "ShinyText"]) {
    const effect = read(name);
    assert.doesNotMatch(effect, /#[0-9a-f]{3,8}\b|rgba?\(/i, `${name} uses tokens only`);
    assert.match(effect, /prefers-contrast: more/, name);
  }
});

test("under reduced motion the light stays at the top of the card and the sheen is off", () => {
  const read = (name) => readFileSync(new URL(`../src/components/react-bits/${name}.css`, import.meta.url), "utf8");
  const still = String.raw`\.spotlight-card__light \{\s*background-image: radial-gradient\(\s*circle 240px at 50% 0%`;
  const light = read("SpotlightCard");
  assert.match(light, new RegExp(String.raw`@media \(prefers-reduced-motion: reduce\) \{\s*` + still));
  assert.match(light, new RegExp(String.raw`\[data-reduced-motion="reduce"\] ` + still));
  const sheen = read("ShinyText");
  assert.match(sheen, /\[data-reduced-motion="reduce"\] \.shiny-text \{\s*background: none;\s*-webkit-text-fill-color: currentColor;/);
  const outside = sheen.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/, "");
  assert.notEqual(outside, sheen);
  assert.doesNotMatch(outside, /animation: shiny-text/);
});
