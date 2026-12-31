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
      // stays unanswered here and is not counted among the profile's. The delegated-submit setting is the same.
      if (path === "/api/answers" || path === "/api/delegated-submit") return;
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

test("Home stays with a saved profile or a failed request, and other addresses open as asked", async () => {
  for (const [status, body] of [[200, profileSample], [500, undefined]]) {
    const page = await mount("/");
    await page.answer(1, status, body);
    await page.answer(0, 200, jobsSample);
    assert.ok(page.doc.body.querySelector("div.home"), "Home stays");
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
  assert.doesNotMatch(samples.html("/profile"), /Preview résumé|Download résumé/);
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

// The résumé buttons (AC14, AC16). PDF.js needs a canvas and a worker, which this DOM has not, so the engine that draws
// is replaced here; the real one is checked in a browser.
const PDF_BYTES = "%PDF-1.7 stored";
const stored = () => new Response(PDF_BYTES, { status: 200, headers: { "Content-Type": "application/pdf" } });

async function fakeEngine({ pages = 3, fails = false } = {}) {
  const { pdfEngine } = await renderer.load("/src/features/profile/ResumePreview.tsx");
  const real = pdfEngine.open;
  const log = { opened: [], drawn: [], ended: 0 };
  pdfEngine.open = async (bytes, signal) => {
    log.opened.push(new TextDecoder().decode(bytes));
    signal.addEventListener("abort", () => { log.ended += 1; });
    if (fails) throw new Error("password protected");
    return {
      pages,
      draw(number, holder, width) {
        log.drawn.push([number, width]);
        holder.textContent = `words of page ${number}`;
        return { done: Promise.resolve(), cancel() {} };
      },
    };
  };
  return { log, restore: () => { pdfEngine.open = real; } };
}

// The file is read and handed on over several turns.
const settle = async (page) => {
  for (let turn = 0; turn < 4; turn += 1) await page.act(() => {});
};

const dialog = (page) => page.doc.body.querySelector("dialog");

async function savedPage() {
  const page = await mount("/profile");
  await page.answer(0, 200, profileSample);
  return page;
}

// The links the page makes to save a file, and what each would save it as.
function watchLinks(page) {
  const links = [];
  const create = page.doc.createElement.bind(page.doc);
  page.doc.createElement = (tag) => {
    const element = create(tag);
    if (tag === "a") links.push(element);
    return element;
  };
  return links;
}

const respond = async (page, response) => {
  await page.act(() => { page.requests.at(-1).resolve(response); });
  await settle(page);
};

test("Download résumé asks once and saves the bytes under the uploaded name", async () => {
  const page = await savedPage();
  const links = watchLinks(page);
  await page.click("Download résumé");
  await page.click("Download résumé");
  assert.deepEqual(page.requests.map((r) => r.url), ["/api/profile", "/api/profile/resume"], "one request for two presses");
  assert.equal(page.requests[1].init.method, "GET");
  assert.equal(page.button("Download résumé").getAttribute("aria-disabled"), "true");
  await respond(page, stored());
  assert.equal(links.length, 1);
  assert.equal(links[0].download, profileSample.profile.resume.fileName);
  assert.match(links[0].href, /^blob:/);
  assert.equal(page.button("Download résumé").getAttribute("aria-disabled"), null);
  page.unmount();
});

test("a download that fails says so as an alert, saves nothing and can be tried again", async () => {
  const page = await savedPage();
  const links = watchLinks(page);
  await page.click("Download résumé");
  await respond(page, new Response("{}", { status: 503, headers: { "Content-Type": "application/json" } }));
  assert.equal(links.length, 0);
  const alert = page.doc.body.querySelector('[role="alert"]');
  assert.equal(alert.textContent, "Couldn't download your résumé. Try again.");
  await page.click("Download résumé");
  assert.equal(page.doc.body.querySelector('[role="alert"]'), null);
  await respond(page, stored());
  assert.equal(links.length, 1);
  page.unmount();
});

test("with no résumé there is no preview or download, and nothing is asked for", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, { ...profileSample, profile: { ...profileSample.profile, resume: null } });
  assert.equal(page.button("Preview résumé"), undefined);
  assert.equal(page.button("Download résumé"), undefined);
  assert.equal(page.requests.length, 1);
  page.unmount();
});

test("Preview résumé draws every page in a dialog, and Close returns the focus and ends the document", async () => {
  const engine = await fakeEngine();
  const page = await savedPage();
  assert.equal(engine.log.opened.length, 0, "nothing of PDF.js before the first press");
  await page.click("Preview résumé");
  assert.ok(dialog(page).open);
  assert.match(dialog(page).textContent, /Loading your résumé…/);
  assert.equal(page.button("Preview résumé").getAttribute("aria-disabled"), "true");
  await respond(page, stored());
  assert.deepEqual(engine.log.opened, [PDF_BYTES]);
  assert.match(dialog(page).textContent, /3 pages/);
  assert.match(dialog(page).textContent, /words of page 1words of page 2words of page 3/);
  assert.deepEqual(engine.log.drawn, [[1, 600], [2, 600], [3, 600]]);

  // A narrower window draws the pages again at the new width.
  dialog(page).querySelector(".preview-pages").layoutWidth = 300;
  await page.act(() => { for (const run of page.window.listeners.get("resize")) run(); });
  assert.deepEqual(engine.log.drawn.slice(3), [[1, 300], [2, 300], [3, 300]]);

  await page.click("Close");
  assert.equal(dialog(page), null);
  assert.equal(engine.log.ended, 1);
  assert.equal(page.doc.activeElement, page.button("Preview résumé"));
  assert.equal(page.window.listeners.get("resize").size, 0);
  engine.restore();
  page.unmount();
});

test("Escape, which closes the dialog, returns the focus, and a request still running is ended", async () => {
  const engine = await fakeEngine();
  const page = await savedPage();
  await page.click("Preview résumé");
  await page.act(() => { dialog(page).close(); });
  assert.equal(dialog(page), null);
  assert.equal(page.requests[1].init.signal.aborted, true);
  assert.equal(page.doc.activeElement, page.button("Preview résumé"));
  engine.restore();
  page.unmount();
});

test("leaving the page with the preview open ends the document", async () => {
  const engine = await fakeEngine({ pages: 1 });
  const page = await savedPage();
  await page.click("Preview résumé");
  await respond(page, stored());
  assert.match(dialog(page).textContent, /1 page/);
  await page.go("Jobs");
  assert.equal(dialog(page), null);
  assert.equal(engine.log.ended, 1);
  engine.restore();
  page.unmount();
});

test("a PDF that cannot be shown, or a failed load, says so, and Download still works", async () => {
  for (const [engineOptions, answer] of [
    [{ fails: true }, stored],
    [{}, () => new Response("{}", { status: 500 })],
  ]) {
    const engine = await fakeEngine(engineOptions);
    const page = await savedPage();
    const links = watchLinks(page);
    await page.click("Preview résumé");
    await respond(page, answer());
    assert.match(dialog(page).textContent, /Couldn't show your résumé\./);
    assert.doesNotMatch(dialog(page).textContent, /Loading/);
    await page.act(() => { dialog(page).querySelector('[aria-label="Download résumé"]').click(); });
    await respond(page, stored());
    assert.equal(links.length, 1);
    engine.restore();
    page.unmount();
  }
});

test("the check step previews the chosen file with no request, and typed values stay", async () => {
  const engine = await fakeEngine({ pages: 2 });
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  await page.choose(PDF);
  await page.answer(1, 200, readingSample);
  await page.type("pf-name", "Priya R.");
  await page.click("Preview résumé");
  await settle(page);
  assert.deepEqual(engine.log.opened, ["%PDF-1.7 invented"]);
  assert.equal(page.requests.length, 2);
  assert.match(dialog(page).textContent, /2 pages/);
  await page.click("Close");
  assert.equal(page.byId("pf-name").value, "Priya R.");

  // Still there after a visit to Jobs, since the form is.
  await page.go("Jobs");
  await page.go("Profile and criteria");
  assert.ok(page.button("Preview résumé"));
  engine.restore();
  page.unmount();
});

test("a form filled by hand has no preview, and one from a reading that found nothing has", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, NO_PROFILE);
  await page.click("Fill in by hand");
  assert.equal(page.button("Preview résumé"), undefined);
  await page.click("Cancel");
  await page.choose(PDF);
  const empty = { ...readingSample, notices: [], details: emptyDetails(readingSample.details) };
  await page.answer(1, 200, empty);
  await page.click("Fill in by hand");
  assert.ok(page.button("Preview résumé"));
  page.unmount();
});

test("the pages can be reached by keyboard, so that they can be scrolled", async () => {
  const engine = await fakeEngine();
  const page = await savedPage();
  await page.click("Preview résumé");
  const area = dialog(page).querySelector(".preview-body");
  assert.equal(area.getAttribute("tabindex"), "0");
  assert.equal(area.getAttribute("role"), "region");
  assert.equal(area.getAttribute("aria-label"), "Résumé pages");
  engine.restore();
  page.unmount();
});

test("a change of width keeps the pages, their room and the reader's place while they are drawn again", async () => {
  const { pdfEngine } = await renderer.load("/src/features/profile/ResumePreview.tsx");
  const real = pdfEngine.open;
  let cancelled = 0;
  pdfEngine.open = async () => ({
    pages: 2,
    draw(number, holder, width) {
      // The first drawing fills the page. A later one is still under way.
      if (width === 600) {
        holder.textContent = `words of page ${number}`;
        holder.style.height = "800px";
      }
      return { done: new Promise(() => {}), cancel() { cancelled += 1; } };
    },
  });
  const page = await savedPage();
  await page.click("Preview résumé");
  await respond(page, stored());
  const holders = dialog(page).querySelectorAll(".preview-page");
  const area = dialog(page).querySelector(".preview-body");
  // The pages one under the other, 12px apart, in an area that shows them from scrollTop on.
  area.getBoundingClientRect = () => ({ top: 0 });
  holders.forEach((holder, index) => {
    holder.getBoundingClientRect = () => {
      const top = holders.slice(0, index).reduce((sum, h) => sum + parseFloat(h.style.height) + 12, 0) - area.scrollTop;
      const height = parseFloat(holder.style.height);
      return { top, height, bottom: top + height };
    };
  });
  // Half way down the second page.
  area.scrollTop = 812 + 400;
  await page.act(() => { area.dispatchEvent({ type: "scroll", target: area, bubbles: false }); });
  // A window that grows taller too can pull the area back before the app hears of the resize.
  area.scrollTop = 900;
  dialog(page).querySelector(".preview-pages").layoutWidth = 300;
  await page.act(() => { for (const run of page.window.listeners.get("resize")) run(); });
  const after = dialog(page).querySelectorAll(".preview-page");
  assert.ok(after.length === 2 && after.every((holder, index) => holder === holders[index]), "the same pages");
  assert.equal(cancelled, 2, "the old drawings are ended");
  assert.equal(dialog(page).textContent.includes("words of page 1words of page 2"), true, "not blank");
  assert.deepEqual(after.map((holder) => holder.style.height), ["400px", "400px"]);
  assert.equal(area.scrollTop, 412 + 200, "half way down the second page, as before");
  pdfEngine.open = real;
  page.unmount();
});

// PDF.js itself needs a worker and a canvas, so a stand-in takes its place and the app's own engine drives it.
test("the engine draws at the screen's density with a text layer, keeps the old picture until the new one is ready, and ends the document", async () => {
  const { pdfEngine, pdfLibrary } = await renderer.load("/src/features/profile/ResumePreview.tsx");
  const realLoad = pdfLibrary.load;
  const page = await savedPage();
  page.window.devicePixelRatio = 2;
  const asked = [];
  const renders = [];
  let destroyed = 0;
  let finish;
  pdfLibrary.load = async () => ({
    GlobalWorkerOptions: {},
    getDocument(options) {
      asked.push(options);
      return {
        destroy: async () => { destroyed += 1; },
        promise: Promise.resolve({
          numPages: 1,
          getPage: async () => ({
            userUnit: 1,
            getViewport: ({ scale }) => ({ width: 100 * scale, height: 200 * scale }),
            streamTextContent: () => "words",
            render(options) {
              renders.push(options);
              return { promise: new Promise((resolve) => { finish = resolve; }), cancel() {} };
            },
          }),
        }),
      };
    },
    TextLayer: class {
      constructor({ container }) { this.container = container; }
      async render() { this.container.textContent = "Ada Byron"; }
      cancel() {}
    },
  });
  const controller = new AbortController();
  const pdf = await pdfEngine.open(new Uint8Array([1]), controller.signal);
  assert.equal(asked[0].enableXfa, false);
  assert.match(asked[0].wasmUrl, /assets\/pdfjs\/wasm\/$/);

  const holder = page.doc.createElement("div");
  const first = pdf.draw(1, holder, 300);
  await flush();
  finish();
  await first.done;
  const [canvas, layer] = holder.childNodes;
  assert.deepEqual([canvas.width, canvas.height], [600, 1200]);
  assert.deepEqual(renders[0].transform, [2, 0, 0, 2, 0, 0]);
  assert.equal(canvas.getAttribute("aria-hidden"), "true");
  assert.equal(layer.getAttribute("class"), "textLayer");
  assert.equal(layer.textContent, "Ada Byron");
  assert.equal(holder.childNodes.length, 2, "no layer for links");

  const second = pdf.draw(1, holder, 150);
  await flush();
  assert.equal(holder.childNodes[0], canvas, "the old picture stays");
  assert.equal(holder.style.height, "300px");
  finish();
  await second.done;
  assert.notEqual(holder.childNodes[0], canvas);
  assert.equal(holder.childNodes[0].width, 300);

  assert.equal(destroyed, 0);
  controller.abort();
  assert.equal(destroyed, 1);
  pdfLibrary.load = realLoad;
  page.unmount();
});

// A static import would put PDF.js in the code that every visit loads.
test("PDF.js is imported only when it is first asked for", () => {
  const source = readFileSync(new URL("../src/features/profile/ResumePreview.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /^(?:import|export)\s+(?!type\s)(?:[^;()=]*?\sfrom\s+)?["']pdfjs-dist\/[^"'?]*pdf(?:\.min)?\.mjs["']/m);
  assert.match(source, /import\("pdfjs-dist\/legacy\/build\/pdf\.mjs"\)/);
});

// The sample reading with every value taken out, in the same shape.
function emptyDetails(details) {
  return Object.fromEntries(Object.entries(details).map(([key, value]) => {
    if (Array.isArray(value)) return [key, []];
    if (value !== null && typeof value === "object") return [key, emptyDetails(value)];
    return [key, typeof value === "string" ? "" : null];
  }));
}

test("Edit links opens the form on the saved links, ready to type", async () => {
  const page = await mount("/profile");
  await page.answer(0, 200, profileSample);
  await page.click("Edit links");
  assert.equal(page.doc.activeElement, page.byId("pf-linkedin"), "the focus is on the LinkedIn field");
  await page.type("pf-linkedin", "linkedin.com/in/changed");
  await page.submit();
  const sent = JSON.parse(page.requests.at(-1).init.body);
  assert.equal(sent.details.linkedin, "linkedin.com/in/changed");
  page.unmount();
});
