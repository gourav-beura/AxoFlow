// The session gate, the account forms and the account menu on the real app routes. The test answers each request.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import answersSample from "../../../packages/api/samples/answers.json" with { type: "json" };
import jobsSample from "../../../packages/api/samples/jobs.json" with { type: "json" };
import profileSample from "../../../packages/api/samples/profile.json" with { type: "json" };
import sessionSample from "../../../packages/api/samples/session.json" with { type: "json" };
import { createFakeWindow, installGlobals } from "./fakeDom.mjs";
import { fakeClock, flush } from "./fakes.mjs";
import { createRenderer } from "./render.mjs";

const NOTICE = "AxoFlow finds jobs for the first account only, for now.";
const SIGNED_OUT = { code: "signed_out", message: "log in" };
const OTHER = { email: "other@example.org", hasJobs: false };
const PASSWORD = "an invented long password";

let renderer;
let samples;
let React;
let createRoot;
let router;
let app;
let gate;
let live;
let draft;
let answersDraft;
let originalFetch;
let restoreGlobals;
let root;

before(async () => {
  originalFetch = globalThis.fetch;
  renderer = await createRenderer({ samples: false });
  samples = await createRenderer({ samples: true });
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

async function mount(url, from = renderer) {
  if (root !== undefined) await React.act(async () => { root.unmount(); });
  app = await from.load("/src/app/App.tsx");
  gate = await from.load("/src/app/SessionGate.tsx");
  router = await from.load("react-router");
  live = await from.load("/src/components/liveResource.ts");
  ({ draft } = await from.load("/src/features/profile/draft.ts"));
  ({ answersDraft } = await from.load("/src/features/profile/answersDraft.ts"));
  live.forgetCachedPages();
  draft.reset();
  answersDraft.reset();
  const window = createFakeWindow(fakeClock());
  installGlobals(window);
  const requests = [];
  globalThis.fetch = (path, init) =>
    new Promise((resolve, reject) => {
      requests.push({ url: path, init, resolve });
      init.signal?.addEventListener("abort", () => { reject(new Error("aborted")); });
    });
  const doc = window.document;
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  root = createRoot(container);
  const tree = React.createElement(
    router.MemoryRouter,
    { initialEntries: [url] },
    React.createElement(gate.SessionGate, null, React.createElement(app.AppRoutes)),
  );
  await React.act(async () => { root.render(tree); });
  const act = (run) => React.act(async () => { run(); await flush(); await flush(); });
  const props = (element) => element[Object.keys(element).find((key) => key.startsWith("__reactProps$"))];
  const page = {
    window,
    doc,
    requests,
    act,
    props,
    text: () => doc.body.textContent,
    byId: (id) => doc.getElementById(id),
    button: (name) =>
      doc.body.querySelectorAll("button").find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name),
    click: (name) => act(() => { page.button(name).click(); }),
    type: (id, value) => act(() => { props(page.byId(id)).onChange({ target: { value } }); }),
    submit: () => act(() => { props(doc.body.querySelector("form")).onSubmit({ preventDefault() {} }); }),
    // Answers the oldest unanswered request for the address.
    async answer(address, status, body) {
      const request = requests.find((item) => item.url === address && !item.done);
      assert.notEqual(request, undefined, `no request waits for ${address}`);
      request.done = true;
      await act(() => { request.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status })); });
    },
    async logIn(session) {
      await page.type("account-email", session.email);
      await page.type("account-password", PASSWORD);
      await page.submit();
      await page.answer("/api/session", 200, session);
    },
    urls: () => requests.map((request) => request.url),
  };
  return page;
}

async function signedIn(url, session = sessionSample) {
  const page = await mount(url);
  await page.answer("/api/session", 200, session);
  return page;
}

const pressEscape = (page) =>
  page.act(() => {
    page.doc.dispatchEvent({ type: "keydown", key: "Escape", bubbles: false, stopPropagation() {} });
  });

const sentAccount = (request) => request.init.headers["AxoFlow-Account"];
const asHeader = (email) => Buffer.from(email).toString("base64url");

async function logOut(page) {
  await page.click("Account");
  await page.click("Log out");
  await page.answer("/api/session/end", 204);
}

test("no page shows while the session is checked, and a failed check can be tried again", async () => {
  const page = await mount("/profile");
  assert.match(page.text(), /Checking your login/);
  assert.equal(page.byId("toolbar"), null);
  assert.deepEqual(page.urls(), ["/api/session"]);

  await page.answer("/api/session", 500);
  assert.match(page.text(), /Couldn't check your login\./);
  await page.click("Retry");
  assert.equal(page.doc.activeElement, page.byId("view-heading"), "the focus stays in the page");
  await page.answer("/api/session", 200, sessionSample);
  assert.notEqual(page.byId("toolbar"), null);
  assert.equal(page.doc.activeElement, page.byId("view-heading"));
  assert.ok(page.urls().includes("/api/profile"), "the address that was opened is the one shown");
});

test("without a session the login screen shows at the address, and a login opens that address", async () => {
  const page = await mount("/profile");
  await page.answer("/api/session", 401, SIGNED_OUT);
  assert.equal(page.doc.title, "Log in · AxoFlow");
  assert.equal(page.byId("account-email").getAttribute("autoComplete"), "username");
  assert.equal(page.byId("account-password").getAttribute("autoComplete"), "current-password");
  assert.equal(page.button("Account"), undefined);

  await page.logIn(sessionSample);
  assert.deepEqual(JSON.parse(page.requests[1].init.body), { email: sessionSample.email, password: PASSWORD });
  assert.ok(page.urls().includes("/api/profile"));
});

test("a refused form says why at the field and moves the focus there", async () => {
  const page = await mount("/");
  await page.answer("/api/session", 401, SIGNED_OUT);
  await page.submit();
  assert.match(page.text(), /Enter your email\./);
  assert.equal(page.doc.activeElement, page.byId("account-email"));
  assert.equal(page.byId("account-email").getAttribute("aria-describedby"), "account-email-error");
  assert.equal(page.requests.length, 1);

  await page.type("account-email", "ada@example.org");
  await page.type("account-password", "wrong");
  await page.submit();
  await page.answer("/api/session", 401, { code: "wrong_login", message: "no" });
  assert.match(page.text(), /The email or the password is wrong\./);
  assert.equal(page.doc.activeElement, page.byId("account-password"));

  await page.click("Create an account");
  assert.equal(page.byId("account-password").getAttribute("autoComplete"), "new-password");
  assert.equal(page.byId("account-password").value ?? page.props(page.byId("account-password")).value, "");
  await page.type("account-password", "short");
  await page.submit();
  await page.answer("/api/accounts", 400, { code: "invalid_request", message: "password: use at least 15 characters" });
  assert.match(page.text(), /use at least 15 characters/);
  assert.equal(page.doc.activeElement, page.byId("account-password"));

  await page.click("Show password");
  assert.equal(page.props(page.byId("account-password")).type, "text");
});

test("a reset code sets a password and logs in", async () => {
  const page = await mount("/");
  await page.answer("/api/session", 401, SIGNED_OUT);
  await page.click("Use a reset code");
  await page.type("account-email", "ada@example.org");
  await page.type("account-code", "ABCD-EFGH-JKMN-PQRS");
  await page.type("account-password", PASSWORD);
  await page.submit();
  await page.answer("/api/password-reset", 400, { code: "reset_code_invalid", message: "no" });
  assert.equal(page.doc.activeElement, page.byId("account-code"));
  await page.submit();
  await page.answer("/api/password-reset", 200, sessionSample);
  assert.notEqual(page.byId("toolbar"), null);
});

test("the account button opens the email and Log out, and Escape closes it and returns the focus", async () => {
  const page = await signedIn("/");
  const button = page.button("Account");
  assert.equal(button.getAttribute("aria-expanded"), "false");
  await page.click("Account");
  assert.equal(button.getAttribute("aria-expanded"), "true");
  assert.ok(page.byId("account-panel").textContent.includes(sessionSample.email));

  const logOutButton = page.button("Log out");
  await page.act(() => { logOutButton.focus(); });
  await pressEscape(page);
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.equal(page.doc.activeElement, button);

  // Safari leaves the focus where it was when a button is pressed with the mouse.
  await page.act(() => { page.doc.activeElement = page.doc.body; });
  await page.click("Account");
  await pressEscape(page);
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.equal(page.doc.activeElement, button);
});

test("log out says that it is running, and a failure is shown though the panel was closed", async () => {
  const page = await signedIn("/");
  await page.click("Account");
  await page.click("Log out");
  assert.ok(page.byId("account-panel").textContent.includes("Logging out"));
  await page.click("Account");
  assert.equal(page.button("Account").getAttribute("aria-expanded"), "false");
  await page.answer("/api/session/end", 500);
  assert.equal(page.button("Account").getAttribute("aria-expanded"), "true");
  assert.match(page.text(), /Couldn't log out\. Try again\./);
});

test("a log out that fails says so and stays logged in", async () => {
  const page = await signedIn("/");
  await page.click("Account");
  await page.click("Log out");
  await page.answer("/api/session/end", 500);
  assert.match(page.text(), /Couldn't log out\. Try again\./);
  assert.notEqual(page.byId("toolbar"), null);
});

test("logging out leaves nothing of the account on screen or in memory", async () => {
  const page = await signedIn("/profile");
  await page.answer("/api/profile", 200, profileSample);
  await page.act(() => { draft.byHand(); });
  await logOut(page);

  assert.equal(page.doc.title, "Log in · AxoFlow");
  assert.equal(draft.get().view.step, "load");
  assert.ok(!page.text().includes(sessionSample.email));
  const before = page.requests.length;
  await page.logIn(OTHER);
  assert.ok(page.urls().slice(before).includes("/api/profile"), "the profile is asked for again, not taken from memory");
});

test("logging out empties the answers and the loaded pages", async () => {
  const page = await signedIn("/profile");
  await page.answer("/api/profile", 200, profileSample);
  await page.answer("/api/answers", 200, answersSample);
  await page.act(() => { answersDraft.edit(); });
  assert.equal(answersDraft.get().step, "form");
  await logOut(page);
  assert.equal(answersDraft.get().step, "load");

  const board = await signedIn("/");
  await board.answer("/api/jobs", 200, jobsSample);
  assert.notEqual(live.cachedState("board"), undefined);
  await logOut(board);
  assert.equal(live.cachedState("board"), undefined);
  await board.logIn(OTHER);
  assert.ok(!board.text().includes(jobsSample.jobs[0].company), "the last account's jobs are not shown to the next");
});

test("every request for an account's data names the account the page shows", async () => {
  const first = { email: "zoë@example.org", hasJobs: true };
  const page = await signedIn("/profile", first);
  await page.answer("/api/profile", 200, profileSample);
  await page.act(() => { draft.byHand(); });
  await page.act(() => { draft.save(); });
  const sent = page.requests.filter((request) => request.url !== "/api/session");
  assert.ok(sent.some((request) => request.init.method === "POST"));
  for (const request of sent) assert.equal(sentAccount(request), asHeader(first.email), request.url);

  // Another tab logged in as someone else, so the server refuses the save. The page asks for a login and says why.
  await page.answer("/api/profile", 401, SIGNED_OUT);
  assert.equal(page.doc.title, "Log in · AxoFlow");
  assert.match(page.text(), /Your session ended\. Log in to the same account to keep your unsaved changes\./);

  const before = page.requests.length;
  await page.logIn(OTHER);
  const next = page.requests.slice(before).filter((request) => request.url !== "/api/session");
  assert.ok(next.length > 0);
  for (const request of next) assert.equal(sentAccount(request), asHeader(OTHER.email), request.url);
});

test("a login screen that no session ended on does not say that one did", async () => {
  const page = await signedIn("/");
  await logOut(page);
  assert.doesNotMatch(page.text(), /Your session ended/);
  const fresh = await mount("/");
  await fresh.answer("/api/session", 401, SIGNED_OUT);
  assert.doesNotMatch(fresh.text(), /Your session ended/);
});

test("a session that ends by itself keeps the drafts for the same account only", async () => {
  for (const [next, kept] of [[sessionSample, true], [OTHER, false]]) {
    const page = await signedIn("/profile");
    await page.answer("/api/profile", 200, profileSample);
    await page.act(() => { draft.byHand(); });
    // A save is what finds out.
    await page.act(() => { draft.save(); });
    await page.answer("/api/profile", 401, SIGNED_OUT);
    assert.equal(page.doc.title, "Log in · AxoFlow");
    await page.logIn(next);
    assert.equal(draft.get().view.step === "form", kept);
  }
});

test("another account in the same browser is noticed when the tab is used again", async () => {
  const page = await signedIn("/profile");
  await page.act(() => { draft.byHand(); });
  await page.act(() => { for (const listener of page.window.listeners.get("focus")) listener(); });
  await page.answer("/api/session", 200, OTHER);
  assert.notEqual(draft.get().view.step, "form");
  await page.click("Account");
  assert.ok(page.byId("account-panel").textContent.includes(OTHER.email));
});

test("an account that is not the first is told why its board is empty", async () => {
  const page = await signedIn("/", OTHER);
  await page.answer("/api/jobs", 200, { jobs: [] });
  assert.ok(page.text().includes(NOTICE));

  const first = await signedIn("/");
  await first.answer("/api/jobs", 200, jobsSample);
  assert.ok(!first.text().includes(NOTICE));
});

test("the sample build has no login screen and no account button, and sends nothing", async () => {
  const page = await mount("/", samples);
  assert.notEqual(page.byId("toolbar"), null);
  assert.equal(page.button("Account"), undefined);
  assert.deepEqual(page.urls(), []);
});
