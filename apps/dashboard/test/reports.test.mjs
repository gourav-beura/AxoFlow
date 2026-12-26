// What the dashboard reports (docs/adr/0057-reporting-through-the-backend.md): a view when the page changes, and an
// error's kind and place, never its message or the address. A report that fails changes nothing on screen.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createFakeWindow, installGlobals } from "./fakeDom.mjs";
import { fakeClock, flush } from "./fakes.mjs";
import { createRenderer } from "./render.mjs";

const ORIGIN = "https://dash.example";
const EMAIL = "owner@example.com";

let renderer;
let samples;
let client;
let errors;
let pages;
let React;
let originalFetch;

before(async () => {
  originalFetch = globalThis.fetch;
  renderer = await createRenderer({ samples: false });
  samples = await createRenderer({ samples: true });
  client = await renderer.load("/src/api/client.ts");
  errors = await renderer.load("/src/app/errorReports.ts");
  pages = await renderer.load("/src/app/pageName.ts");
  React = await import("react");
});

after(async () => {
  globalThis.fetch = originalFetch;
  await renderer.close();
  await samples.close();
});

// Records every request and never answers, unless `answer` is given.
function recording(answer) {
  const requests = [];
  globalThis.fetch = (url, init) => {
    requests.push({ url, init });
    return answer === undefined ? new Promise(() => {}) : answer();
  };
  const reports = () => requests.filter((item) => item.url === "/api/reports").map((item) => JSON.parse(item.init.body));
  return { requests, reports };
}

// A window that only holds listeners and an address.
function listening(path = "/jobs/12?from=home&q=nurse") {
  const listeners = new Map();
  const url = new URL(path, ORIGIN);
  const target = {
    location: { origin: url.origin, pathname: url.pathname },
    addEventListener: (type, listener) => { listeners.set(type, listener); },
    removeEventListener: (type) => { listeners.delete(type); },
  };
  let prevented = false;
  const event = (fields) => ({ ...fields, preventDefault: () => { prevented = true; } });
  return {
    target,
    listeners,
    prevented: () => prevented,
    throws: (error) => { listeners.get("error")(event({ error })); },
    rejects: (reason) => { listeners.get("unhandledrejection")(event({ reason })); },
  };
}

function thrown(error, stack) {
  error.stack = stack;
  return error;
}

function started(path, base = "/") {
  const page = listening(path);
  errors.startErrorReports(page.target, base);
  return page;
}

test("an address is one of five page names", () => {
  for (const [path, name] of [
    ["/", "home"], ["/home", "home"], ["/jobs", "jobs"], ["/jobs/", "jobs"], ["/jobs/12", "job"], ["/profile", "profile"],
    ["/review", "other"], ["/jobs/12/x", "other"], ["/nothing", "other"],
  ]) {
    assert.equal(pages.pageName(path), name, path);
  }
});

test("a thrown error is sent as its kind, page and places, with no message or address", () => {
  client.newSession(EMAIL);
  const { requests, reports } = recording();
  const page = started();
  const error = new TypeError("ada@example.com");
  page.throws(thrown(error, [
    "TypeError: ada@example.com",
    `    at save (${ORIGIN}/assets/index-abc.js:3:7)`,
    `    at async ${ORIGIN}/assets/vendor.mjs?v=1:1:2`,
    "    at https://extension.example/content.js:9:9",
  ].join("\n")));
  assert.deepEqual(reports(), [{
    kind: "error",
    page: "job",
    name: "TypeError",
    frames: [{ file: "index-abc.js", line: 3, position: 7 }, { file: "vendor.mjs", line: 1, position: 2 }],
  }]);
  for (const absent of ["ada", "nurse", "12", EMAIL, "from"]) assert.ok(!requests[0].init.body.includes(absent), absent);
  assert.equal(requests[0].init.method, "POST");
  assert.equal(requests[0].init.headers["AxoFlow-Account"], Buffer.from(EMAIL).toString("base64url"));
  assert.ok(requests[0].init.signal instanceof AbortSignal);
  assert.equal(page.prevented(), false);
});

test("only the 10 places nearest the throw are sent", () => {
  client.newSession(EMAIL);
  const { reports } = recording();
  const page = started("/");
  const lines = Array.from({ length: 12 }, (_, index) => `    at f (${ORIGIN}/assets/a.js:${index + 1}:1)`);
  page.throws(thrown(new Error("x"), `Error: x\n${lines.join("\n")}`));
  assert.deepEqual(reports()[0].frames.map((frame) => frame.line), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test("an address inside a message is not read as a place", () => {
  client.newSession(EMAIL);
  const { reports } = recording();
  const page = started("/");
  const message = `failed\n    at ${ORIGIN}/ada.js:1:1`;
  page.throws(thrown(new Error(message), `Error: ${message}\n    at ${ORIGIN}/assets/a.js:2:3`));
  assert.deepEqual(reports()[0].frames, [{ file: "a.js", line: 2, position: 3 }]);
});

test("Safari's and Firefox's stacks are read below the base path, and the same place is sent once", () => {
  client.newSession(EMAIL);
  const { reports } = recording();
  const page = started("/job-dev/profile", "/job-dev/");
  const stack = `render@${ORIGIN}/job-dev/assets/index-abc.js:4:5\n@${ORIGIN}/job-dev/assets/index-abc.js:6:7\n`;
  page.throws(thrown(new RangeError("x"), stack));
  page.rejects(thrown(new RangeError("y"), stack));
  assert.equal(reports().length, 1);
  assert.equal(reports()[0].page, "profile");
  assert.deepEqual(reports()[0].frames.map((frame) => frame.line), [4, 6]);
});

test("what has no error of ours is not sent, and something that is not an Error is Other", () => {
  client.newSession(EMAIL);
  const { reports } = recording();
  const page = started("/");
  page.throws(null);
  page.throws(undefined);
  page.throws(thrown(new Error("x"), "Error: x\n    at chrome-extension://abc/content.js:1:2"));
  page.rejects(new DOMException("stopped", "AbortError"));
  assert.deepEqual(reports(), []);
  page.rejects("ada@example.com");
  assert.deepEqual(reports(), [{ kind: "error", page: "home", name: "Other", frames: [] }]);
});

test("an error whose name or stack throws or is not text does not make the listener throw", () => {
  client.newSession(EMAIL);
  const { reports } = recording();
  const page = started("/");
  const hostile = new Error("x");
  Object.defineProperty(hostile, "name", { get: () => { throw new Error("no"); } });
  Object.defineProperty(hostile, "stack", { get: () => { throw new Error("no"); } });
  page.throws(hostile);
  const odd = new Error("x");
  odd.name = 7;
  odd.stack = { not: "text" };
  page.rejects(odd);
  assert.deepEqual(reports(), [{ kind: "error", page: "home", name: "Other", frames: [] }]);
});

test("an error whose stack has no frame of our scripts is not sent", () => {
  client.newSession(EMAIL);
  const { reports } = recording();
  const page = started("/");
  page.throws(thrown(new Error("x"), "Error: x\n    at <anonymous>:1:1\n    at Array.map (<anonymous>)"));
  page.throws(thrown(new TypeError("x"), `TypeError: x\n    at ${ORIGIN}/:5:1\n    at ${ORIGIN}/jobs/12?q=nurse:9:2`));
  page.rejects(thrown(new RangeError("x"), "global code@[native code]\n@debugger eval code:1:1"));
  assert.deepEqual(reports(), []);
});

test("a DOM exception is sent as DOMException, whatever its name", () => {
  client.newSession(EMAIL);
  const { reports } = recording();
  const page = started("/");
  const failed = new DOMException("x", "QuotaExceededError");
  Object.defineProperty(failed, "stack", { value: `@${ORIGIN}/assets/a.js:2:3` });
  page.rejects(failed);
  assert.deepEqual(reports(), [
    { kind: "error", page: "home", name: "DOMException", frames: [{ file: "a.js", line: 2, position: 3 }] },
  ]);
});

test("the app starts the error listeners", async () => {
  client.newSession(EMAIL);
  const { reports } = recording();
  const window = createFakeWindow(fakeClock());
  window.location = { origin: ORIGIN, pathname: "/profile" };
  const restore = installGlobals(window);
  try {
    // The fake page has no #root, so main stops where it would draw the app.
    await assert.rejects(renderer.load("/src/app/main.tsx"), /missing #root/);
    for (const type of ["error", "unhandledrejection"]) assert.equal(window.listeners.get(type)?.size, 1, type);
    for (const listener of window.listeners.get("error")) listener({ error: thrown(new TypeError("x"), "") });
  } finally {
    restore();
  }
  assert.deepEqual(reports(), [{ kind: "error", page: "profile", name: "TypeError", frames: [] }]);
});

test("one page load sends at most 20 errors, and nothing without an account", () => {
  client.newSession();
  const { reports } = recording();
  const page = started("/");
  const at = (line) => thrown(new Error("x"), `    at ${ORIGIN}/assets/a.js:${line}:1`);
  page.throws(at(1));
  assert.deepEqual(reports(), []);
  client.newSession(EMAIL);
  for (let line = 1; line <= 30; line += 1) page.throws(at(line));
  assert.equal(reports().length, 20);
});

test("a report that fails, is refused or never answers signs nobody out and starts no other", async () => {
  client.newSession(EMAIL);
  let signedOut = 0;
  const stop = client.onSignedOut(() => { signedOut += 1; });
  for (const answer of [
    () => Promise.reject(new TypeError("offline")),
    () => Promise.resolve(new Response("", { status: 401 })),
    () => { throw new TypeError("no fetch"); },
    undefined,
  ]) {
    const { requests } = recording(answer);
    assert.equal(client.sendReport({ kind: "page", page: "home" }), true);
    await flush();
    assert.equal(requests.length, 1);
  }
  stop();
  assert.equal(signedOut, 0);
});

test("the sample build sends no report", async () => {
  const sampled = await samples.load("/src/api/client.ts");
  const { requests } = recording();
  sampled.newSession(EMAIL);
  assert.equal(sampled.sendReport({ kind: "page", page: "home" }), false);
  assert.deepEqual(requests, []);
});

test("the app counts views inside the session gate", async () => {
  const { App } = await renderer.load("/src/app/App.tsx");
  const { PageViews } = await renderer.load("/src/app/PageViews.tsx");
  const { SessionGate } = await renderer.load("/src/app/SessionGate.tsx");
  const gate = App().props.children;
  assert.equal(gate.type, SessionGate);
  assert.ok(gate.props.children.some((child) => child.type === PageViews));
});

test("a view is counted when the page or the job changes, and typing and filtering send nothing", async () => {
  const restore = installGlobals(createFakeWindow(fakeClock()));
  const { createRoot } = await import("react-dom/client");
  const router = await renderer.load("react-router");
  const { PageViews } = await renderer.load("/src/app/PageViews.tsx");
  const window = createFakeWindow(fakeClock());
  installGlobals(window);
  client.newSession(EMAIL);
  const { reports } = recording();
  let navigate;
  const Probe = () => {
    navigate = router.useNavigate();
    return null;
  };
  const container = window.document.createElement("div");
  window.document.body.appendChild(container);
  const root = createRoot(container);
  await React.act(async () => {
    root.render(React.createElement(
      React.StrictMode,
      null,
      React.createElement(router.MemoryRouter, { initialEntries: ["/"] },
        React.createElement(PageViews), React.createElement(Probe)),
    ));
  });
  for (const to of ["/?q=nurse", "/?q=nurse&stage=found", "/#top", "/jobs/1?from=home", "/jobs/1", "/jobs/2", "/home"]) {
    await React.act(async () => { navigate(to); await flush(); });
  }
  await React.act(async () => { root.unmount(); });
  restore();
  assert.deepEqual(reports().map((report) => report.page), ["home", "job", "job", "home"]);
});

test("each page that is opened is counted, the ones named other too", async () => {
  const window = createFakeWindow(fakeClock());
  const restore = installGlobals(window);
  const { createRoot } = await import("react-dom/client");
  const router = await renderer.load("react-router");
  const { PageViews } = await renderer.load("/src/app/PageViews.tsx");
  client.newSession(EMAIL);
  const { requests, reports } = recording();
  let navigate;
  const Probe = () => {
    navigate = router.useNavigate();
    return null;
  };
  const container = window.document.createElement("div");
  window.document.body.appendChild(container);
  const root = createRoot(container);
  await React.act(async () => {
    root.render(React.createElement(router.MemoryRouter, { initialEntries: ["/review"] },
      React.createElement(PageViews), React.createElement(Probe)));
  });
  for (const to of ["/review?q=x", "/today", "/sources", "/activity", "/outreach", "/controls", "/controls/"]) {
    await React.act(async () => { navigate(to); await flush(); });
  }
  await React.act(async () => { root.unmount(); });
  restore();
  assert.deepEqual(reports().map((report) => report.page), Array(6).fill("other"));
  for (const { init } of requests) assert.deepEqual(JSON.parse(init.body), { kind: "page", page: "other" });
});
