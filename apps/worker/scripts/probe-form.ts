// The probe of one real form: which requests it tries while it loads, while a city is typed and while a school is typed,
// and which options it then shows. It opens one form with the worker's own launch, guard and request checks. It clicks
// nothing, presses no Enter and attaches nothing. It records no query, header or body.
//
// Run: node scripts/probe-form.ts <form address> [<host> <path>]. It loads the address once. The host and path are one
// more GET to let through, in this run only.

import type { BrowserContext, Page, Request } from "playwright-core";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import { launch } from "../src/browser.ts";
import type { Launched, Screen } from "../src/browser.ts";
import { Fill, TIMINGS } from "../src/fill.ts";
import { isCaptchaUrl, isFormAddress, REAL_HOSTS } from "../src/hosts.ts";
import type { Hosts } from "../src/hosts.ts";
import type { Field } from "../src/types.ts";
import { browserWall } from "../src/walls.ts";

export type Step = "load" | "type location" | "type school";

export interface Seen {
  step: Step;
  method: string;
  scheme: string;
  host: string;
  path: string;
  type: string;
  status: number | null;
  aborted: boolean;
  /** From the start of the step to the request, and from the request to its answer's status. */
  at: number;
  took: number | null;
}

export interface Result {
  requests: Seen[];
  observed: Record<string, string | number | boolean | string[]>;
}

/** The parts of a fill that its own `start` uses, taken one at a time so that the recording is on before the page opens. */
interface Inside {
  launched: Launched | null;
  context: BrowserContext | null;
  page: Page | null;
  fields: Field[];
  state: string;
  reason: string | null;
  prepare(browser: Launched["browser"]): Promise<void>;
  load(): Promise<void>;
  readMenus(): Promise<void>;
  blocked(): Promise<boolean>;
}

const CITY = "Chicago";
const SCHOOL = "University of Michigan";

/** The address without its query and fragment. A `data:` or `blob:` address is content, so none of it is kept. */
function place(url: string): { scheme: string; host: string; path: string } {
  const parsed = new URL(url);
  const scheme = parsed.protocol.slice(0, -1);
  const content = scheme === "data" || scheme === "blob";
  return { scheme, host: content ? "" : parsed.hostname, path: content ? "(content)" : parsed.pathname };
}

/** The options the page shows now: all of them, and those of the list that the box names, which the worker reads. */
function shownOptions(box: Element): { all: string[]; named: number; expanded: boolean } {
  const words = (option: Element) => option.textContent.replace(/\s+/g, " ").trim().slice(0, 200);
  const names = (box.getAttribute("aria-controls") ?? box.getAttribute("aria-owns") ?? "").split(/\s+/);
  const lists = names.map((id) => document.getElementById(id)).filter((list) => list !== null);
  return {
    all: [...document.querySelectorAll("[role=option]")].filter((option) => option.getClientRects().length > 0).map(words),
    named: lists.reduce((count, list) => count + list.querySelectorAll("[role=option]").length, 0),
    expanded: box.getAttribute("aria-expanded") === "true",
  };
}

export async function probe(url: string, hosts: Hosts, screen: Screen, wait = 20_000): Promise<Result> {
  if (!isFormAddress(hosts, url)) throw new Error("not a form address the worker would open");
  const requests: Seen[] = [];
  const observed: Result["observed"] = {};
  const open = new Map<Request, Seen>();
  let step: Step = "load";
  let began = Date.now();
  let last = Date.now();

  const fill = new Fill("probe", url, { hosts, screen, timings: TIMINGS });
  const inside = fill as unknown as Inside;
  // The worker opens every menu with a click to read its options. The probe clicks nothing.
  inside.readMenus = () => Promise.resolve();
  const note = (method: string, address: string, type: string): Seen => {
    const at = Date.now() - began;
    const seen = { step, method, ...place(address), type, status: null, aborted: false, at, took: null };
    requests.push(seen);
    last = Date.now();
    return seen;
  };
  const answered = (seen: Seen, status: number) => {
    seen.status = status;
    seen.took = Date.now() - began - seen.at;
  };
  /** Waits at least `least`, and then until no request has started for 5 seconds, for no longer than `wait`. */
  const quiet = async (least: number) => {
    const started = Date.now();
    while (Date.now() - started < wait) {
      await sleep(200);
      if (Date.now() - started >= least && Date.now() - last >= Math.min(5000, least)) return;
    }
  };

  try {
    inside.launched = await launch(hosts, screen);
    await inside.prepare(inside.launched.browser);
    const { context, page } = inside;
    if (context === null || page === null) throw new Error("no page");
    context.on("request", (request) => {
      open.set(request, note(request.method(), request.url(), request.resourceType()));
    });
    context.on("response", (response) => {
      const seen = open.get(response.request());
      if (seen !== undefined) answered(seen, response.status());
    });
    context.on("requestfailed", (request) => {
      const seen = open.get(request);
      if (seen !== undefined) seen.aborted = true;
    });
    // Playwright reports no preflight, so the browser's own record of the page is read for them. It only listens.
    const network = await context.newCDPSession(page);
    const preflights = new Map<string, Seen>();
    network.on("Network.requestWillBeSent", (event) => {
      if (event.request.method !== "OPTIONS") return;
      preflights.set(event.requestId, note("OPTIONS", event.request.url, "preflight"));
    });
    network.on("Network.responseReceived", (event) => {
      const seen = preflights.get(event.requestId);
      if (seen !== undefined) answered(seen, event.response.status);
    });
    network.on("Network.loadingFailed", (event) => {
      const seen = preflights.get(event.requestId);
      if (seen !== undefined) seen.aborted = true;
    });
    await network.send("Network.enable");
    // The newest route wins. It does what the fill's own does, and records.
    await context.routeWebSocket(/.*/, async (socket) => {
      note("GET", socket.url(), "websocket").aborted = true;
      await socket.close();
    });
    // The fill tries an address up to three times. The probe loads it once.
    const goto = page.goto.bind(page);
    let loads = 0;
    page.goto = (address, options) => {
      loads += 1;
      return loads > 1 ? Promise.reject(new Error("loaded once already")) : goto(address, options);
    };

    began = Date.now();
    await inside.load();
    observed["state after load"] = inside.reason === null ? inside.state : `${inside.state} (${inside.reason})`;
    observed["fields read"] = inside.fields.length;
    const captcha = await inside.blocked();
    observed["visible unsolved CAPTCHA after load"] = captcha;
    observed["CAPTCHA frames in the page"] = page.frames().filter((frame) => isCaptchaUrl(hosts, frame.url())).length;

    const location =
      inside.fields.find((field) => field.domId === "candidate-location") ??
      inside.fields.find((field) => field.kind === "choice" && /^(location|city)\b/i.test(field.label));
    const school =
      inside.fields.find((field) => /^school--/.test(field.domId ?? "")) ??
      inside.fields.find((field) => /^school\b/i.test(field.label));
    observed["location box"] = location !== undefined;
    observed["school box"] = school !== undefined;
    // As the worker does, nothing is put into a page that shows a CAPTCHA or is not a form.
    if (captcha || inside.state !== "opening") return { requests, observed };
    await quiet(5000);

    const type = async (name: "location" | "school", field: Field, text: string) => {
      const box = page.locator(
        field.domId === null ? `[data-axo-key="${field.key}"]` : `[id="${field.domId.replace(/["\\]/g, "\\$&")}"]`,
      );
      step = `type ${name}`;
      began = Date.now();
      try {
        observed[`${name}: box is a combobox`] = await box.evaluate((element) => element.matches("[role=combobox]"));
        observed[`${name}: box empty before typing`] = (await box.inputValue({ timeout: 10_000 })) === "";
        observed[`${name}: options shown before typing`] = (await box.evaluate(shownOptions)).all.length;
        // One character at a time, as the worker types. Typing focuses the box and clicks nothing.
        for (const character of text) {
          await box.pressSequentially(character, { timeout: 10_000 });
          await sleep(TIMINGS.typeDelay);
        }
        observed[`${name}: typed`] = true;
        observed[`${name}: box holds the typed text`] = (await box.inputValue()) === text;
        const typed = Date.now();
        let shown = await box.evaluate(shownOptions);
        let first: number | null = null;
        let changed = 0;
        while (Date.now() - typed < wait / 2) {
          if (first === null && shown.all.length > 0) first = Date.now() - typed;
          await sleep(100);
          const now = await box.evaluate(shownOptions);
          if (JSON.stringify(now.all) !== JSON.stringify(shown.all)) changed = Date.now() - typed;
          if (first === null && now.all.length > 0) first = Date.now() - typed;
          shown = now;
        }
        observed[`${name}: ms from the last character to the first option`] = first ?? "no option appeared";
        observed[`${name}: ms from the last character to the last change of the options`] = changed;
        observed[`${name}: menu says it is open`] = shown.expanded;
        observed[`${name}: options in the list the box names`] = shown.named;
        observed[`${name}: options shown`] = shown.all.length;
        observed[`${name}: option texts`] = shown.all.slice(0, 50);
        await box.blur();
      } catch {
        observed[`${name}: typed`] = false;
      }
    };
    if (location !== undefined) await type("location", location, CITY);
    if (school !== undefined && !(await inside.blocked())) await type("school", school, SCHOOL);
    observed["visible unsolved CAPTCHA at the end"] = await inside.blocked();
    return { requests, observed };
  } finally {
    await fill.end("stopped");
  }
}

/** One line for each request of a step, in order. Repeats of one kind of request are kept, with their own times. */
export function lines(requests: readonly Seen[], step: Step): string[] {
  return requests
    .filter((seen) => seen.step === step)
    .map((seen) => {
      const end = seen.aborted ? "ABORTED" : "sent";
      const status = seen.status === null ? "no status" : `${String(seen.status)} after ${String(seen.took)} ms`;
      return `${seen.method} ${seen.scheme} ${seen.host || "-"} ${seen.path} ${seen.type} ${end}, ${status}, at ${String(seen.at)} ms`;
    });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [address, host, path] = process.argv.slice(2);
  if (address === undefined) throw new Error("give the form address");
  if ((host === undefined) !== (path === undefined)) throw new Error("give the host and the path together");
  const hosts: Hosts =
    host === undefined || path === undefined
      ? REAL_HOSTS
      : { ...REAL_HOSTS, read: [...(REAL_HOSTS.read ?? []), { host, path }] };
  const wall = await browserWall(hosts, "virtual");
  if (wall.problem !== null) throw new Error(`the browser's wall is not up: ${wall.problem}`);
  const { requests, observed } = await probe(address, hosts, "virtual");
  console.log(JSON.stringify({ browser: wall.browser, observed }, null, 2));
  for (const step of ["load", "type location", "type school"] as const) {
    console.log(`\n## ${step}\n${lines(requests, step).join("\n")}`);
  }
}
