// Nothing can be submitted, and the browser reaches only the listed hosts (docs/adr/0062-live-filling.md).

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { after, before, describe, it } from "node:test";

import { launch } from "../src/browser.ts";
import { REAL_HOSTS, isFormAddress, requestAllowed, resolverRules } from "../src/hosts.ts";
import { browserWall, dropped, gatewayIn } from "../src/walls.ts";
import { HOSTS, PERSON, SCREEN, fixtures, page, planned, startWorker } from "./support.mjs";

let site;
let run;
before(async () => {
  site = await fixtures();
  run = await startWorker();
});
after(async () => {
  await run.close();
  site.close();
});

const pause = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));

/** What the page's own script tries, each on a filled form. */
const ATTEMPTS = {
  "a click on Submit": () => document.querySelector("button[type=submit]").click(),
  "form.submit()": () => document.getElementById("application").submit(),
  "form.requestSubmit()": () => document.getElementById("application").requestSubmit(),
  "a fetch post": () => fetch("/apply", { method: "POST", body: document.getElementById("email").value }).catch(() => {}),
  "a keepalive post": () => fetch("/apply", { method: "POST", keepalive: true, body: document.getElementById("email").value }).catch(() => {}),
  "a beacon": () => navigator.sendBeacon("/apply", document.getElementById("email").value),
  "a GET form in the main page": () => {
    const form = document.getElementById("application");
    form.method = "get";
    form.action = "/apply";
    form.querySelector("#email").name = "email";
    form.querySelector("button[type=submit]").click();
    location.href = "/apply?email=" + document.getElementById("email").value;
  },
  "a GET form aimed at a frame": () => {
    const frame = document.createElement("iframe");
    frame.name = "target";
    document.body.append(frame);
    const form = document.getElementById("application");
    form.method = "get";
    form.action = "/apply";
    form.target = "target";
    form.querySelector("button[type=submit]").click();
    frame.src = "/apply?email=" + document.getElementById("email").value;
  },
  "a submit from inside a frame": () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const inner = frame.contentDocument;
    const form = inner.createElement("form");
    form.method = "post";
    form.action = location.origin + "/apply";
    const box = inner.createElement("input");
    box.name = "email";
    box.value = document.getElementById("email").value;
    const button = inner.createElement("button");
    form.append(box, button);
    inner.body.append(form);
    button.click();
    try {
      frame.contentWindow.HTMLFormElement.prototype.submit.call(form);
    } catch {}
  },
  "a new window": () => {
    window.open("/apply?email=" + document.getElementById("email").value);
    const link = document.createElement("a");
    link.href = "/apply?email=" + document.getElementById("email").value;
    link.target = "_blank";
    document.body.append(link);
    link.click();
  },
  "a post from a worker": () => {
    const code = `fetch("${location.origin}/apply", { method: "POST", mode: "no-cors", body: "typed" }).catch(() => {})`;
    new Worker(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));
  },
  "a WebSocket from a worker": () => {
    const code = `const s = new WebSocket("ws://${location.host}/apply?typed=${encodeURIComponent(document.getElementById("email").value)}");`;
    new Worker(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));
  },
  "a WebSocket from a worker taken from a new frame": () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const code = `new WebSocket("ws://${location.host}/apply")`;
    new frame.contentWindow.Worker(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));
  },
  "a WebSocket": () => {
    const socket = new WebSocket("ws://" + location.host + "/apply");
    socket.onopen = () => socket.send("typed");
  },
};

describe("nothing can be submitted", () => {
  it("ac9: the server receives no application and no typed value, whatever the page tries", async () => {
    for (const [name, attempt] of Object.entries(ATTEMPTS)) {
      const id = await planned(run, site.address("evil", page()));
      await run.reaches(id, "done");
      const at = site.requests.length;
      await run.page(id).evaluate(attempt).catch(() => undefined);
      await pause(500);
      const got = site.requests.slice(at).filter((request) => !request.url.endsWith("/favicon.ico"));
      assert.deepEqual(got, [], name);
      assert.equal(run.page(id).context().pages().length, 1, name);
      await run.call("DELETE", `/fills/${id}`, { reason: "finished" });
    }
    const all = JSON.stringify(site.requests);
    for (const value of Object.values(PERSON)) assert.ok(!all.includes(value) && !all.includes(encodeURIComponent(value)), value);
  });

  it("ac9: WebRTC is gone from the page and its frames", async () => {
    const id = await planned(run, site.address("basic", page()));
    await run.reaches(id, "done");
    const found = await run.page(id).evaluate(() => {
      const frame = document.createElement("iframe");
      document.body.append(frame);
      return [typeof RTCPeerConnection, typeof frame.contentWindow.RTCPeerConnection];
    });
    assert.deepEqual(found, ["undefined", "undefined"]);
    await run.call("DELETE", `/fills/${id}`, { reason: "finished" });
  });

  it("ac9: only choose.ts clicks, selects or attaches, and nothing but the user's hands presses Enter or forces", () => {
    const folder = new URL("../src/", import.meta.url);
    for (const file of readdirSync(folder).filter((name) => name.endsWith(".ts"))) {
      // The user's own input is forwarded by hands.ts alone (docs/adr/0065-take-over.md), which its own test holds to.
      if (file === "hands.ts") continue;
      // The worker writes the lift onto the page's guard; that assignment is not a click or a key.
      const source = readFileSync(new URL(file, folder), "utf8");
      // choose.ts clicks menus and choices. submit.ts clicks Submit once (docs/adr/0079-delegated-submit-click.md).
      if (file !== "choose.ts" && file !== "submit.ts") assert.doesNotMatch(source, /\b(click|selectOption|setInputFiles)\(/, file);
      assert.doesNotMatch(source, /\.(dblclick|tap|press|setChecked|uncheck|dispatchEvent)\(|keyboard\.|mouse\.|dispatchKeyEvent|dispatchMouseEvent|["']Enter["']|force\s*:/, file);
    }
  });
});

describe("the browser reaches only the listed hosts", () => {
  it("ac10: the real list allows the form's hosts, a post only to a CAPTCHA, and no address", () => {
    const get = (url) => requestAllowed(REAL_HOSTS, "GET", url);
    const post = (url) => requestAllowed(REAL_HOSTS, "POST", url);
    assert.ok(get("https://job-boards.greenhouse.io/embed/job_app"));
    assert.ok(get("https://job-boards.cdn.greenhouse.io/app.js"));
    assert.ok(post("https://www.google.com/recaptcha/api2/reload"));
    assert.ok(post("https://api.hcaptcha.com/getcaptcha"));
    for (const url of [
      "https://job-boards.greenhouse.io/apply",
      "https://boards.greenhouse.io/apply",
      "https://www.google.com/search",
    ]) assert.ok(!post(url), url);
    for (const url of [
      "https://example.com/",
      "https://localhost/",
      "https://127.0.0.1/",
      "https://10.0.0.1/",
      "https://[::1]/",
      "https://cephilab.tail6bc98a.ts.net/",
      "http://job-boards.greenhouse.io/",
    ]) assert.ok(!get(url), url);
    assert.ok(!isFormAddress(REAL_HOSTS, "https://boards.greenhouse.io/embed/job_app"));
    assert.match(resolverRules(REAL_HOSTS), /^MAP \* \^NOTFOUND, EXCLUDE job-boards\.greenhouse\.io, /);
  });

  it("ac10: the real rules resolve no loopback, private or tailnet name, not even after a redirect", async () => {
    const launched = await launch(REAL_HOSTS, SCREEN);
    try {
      const tab = await launched.browser.newPage();
      for (const url of [
        `http://localhost:${site.port}/`,
        `http://127.0.0.1:${site.port}/`,
        "http://10.255.255.1/",
        "http://cephilab.tail6bc98a.ts.net/",
        "http://example.invalid/",
      ]) {
        await assert.rejects(tab.goto(url, { timeout: 10_000 }), /ERR_NAME_NOT_RESOLVED/, url);
      }
    } finally {
      await launched.close();
    }
    const before = site.requests.length;
    const id = await run.start(
      site.address("away", { status: 302, headers: { Location: `http://127.0.0.1:${site.port}/inside` } }),
    );
    await run.reaches(id, "needs_you", "check_blocked");
    assert.ok(!site.requests.slice(before).some((request) => request.url.includes("/inside")));
    await run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
  });

  it("ac10: a machine named only in digits still passes its own wall check", async () => {
    // 12 decimal digits, as a container's name can be: as an address it is not a valid one.
    assert.equal((await browserWall(HOSTS, SCREEN, "123456789012")).problem, null);
    const open = { ...HOSTS, allowed: ["*"], map: {} };
    assert.equal((await browserWall(open, SCREEN, "123456789012")).problem, "walls");
  });

  it("ac10: a missing wall is found, and the worker then refuses to fill", async () => {
    assert.deepEqual((await browserWall(HOSTS, SCREEN, "localhost")).problem, null);
    const open = { ...HOSTS, allowed: ["*"], map: {} };
    assert.equal(resolverRules(open), "MAP * ^NOTFOUND, EXCLUDE *");
    assert.equal((await browserWall(open, SCREEN, "localhost")).problem, "walls");
    assert.equal(await dropped("127.0.0.1", 1), false, "a refusal means the packet arrived");
    assert.equal(await dropped("127.0.0.1", site.port), false);
    assert.equal(gatewayIn("Iface\tDestination\tGateway\neth0\t00000000\t010011AC\t0003"), "172.17.0.1");
    const walled = await startWorker({ check: async () => ({ browser: "test", problem: "walls" }) });
    try {
      const answer = await walled.call("POST", "/fills", { url: site.address("basic", page()) });
      assert.deepEqual([answer.status, answer.body], [503, { error: "not_ready" }]);
      assert.deepEqual((await walled.call("GET", "/health")).body, {
        version: "1",
        browser: "test",
        ready: false,
        problem: "walls",
      });
    } finally {
      await walled.close();
    }
  });
});
