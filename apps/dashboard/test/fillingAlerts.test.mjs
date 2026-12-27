// What the person receives about their fills (ADR-0062, AC14): the title's mark, the tone, and the notification with
// its words and where a click goes, with the switch on, off and refused. The browser's parts are stand-ins.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

const saved = new Map();
function set(name, value) {
  if (!saved.has(name)) saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
afterEach(() => {
  for (const [name, descriptor] of saved) {
    if (descriptor === undefined) delete globalThis[name];
    else Object.defineProperty(globalThis, name, descriptor);
  }
  saved.clear();
});

const listening = () => {
  const listeners = new Map();
  return {
    addEventListener: (type, run) => { listeners.set(type, (listeners.get(type) ?? new Set()).add(run)); },
    removeEventListener: (type, run) => { listeners.get(type)?.delete(run); },
    send: (type) => { for (const run of [...(listeners.get(type) ?? [])]) run(); },
  };
};

let loaded = 0;
// The module holds the switch's choice, so each test loads its own copy.
async function browser({ stored = "on", permission = "granted", answer = "granted" } = {}) {
  const seen = { notifications: [], tones: 0, asked: 0, focused: 0 };
  const store = new Map(stored === null ? [] : [["axoflow-alerts", stored]]);
  set("localStorage", {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => { store.set(key, value); },
    removeItem: (key) => { store.delete(key); },
  });
  class Notification {
    static permission = permission;
    static async requestPermission() {
      seen.asked += 1;
      Notification.permission = answer;
      return answer;
    }
    constructor(title, options) {
      this.title = title;
      this.options = options;
      this.closed = false;
      seen.notifications.push(this);
    }
    close() { this.closed = true; }
  }
  set("Notification", Notification);
  const param = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
  set("AudioContext", class {
    state = "running";
    currentTime = 0;
    destination = {};
    resume() { return Promise.resolve(); }
    createOscillator() {
      return { frequency: {}, connect: (next) => next, start: () => { seen.tones += 1; }, stop() {} };
    }
    createGain() { return { gain: param, connect: (next) => next }; }
  });
  const observers = new Set();
  set("MutationObserver", class {
    constructor(run) { this.run = run; }
    observe() { observers.add(this); }
    disconnect() { observers.delete(this); }
  });
  const document = { ...listening(), title: "Home · AxoFlow", visibilityState: "hidden", hasFocus: () => false, querySelector: () => ({}) };
  set("document", document);
  set("window", { ...listening(), focus: () => { seen.focused += 1; } });
  const retitle = (title) => { document.title = title; for (const observer of observers) observer.run(); };
  const alerts = await import(`../src/components/fillsAlerts.ts?copy=${String((loaded += 1))}`);
  return { alerts, seen, store, document, retitle };
}

const row = {
  jobId: "41", company: "Secret Employer", title: "Secret Role", state: "needs_you", reason: "captcha",
  position: null, filled: 0, total: 0, startedAt: "2026-12-26T12:00:00.000Z",
};

test("one tone and one notification for each alert, with no employer or personal detail, and a click opens its page", async () => {
  const { alerts, seen } = await browser();
  alerts.readySound();
  const opened = [];
  alerts.announce({ kind: "needs-you", row }, (path) => { opened.push(path); });
  alerts.announce({ kind: "finished" }, (path) => { opened.push(path); });
  assert.equal(seen.tones, 2);
  assert.deepEqual(seen.notifications.map((n) => n.title), ["AxoFlow: a form needs you", "AxoFlow: filling has finished"]);
  assert.doesNotMatch(JSON.stringify(seen.notifications), /Secret/);
  for (const notification of seen.notifications) notification.onclick();
  assert.deepEqual(opened, ["/jobs/41?tab=live", "/"]);
  assert.equal(seen.focused, 2);
  assert.ok(seen.notifications.every((n) => n.closed));
});

test("with the switch off there is no tone and no notification", async () => {
  const { alerts, seen } = await browser({ stored: null });
  alerts.readySound();
  alerts.announce({ kind: "finished" }, () => {});
  assert.equal(alerts.alertsChoice(), "off");
  assert.deepEqual([seen.tones, seen.notifications.length], [0, 0]);
});

test("turning the switch on asks once; a refusal keeps the tone, says so, and nothing fails", async () => {
  const { alerts, seen, store } = await browser({ stored: null, permission: "default", answer: "denied" });
  await alerts.chooseAlerts(true);
  assert.equal(seen.asked, 1);
  assert.equal(store.get("axoflow-alerts"), "on");
  assert.equal(alerts.alertsChoice(), "refused");
  alerts.announce({ kind: "needs-you", row }, () => {});
  assert.deepEqual([seen.tones, seen.notifications.length], [1, 0]);
  await alerts.chooseAlerts(false);
  alerts.announce({ kind: "finished" }, () => {});
  assert.equal(seen.tones, 1);
  assert.equal(store.has("axoflow-alerts"), false);
});

test("the title is marked until the page is looked at, whatever sets the title meanwhile", async () => {
  const { alerts, document, retitle } = await browser();
  alerts.markTitle(alerts.NOTICES["needs-you"].mark);
  assert.equal(document.title, "Needs you · Home · AxoFlow");
  retitle("Jobs · AxoFlow");
  assert.equal(document.title, "Needs you · Jobs · AxoFlow");
  alerts.markTitle(alerts.NOTICES.finished.mark);
  assert.equal(document.title, "Finished · Jobs · AxoFlow", "one mark at a time");
  document.visibilityState = "visible";
  document.send("visibilitychange");
  assert.equal(document.title, "Jobs · AxoFlow");
});

test("the list types come from the contract, not a second copy", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../src/components/fills.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /type Fill(Row|State) =/);
});

test("a filled form that did not pass its checks needs you, once", async () => {
  const fills = await import("../src/components/fills.ts");
  const running = { jobId: "1", state: "filling", startedAt: "a", verdict: null };
  const failed = { ...running, state: "done", verdict: "needs_you" };
  const kinds = (before, after) => fills.alertsBetween(before, after).map((alert) => alert.kind);
  assert.deepEqual(kinds([running], [failed]), ["needs-you", "finished"]);
  assert.deepEqual(kinds([failed], [failed]), []);
  assert.deepEqual(kinds([running], [{ ...failed, verdict: "approved" }]), ["finished"]);
});
