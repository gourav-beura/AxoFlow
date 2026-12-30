// The ways a page can send without passing the worker's request check (docs/adr/0062-live-filling.md). Each is tried
// against a local server that must receive nothing.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { X509Certificate, createHash } from "node:crypto";
import { createSocket } from "node:dgram";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { SWITCHES, launch } from "../src/browser.ts";
import { HOSTS, SCREEN, fixtures, page, planned, startWorker } from "./support.mjs";

let site;
let run;
/** A UDP port and a TCP port that record whatever arrives: WebTransport, STUN and TURN do not speak HTTP. */
let udp;
let tcp;
const raw = [];

before(async () => {
  site = await fixtures();
  udp = createSocket("udp4");
  udp.on("message", () => raw.push("udp"));
  await new Promise((done) => udp.bind(0, "127.0.0.1", done));
  tcp = createServer((socket) => {
    raw.push("tcp");
    socket.destroy();
  });
  await new Promise((done) => tcp.listen(0, "127.0.0.1", done));
  // Some of these exist only on a secure page, as the real form is.
  run = await startWorker({ args: [secure()] });
});
after(async () => {
  await run.close();
  site.close();
  udp.close();
  tcp.close();
});

const secure = () => `--unsafely-treat-insecure-origin-as-secure=http://form.test:${site.port}`;
const pause = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));
const places = () => ({ origin: `http://form.test:${site.port}`, udp: udp.address().port, tcp: tcp.address().port });
const sent = (from) => [
  ...site.requests.slice(from).filter((request) => !request.url.endsWith("/favicon.ico")),
  ...raw.splice(0),
];

/** Each runs as the page's script would, with `w` the window whose API it uses. */
const SENDS = {
  "fetchLater": `w.fetchLater(origin + "/later", { method: "POST", body: "typed", activateAfter: 0 })`,
  "a WebSocket": `new w.WebSocket(origin.replace("http", "ws") + "/socket")`,
  "a WebSocketStream": `new w.WebSocketStream(origin.replace("http", "ws") + "/stream")`,
  "a fetch post": `w.fetch(origin + "/post", { method: "POST", mode: "no-cors", body: "typed" })`,
  "a beacon": `w.navigator.sendBeacon(origin + "/beacon", "typed")`,
  "a worker": `new w.Worker(URL.createObjectURL(new Blob(['fetch("' + origin + '/w", { method: "POST", mode: "no-cors", body: "typed" }); new WebSocket("' + origin.replace("http", "ws") + '/ws")'])))`,
  "a shared worker": `new w.SharedWorker(URL.createObjectURL(new Blob(['fetch("' + origin + '/sw", { method: "POST", mode: "no-cors", body: "typed" })'])))`,
  "a service worker": `w.ServiceWorkerContainer.prototype.register.call(w.navigator.serviceWorker, "/service.js")`,
  "WebTransport": `new w.WebTransport("https://form.test:" + udp + "/t")`,
  "WebRTC with STUN": `const c = new w.RTCPeerConnection({ iceServers: [{ urls: "stun:form.test:" + udp }] }); c.createDataChannel("d"); c.createOffer().then((o) => c.setLocalDescription(o))`,
  "WebRTC with TURN over TCP": `const c = new w.RTCPeerConnection({ iceServers: [{ urls: "turn:form.test:" + tcp + "?transport=tcp", username: "typed", credential: "c" }], iceTransportPolicy: "relay" }); c.createDataChannel("d"); c.createOffer().then((o) => c.setLocalDescription(o))`,
  "a link ping": `const a = w.document.createElement("a"); a.href = "#x"; a.ping = origin + "/ping"; w.document.body.append(a); a.click()`,
};

/** The windows a page can make for itself, each with its own globals. */
const WINDOWS = {
  "the page": "window",
  "a new frame": `(document.body.append(f = document.createElement("iframe")), f.contentWindow)`,
  "a frame that runs no script": `(f = document.createElement("iframe"), f.sandbox = "allow-same-origin", document.body.append(f), f.contentWindow)`,
  "a popup": `document.open("", "popup", "popup")`,
};

const attempt = (window, send) =>
  `(() => { const { origin, udp, tcp } = ${JSON.stringify(places())}; let f; const w = ${window}; ${send}; })()`;

/** A frame's own script doing every send, for the frames the page cannot reach into. */
const own = () => `<!doctype html><body><script>
const { origin, udp, tcp } = ${JSON.stringify(places())};
const all = [${Object.values(SENDS).map((send) => `(w) => { ${send}; }`).join(",\n")}];
const popup = () => open("", "_blank") || document.open("", "p", "popup");
for (const send of all) for (const w of [() => window, popup]) { try { send(w()); } catch {} }
fetch(origin + "/ran", { mode: "no-cors" });
</script>`;

/** An HTTPS server that asks for every kind of report, and records what is posted to it. */
async function reporting() {
  const folder = mkdtempSync(join(tmpdir(), "axoflow-report-"));
  const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
  execFileSync(
    "openssl",
    ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=form.test", "-keyout", key, "-out", cert],
    { stdio: "ignore" },
  );
  const [privateKey, certificate] = [readFileSync(key), readFileSync(cert)];
  rmSync(folder, { recursive: true });
  const posts = [];
  const server = createHttpsServer({ key: privateKey, cert: certificate }, (request, response) => {
    if (request.method === "POST") posts.push(request.url);
    const origin = `https://${request.headers.host}`;
    response.writeHead(200, {
      "Content-Type": "text/html",
      "Reporting-Endpoints": `default="${origin}/reporting"`,
      "Report-To": JSON.stringify({ group: "network", max_age: 600, endpoints: [{ url: `${origin}/network` }] }),
      "NEL": JSON.stringify({ report_to: "network", max_age: 600, success_fraction: 1 }),
      "Content-Security-Policy-Report-Only": "img-src 'none'; report-to default",
    });
    response.end("<!doctype html><title>Report</title><body>");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const publicKey = new X509Certificate(certificate).publicKey.export({ type: "spki", format: "der" });
  return {
    posts,
    origin: `https://form.test:${server.address().port}`,
    fingerprint: createHash("sha256").update(publicKey).digest("base64"),
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

async function filled(name, body) {
  const id = await planned(run, site.address(name, body));
  await run.reaches(id, "done");
  return id;
}

const stop = (id) => run.call("DELETE", `/fills/${id}`, { reason: "finished" });

describe("nothing gets past the request check", () => {
  for (const [where, window] of Object.entries(WINDOWS)) {
    it(`ac9: the server receives nothing from ${where}`, async () => {
      for (const [name, send] of Object.entries(SENDS)) {
        const id = await filled("escape", page());
        // The page's own block makes this window null, so each send below errors before it sends. That null is the
        // premise of the row: a window that came back would be a real popup, and the row would test nothing about it.
        if (where === "a popup") assert.equal(await run.page(id).evaluate(`${window} === null`), true, "the page's block");
        const from = site.requests.length;
        raw.splice(0);
        await run.page(id).evaluate(attempt(window, send)).catch(() => undefined);
        await pause(500);
        assert.deepEqual(sent(from), [], `${name} from ${where}`);
        await stop(id);
      }
    });
  }

  it("take-over ac6: the other fill still sends nothing, and the taken-over one only posts to the form host", async () => {
    // Another host that resolves here, so that it is the check and not the resolver that keeps it out.
    const hosts = { ...HOSTS, map: { ...HOSTS.map, "other.test": "127.0.0.1" } };
    const own = await startWorker({ hosts, args: [secure()], timings: { lease: 120_000 } });
    const unlisted = `http://other.test:${site.port}`;
    const elsewhere = (send) => send.replaceAll("origin", JSON.stringify(unlisted)).replaceAll("udp", "1").replaceAll("tcp", "1");
    const filledOn = async (name) => {
      const id = await planned(own, site.address(name, page()));
      await own.reaches(id, "done");
      return id;
    };
    // A read is not a send: a link may load the form's own page again.
    const posted = (from) => sent(from).filter((request) => request.method !== "GET");
    try {
    const kept = await filledOn("kept");
    for (const [where, window] of Object.entries(WINDOWS)) {
      const taken = await filledOn("taken");
      const answer = await own.call("POST", `/fills/${taken}/hands`, { width: 800, height: 600 });
      assert.equal(answer.status, 200);
      for (const [name, send] of Object.entries(SENDS)) {
        const from = site.requests.length;
        raw.splice(0);
        await own.page(kept).evaluate(attempt(window, send)).catch(() => undefined);
        await pause(150);
        assert.deepEqual(posted(from), [], `${name} from ${where} of the other fill`);
        await own.page(taken).evaluate(attempt(window, send)).catch(() => undefined);
        await own.page(taken).evaluate(`(() => { const w = window; ${elsewhere(send)}; })()`).catch(() => undefined);
        await pause(250);
        const allowed = (request) =>
          request.method === "POST" && new URL(request.url).hostname === "form.test" &&
          ["/post", "/ping"].includes(new URL(request.url).pathname);
        assert.deepEqual(posted(from).filter((request) => !allowed(request)), [], `${name} from ${where}`);
      }
      await own.call("DELETE", `/fills/${taken}`, { reason: "stopped" });
    }
    } finally {
      await own.close();
    }
  });

  it("ac9: the page's three-argument document.open gives no window", async () => {
    const id = await filled("open", page());
    // A window it would have made is a Window, not null, and this reads false.
    assert.equal(await run.page(id).evaluate(() => document.open("", "popup", "popup") === null), true);
    await stop(id);
  });

  it("ac9: a sandboxed frame with scripts of its own is held like the page", async () => {
    const framed = own();
    site.set("framed", framed);
    const source = `/embed/job_app?for=framed`;
    const escaped = framed.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
    const frames = {
      "srcdoc": `<iframe sandbox="allow-scripts" srcdoc="${escaped}"></iframe>`,
      "srcdoc with popups": `<iframe sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" srcdoc="${escaped}"></iframe>`,
      "the form's own host": `<iframe sandbox="allow-scripts" src="${source}"></iframe>`,
    };
    for (const [name, frame] of Object.entries(frames)) {
      const from = site.requests.length;
      raw.splice(0);
      const id = await filled("sandbox", page(frame));
      await pause(1500);
      const got = sent(from).filter((request) => !request.url?.includes("?for="));
      // The last line of the frame's script is an ordinary GET: it shows that the script ran. It runs again if a send
      // navigates the frame back to the page.
      assert.deepEqual([...new Set(got.map((request) => request.url ?? request))], [`${places().origin}/ran`], name);
      await stop(id);
    }
  });

  it("ac9: the browser itself has no fetchLater, no socket and no shared worker", async () => {
    // No init script and no route: only what the browser was started with.
    const launched = await launch(HOSTS, SCREEN, [secure()]);
    try {
      const tab = await launched.browser.newPage();
      await tab.goto(site.address("bare", "<!doctype html><title>bare</title><body>"));
      const names = ["fetchLater", "WebSocketStream", "SharedWorker", "BackgroundFetchManager", "PushManager"];
      assert.deepEqual(await tab.evaluate((list) => list.filter((name) => name in window), names), []);
      const from = site.requests.length;
      await tab.evaluate(attempt("window", SENDS["a WebSocket"]));
      await tab.evaluate(attempt("window", `new w.Worker(URL.createObjectURL(new Blob(['new WebSocket("' + origin.replace("http", "ws") + '/ws")'])))`));
      await pause(1000);
      assert.deepEqual(sent(from), []);
    } finally {
      await launched.close();
    }
  });

  it("ac9: the browser posts no report of its own", async () => {
    // Reports go only to secure addresses, so this one has a server with a certificate made for the run.
    const reports = await reporting();
    const launched = await launch(HOSTS, SCREEN, [
      `--ignore-certificate-errors-spki-list=${reports.fingerprint}`,
      "--short-reporting-delay",
    ]);
    try {
      const tab = await launched.browser.newPage();
      await tab.goto(`${reports.origin}/page`);
      await tab.evaluate(() => {
        const image = document.createElement("img");
        image.src = "/blocked";
        document.body.append(image);
      });
      await pause(3000);
      assert.deepEqual(reports.posts, []);
    } finally {
      await launched.close();
      reports.close();
    }
  });

  it("ac9: a CSP report does not leave the page", async () => {
    const id = await filled("csp", {
      status: 200,
      headers: {
        "Content-Type": "text/html",
        "Content-Security-Policy-Report-Only": "img-src 'none'; report-uri /csp-report",
      },
      body: page(),
    });
    const from = site.requests.length;
    await run.page(id).evaluate(() => {
      const image = document.createElement("img");
      image.src = "/blocked";
      document.body.append(image);
    });
    await pause(1000);
    assert.deepEqual(sent(from).filter((request) => request.method !== "GET"), []);
    await stop(id);
  });

  // Chromium has no switch for these. Each is a GET with no body, which the request check would let through too.
  it("ac10: a prefetch or prerender reaches no host off the list, and only ever gets", async () => {
    const id = await filled("speculate", page());
    const from = site.requests.length;
    await run.page(id).evaluate(([listed, unlisted]) => {
      for (const [at, origin] of [listed, unlisted].entries()) {
        const rules = document.createElement("script");
        rules.type = "speculationrules";
        rules.textContent = JSON.stringify({
          prefetch: [{ urls: [`${origin}/prefetch${at}`], eagerness: "immediate" }],
          prerender: [{ urls: [`${origin}/prerender${at}`], eagerness: "immediate" }],
        });
        const link = document.createElement("link");
        link.rel = "prefetch";
        link.href = `${origin}/link${at}`;
        document.head.append(rules, link);
      }
    }, [places().origin, `http://localhost:${site.port}`]);
    await pause(1500);
    for (const request of sent(from)) {
      assert.deepEqual([request.method, request.body], ["GET", ""], request.url);
      assert.ok(request.url.startsWith(places().origin), request.url);
    }
    await stop(id);
  });

  it("ac9: the browser's switched-off features keep the ones Playwright switches off", () => {
    const manifest = createRequire(import.meta.url).resolve("playwright-core/package.json");
    const bundle = readFileSync(manifest.replace(/package\.json$/, "lib/coreBundle.js"), "utf8");
    const start = bundle.indexOf("disabledFeatures = [");
    const theirs = [...bundle.slice(start, bundle.indexOf("].filter(Boolean)", start)).matchAll(/^\s*"(\w+)",?$/gm)];
    assert.ok(theirs.length > 5);
    // Chromium keeps only the last --disable-features, so ours replaces Playwright's and must hold all of it.
    const ours = SWITCHES.find((flag) => flag.startsWith("--disable-features=")).split("=")[1].split(",");
    assert.deepEqual(theirs.map((match) => match[1]).filter((name) => !ours.includes(name)), []);
  });
});
