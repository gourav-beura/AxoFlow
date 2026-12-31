// A fixture server on loopback and a worker that may reach only it. Every page here is made by hand and every value is
// invented: no test contacts another host.

import { createServer } from "node:http";

import { TIMINGS } from "../src/fill.ts";
import { createWorker } from "../src/server.ts";

export const TOKEN = "worker-test-token-0123456789abcdef";

/** A machine with no X server sets this; the check's container and CI use a virtual screen. */
export const SCREEN = process.env.AXOFLOW_TEST_HEADLESS === "1" ? "headless" : "virtual";

export const HOSTS = {
  scheme: "http:",
  form: ["form.test"],
  allowed: ["form.test", "captcha.test"],
  captcha: ["captcha.test"],
  post: [{ host: "captcha.test", path: "/recaptcha/" }],
  checks: ["*.captcha-delivery.test"],
  send: ["form.test"],
  map: { "form.test": "127.0.0.1", "captcha.test": "127.0.0.1" },
};

/** As `HOSTS`, with the two narrow rules, for a form that searches for a place and uploads a file. */
export const FORM_HOSTS = {
  ...HOSTS,
  read: [{ host: "geo.test", path: "/v1/autocomplete" }],
  upload: { host: "upload.test", path: "/", max: 1 },
  map: { ...HOSTS.map, "geo.test": "127.0.0.1", "upload.test": "127.0.0.1" },
};

export const FAST = {
  ...TIMINGS,
  typeDelay: 5,
  readBack: 60,
  settle: 300,
  settleLimit: 4000,
  openLimit: 20_000,
  actionLimit: 3000,
  captchaEvery: 100,
  closeAfterDone: 60_000,
  streamIdle: 800,
  frameWait: 2000,
  menuWait: 500,
  searchWait: 1000,
  uploadLimit: 5000,
  lease: 3000,
  hold: 60_000,
  idle: 60_000,
  clickLift: 2000,
};

const FIELDS = `
  <label for="first_name">First Name*</label><input id="first_name" required>
  <label for="last_name">Last Name*</label><input id="last_name">
  <label for="email">Email*</label><input id="email" type="email">
  <label for="country">Country*</label><input id="country" role="combobox">
  <label for="phone">Phone*</label><input id="phone" type="tel">
  <label for="resume">Resume/CV*</label><input id="resume" type="file" style="position:absolute;width:1px;height:1px;opacity:0">
  <label for="question_1">LinkedIn Profile</label><input id="question_1">
  <label for="question_2">Why us?</label><textarea id="question_2"></textarea>
  <label style="display:none">Trap<input id="trap"></label>
  <input type="hidden" name="token" value="x">`;

export const page = (extra = "", fields = FIELDS) => `<!doctype html><meta charset="utf-8"><title>Apply</title>
<form id="application" method="post" action="/apply">${fields}<button type="submit">Submit application</button></form>
${extra}`;

/** A CAPTCHA frame's page reports any event in it, so a test sees that nothing was sent to it. */
const CHALLENGE = `<!doctype html><title>Check</title><input id="answer">
<script>for (const name of ["mousedown","click","keydown","input","focusin"])
  addEventListener(name, () => new Image().src = "/touched?" + name, true);</script>`;

export const captchaFrame = (port, style = "", query = "") =>
  `<iframe src="http://captcha.test:${port}/challenge${query}" style="width:300px;height:80px;border:0;${style}"></iframe>`;

export async function fixtures() {
  const requests = [];
  const pages = new Map();
  const server = createServer(async (request, response) => {
    const parts = [];
    for await (const part of request) parts.push(part);
    const url = new URL(request.url, `http://${request.headers.host}`);
    requests.push({ method: request.method, url: url.href, body: Buffer.concat(parts).toString() });
    response.setHeader("Access-Control-Allow-Origin", "*");
    // The stand-ins for the location search and the file store.
    if (url.hostname === "geo.test") {
      response.setHeader("Content-Type", "application/json");
      return void response.end(JSON.stringify(["Chicago, Illinois, United States", "Chicago Heights, Illinois, United States", "Chicago, Cundinamarca, Colombia"]));
    }
    if (url.hostname === "upload.test") return void response.end("stored");
    // A full-page layer with nothing in it.
    if (url.pathname === "/challenge" && url.searchParams.has("empty")) return void response.end("<!doctype html><title></title>");
    if (url.pathname === "/challenge") return void response.end(CHALLENGE);
    if (url.pathname === "/apply" && request.method === "POST") {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      return void response.end("<!doctype html><title>Thanks</title><h1>Thank you for applying</h1>");
    }
    if (url.pathname === "/code" && request.method === "POST") {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      return void response.end("<!doctype html><title>Code</title><label for=\"code\">Verification code</label><input id=\"code\">");
    }
    if (url.pathname === "/captcha" && request.method === "POST") {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      return void response.end(`<!doctype html><title>Check</title>${captchaFrame(server.address().port)}`);
    }
    if (url.pathname === "/embed/job_board") return void response.end("<!doctype html><title>Jobs</title>Open roles");
    const entry = pages.get(url.searchParams.get("for"));
    if (url.pathname !== "/embed/job_app" || entry === undefined) {
      response.statusCode = 404;
      return void response.end("none");
    }
    const served = typeof entry === "function" ? entry(server.address().port) : entry;
    if (typeof served === "string") {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      return void response.end(served);
    }
    response.writeHead(served.status, served.headers).end(served.body ?? "");
  });
  // A WebSocket that reaches the server is recorded like any other request, and refused.
  server.on("upgrade", (request, socket) => {
    requests.push({ method: "UPGRADE", url: `http://${request.headers.host}${request.url}`, body: "" });
    socket.destroy();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address();
  return {
    port,
    requests,
    address(name, body) {
      pages.set(name, body);
      return `http://form.test:${port}/embed/job_app?for=${name}&token=1`;
    },
    set(name, body) {
      pages.set(name, body);
    },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

export async function until(check, what = "it", limit = 30_000) {
  const end = Date.now() + limit;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 40));
  }
}

export async function startWorker(options = {}) {
  const worker = createWorker({
    token: TOKEN,
    setup: { hosts: options.hosts ?? HOSTS, screen: SCREEN, timings: { ...FAST, ...options.timings }, args: options.args },
    check: options.check ?? (async () => ({ browser: "test", problem: null })),
  });
  await worker.check();
  await new Promise((done) => worker.server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${worker.server.address().port}`;
  const call = async (method, path, body, token = TOKEN) => {
    const response = await fetch(base + path, {
      method,
      headers: { Authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const type = response.headers.get("content-type") ?? "";
    return {
      status: response.status,
      frame: response.headers.get("axoflow-frame"),
      body: type.startsWith("image/") ? new Uint8Array(await response.arrayBuffer()) : await response.text().then((t) => (t ? JSON.parse(t) : null)),
    };
  };
  const report = async (id) => (await call("GET", `/fills/${id}`)).body;
  return {
    worker,
    call,
    report,
    async start(url) {
      const answer = await call("POST", "/fills", { url });
      if (answer.status !== 201) throw new Error(`start answered ${answer.status}`);
      return answer.body.id;
    },
    reaches: (id, state, reason = null) =>
      until(async () => {
        const now = await report(id);
        return now.state === state && now.reason === reason ? now : null;
      }, `${state} ${reason ?? ""}: ${id}`),
    /** The browser page of a fill, which only a test reads. */
    page: (id) => worker.fills.get(id).page,
    boxes: (id) =>
      worker.fills.get(id).page.evaluate(() =>
        Object.fromEntries([...document.querySelectorAll("input[id], textarea[id]")].filter((box) => box.type !== "file").map((box) => [box.id, box.value])),
      ),
    close: () => worker.close(),
  };
}

export const PERSON = {
  first_name: "Zoë",
  last_name: "Müller-Ñan",
  email: "zoe@example.com",
  phone: "5550100199",
  question_1: "https://linkedin.com/in/zoe-example",
};

/** A plan as the backend makes it: the person's values by control ID, and the rest left. */
export function planFor(report, person = PERSON) {
  const values = [];
  const left = [];
  for (const field of report.fields) {
    const value = person[field.domId];
    if (value === undefined) left.push({ key: field.key, note: field.kind === "file" ? "file" : field.kind === "choice" ? "choice" : "question" });
    else values.push({ key: field.key, value, compare: field.domId === "phone" ? "digits" : "exact" });
  }
  return { formVersion: report.formVersion, values, left };
}

/** Starts a fill, waits for its form and sends the plan. */
export async function planned(run, url, person = PERSON) {
  const id = await run.start(url);
  const report = await until(async () => {
    const now = await run.report(id);
    return now.formVersion > 0 || now.state === "ended" ? now : null;
  }, "the form");
  const answer = await run.call("PUT", `/fills/${id}/plan`, planFor(report, person));
  if (answer.status !== 204) throw new Error(`the plan answered ${answer.status} in ${report.state}`);
  return id;
}

export const statusOf = (report, domId) => report.fields.find((field) => field.domId === domId)?.status;
