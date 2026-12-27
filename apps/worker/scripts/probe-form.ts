// The probe of docs/adr/0062-live-filling.md's next step: which requests a form tries when a file is attached and when a
// city is typed. It opens one form with the worker's own launch, guard and request checks, attaches an invented PDF and
// types a city. It clicks nothing and presses no Enter. It records no query, header or body.
//
// Run: node scripts/probe-form.ts <form address>. It loads the address once.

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

export type Step = "load" | "attach" | "type location";

export interface Seen {
  step: Step;
  method: string;
  scheme: string;
  host: string;
  path: string;
  type: string;
  aborted: boolean;
}

export interface Result {
  requests: Seen[];
  observed: Record<string, string | number | boolean>;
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
  blocked(): Promise<boolean>;
}

const CITY = "Chicago";
const FILE = "probe-invented.pdf";

/** One page that says it is invented. */
function pdf(): Buffer {
  const text = "BT /F1 18 Tf 72 720 Td (Invented test document. No real person.) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${String(text.length)} >>\nstream\n${text}\nendstream`,
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, at) => {
    const offset = body.length;
    body += `${String(at + 1)} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const table = offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  const size = String(objects.length + 1);
  body += `xref\n0 ${size}\n0000000000 65535 f \n${table}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${String(body.indexOf("xref\n0 "))}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

/** The address without its query and fragment. A `data:` or `blob:` address is content, so none of it is kept. */
function place(url: string): { scheme: string; host: string; path: string } {
  const parsed = new URL(url);
  const scheme = parsed.protocol.slice(0, -1);
  const content = scheme === "data" || scheme === "blob";
  return { scheme, host: content ? "" : parsed.hostname, path: content ? "(content)" : parsed.pathname };
}

export async function probe(url: string, hosts: Hosts, screen: Screen, wait = 20_000): Promise<Result> {
  if (!isFormAddress(hosts, url)) throw new Error("not a form address the worker would open");
  const requests: Seen[] = [];
  const observed: Result["observed"] = {};
  const open = new Map<Request, Seen>();
  let step: Step = "load";
  let last = Date.now();

  const fill = new Fill("probe", url, { hosts, screen, timings: TIMINGS });
  const inside = fill as unknown as Inside;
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
      const seen = { step, method: request.method(), ...place(request.url()), type: request.resourceType(), aborted: false };
      requests.push(seen);
      open.set(request, seen);
      last = Date.now();
    });
    context.on("requestfailed", (request) => {
      const seen = open.get(request);
      if (seen !== undefined) seen.aborted = true;
    });
    // The newest route wins. It does what the fill's own does, and records.
    await context.routeWebSocket(/.*/, async (socket) => {
      requests.push({ step, method: "GET", ...place(socket.url()), type: "websocket", aborted: true });
      await socket.close();
    });
    // The fill tries an address up to three times. The probe loads it once.
    const goto = page.goto.bind(page);
    let loads = 0;
    page.goto = (address, options) => {
      loads += 1;
      return loads > 1 ? Promise.reject(new Error("loaded once already")) : goto(address, options);
    };

    await inside.load();
    observed["state after load"] = inside.reason === null ? inside.state : `${inside.state} (${inside.reason})`;
    observed["fields read"] = inside.fields.length;
    const captcha = await inside.blocked();
    observed["visible unsolved CAPTCHA after load"] = captcha;
    observed["CAPTCHA frames in the page"] = page.frames().filter((frame) => isCaptchaUrl(hosts, frame.url())).length;

    const file =
      inside.fields.find((field) => field.kind === "file" && field.domId === "resume") ??
      inside.fields.find((field) => field.kind === "file" && /resume|résumé|\bcv\b/i.test(field.label));
    const location =
      inside.fields.find((field) => field.domId === "candidate-location") ??
      inside.fields.find((field) => field.kind === "choice" && /^(location|city)\b/i.test(field.label));
    observed["résumé file box"] = file !== undefined;
    observed["location box"] = location !== undefined;
    // As the worker does, nothing is put into a page that shows a CAPTCHA or is not a form.
    if (captcha || inside.state !== "opening") return { requests, observed };
    await quiet(5000);

    const box = (field: Field) =>
      page.locator(field.domId === null ? `[data-axo-key="${field.key}"]` : `[id="${field.domId.replace(/["\\]/g, "\\$&")}"]`);

    if (file !== undefined) {
      step = "attach";
      try {
        await box(file).setInputFiles({ name: FILE, mimeType: "application/pdf", buffer: pdf() }, { timeout: 10_000 });
        observed["file attached"] = true;
        await quiet(wait / 2);
        observed["file name shown on the page after attaching"] = await page.getByText(FILE).count().then((count) => count > 0);
      } catch {
        observed["file attached"] = false;
      }
    }

    if (location !== undefined) {
      step = "type location";
      try {
        await box(location).pressSequentially(CITY, { delay: 150, timeout: 10_000 });
        observed["city typed"] = true;
        await quiet(wait / 2);
        observed["options shown after typing"] = await page.getByRole("option").count();
        observed["options that name the city"] = await page.getByRole("option").filter({ hasText: CITY }).count();
      } catch {
        observed["city typed"] = false;
      }
    }
    observed["visible unsolved CAPTCHA at the end"] = await inside.blocked();
    return { requests, observed };
  } finally {
    await fill.end("stopped");
  }
}

/** One line for each different request of a step, with how often it was seen. */
export function lines(requests: readonly Seen[], step: Step): string[] {
  const counts = new Map<string, number>();
  for (const seen of requests) {
    if (seen.step !== step) continue;
    const line = `${seen.method} ${seen.scheme} ${seen.host || "-"} ${seen.path} ${seen.type} ${seen.aborted ? "ABORTED" : "sent"}`;
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  return [...counts].map(([line, count]) => (count === 1 ? line : `${line} x${String(count)}`));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const address = process.argv[2];
  if (address === undefined) throw new Error("give the form address");
  const wall = await browserWall(REAL_HOSTS, "virtual");
  if (wall.problem !== null) throw new Error(`the browser's wall is not up: ${wall.problem}`);
  const { requests, observed } = await probe(address, REAL_HOSTS, "virtual");
  console.log(JSON.stringify({ browser: wall.browser, observed }, null, 2));
  for (const step of ["load", "attach", "type location"] as const) {
    console.log(`\n## ${step}\n${lines(requests, step).join("\n")}`);
  }
}
