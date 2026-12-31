// One fill: one browser, one page, one state. It waits for, reads and changes no other fill. It puts in only the values
// of the plan it is given, never presses Enter, and clicks only through `choose.ts` (docs/adr/0064-fill-the-whole-form.md).
// Once the user takes over, it does nothing in the page any more: it holds the browser, keeps the lift's lease and shows
// the picture (docs/adr/0065-take-over.md). What the user does is forwarded by `hands.ts`, which this file does not know.

import type { Browser, BrowserContext, CDPSession, ElementHandle, Frame, Locator, Page, Request, Route } from "playwright-core";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import { launch } from "./browser.ts";
import type { Launched, Screen } from "./browser.ts";
import { attach, chooseGroup, chooseMenu, chooseSelect, isExactPlace, isName, isPlace, listSearch, menuOptions, pickShown, search } from "./choose.ts";
import type { Outcome } from "./choose.ts";
import { isCaptchaUrl, Lift, listed, parse, requestAllowed, UploadWindow } from "./hosts.ts";
import type { Hosts } from "./hosts.ts";
import { chosenIn, frameCovers, frameEmpty, frameShows, guard, readForm, setGuard, shownFrames, solved } from "./page.ts";
import type { ReadForm } from "./page.ts";
import type { Action, Field, Frame as Picture, Matches, Note, PersonPlan, Plan, Reason, Report, State, Value } from "./types.ts";

export interface Timings {
  typeDelay: number;
  readBack: number;
  settle: number;
  settleLimit: number;
  openLimit: number;
  actionLimit: number;
  captchaEvery: number;
  closeAfterDone: number;
  streamIdle: number;
  frameWait: number;
  /** How long a menu may take to show its options. */
  menuWait: number;
  /** How long a search box may take to show its results, which is longer than a menu's options. */
  searchWait: number;
  uploadLimit: number;
  /** How long one renewal of a take-over lasts. */
  lease: number;
  /** How long a taken-over browser is held while the user is away. The backend ends it sooner. */
  hold: number;
  /** How long a taken-over browser may stand with no input. The backend ends it sooner. */
  idle: number;
  /** How long the agent's click lift may last. Hard limit 30 seconds. */
  clickLift: number;
}

export const TIMINGS: Timings = {
  typeDelay: 40,
  readBack: 300,
  settle: 1000,
  settleLimit: 15_000,
  openLimit: 60_000,
  actionLimit: 10_000,
  captchaEvery: 1000,
  // A finished form is held for the user to take over. The backend ends it after 30 minutes; this is its backstop.
  closeAfterDone: 31 * 60_000,
  streamIdle: 15_000,
  frameWait: 10_000,
  menuWait: 2000,
  searchWait: 5000,
  uploadLimit: 30_000,
  lease: 20_000,
  hold: 31 * 60_000,
  idle: 61 * 60_000,
  clickLift: 30_000,
};

export interface Setup {
  hosts: Hosts;
  screen: Screen;
  timings: Timings;
  /** Extra browser arguments, for a test that needs one. */
  args?: readonly string[];
}

const VIEWPORT = { width: 1280, height: 800 };

/** The note a search that chose nothing leaves on its field, by why it chose nothing. A result that could not be clicked
 * leaves no note: the box is simply left for the person. */
const FAILURE_NOTE: { readonly [failed in "no_match" | "several" | "no_result" | "not_clicked"]: Note | null } = {
  no_match: "no_match",
  several: "several_matches",
  no_result: "no_result_in_time",
  not_clicked: null,
};
/** The note a school search that chose nothing leaves: the school's own reasons, not the city's. */
const SCHOOL_NOTE: { readonly [failed in "no_match" | "several" | "no_result" | "not_clicked"]: Note | null } = {
  no_match: "school",
  several: "school_several",
  no_result: "no_result_in_time",
  not_clicked: null,
};
const CAPTCHA_SIZE = { width: 150, height: 50 };

/** A promise that fails after `limit`: a page that hangs must not hold its fill for ever. */
async function within<T>(limit: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("the page did not answer"));
    }, limit);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The statuses a check is served with. Such a page is shown to the person rather than loaded again. */
const REFUSED = [403, 429];

const digits = (text: string) => text.replace(/\D/g, "");

/** Whether what the box holds is the value. A phone is compared by its digits, because the page may format it. */
export function same(value: Text, held: string): boolean {
  if (value.compare === "exact") return held === value.value || held === oneLine(value.value);
  const wanted = digits(value.value);
  const found = digits(held);
  if (wanted === found) return true;
  const [long, short] = wanted.length >= found.length ? [wanted, found] : [found, wanted];
  return short.length >= 7 && long.endsWith(short);
}

/** A value without line breaks or other control characters, so that typing it never presses Enter or Tab. */
export function oneLine(value: string): string {
  return value.replace(/[\p{Cc}\u2028\u2029]/gu, "");
}

type Text = Extract<Value, { value: string }>;

/** Two readings of a field are of one control when the page gave it the same id. */
const isSame = (one: string | null, other: string | null) => one !== null && one === other;

const quoted = (text: string) => `"${text.replace(/["\\]/g, "\\$&")}"`;

export class Fill {
  readonly id: string;
  private state: State = "opening";
  private reason: Reason | null = null;
  private formVersion = 0;
  private fields: Field[] = [];

  private readonly url: string;
  private readonly setup: Setup;
  private launched: Launched | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private closing: Promise<void> | null = null;
  private released = false;

  private formRead = false;
  private planned = false;
  private queue: Value[] = [];
  /** The last value planned for each field. */
  private readonly values = new Map<string, Value>();
  /** What the worker itself put into each field. */
  private readonly put = new Map<string, string[]>();
  private hold = false;
  private readonly upload: UploadWindow;
  private readonly lift: Lift;
  /** The name of the event that lifts the page's own block on submitting, and sets it again. */
  private readonly toggle = `axo-${randomBytes(16).toString("hex")}`;
  private viewport = { ...VIEWPORT };
  private lapse: ReturnType<typeof setTimeout> | undefined;
  private holding: ReturnType<typeof setTimeout> | undefined;
  private idling: ReturnType<typeof setTimeout> | undefined;
  /** The posts that carry the attached file, and how each ended. */
  private uploads: { request: Request; ended: boolean; failed: boolean }[] = [];
  private typing = false;
  /** A person fill is in the page: take-over is refused until it ends. */
  private personBusy = false;
  /** Ask or the dry-run check holds the form: the agent does not fill. */
  private askHold = false;
  /** The agent's one Submit click has been tried. Never a second click. */
  private clicked = false;
  /** After the click, the person may finish a code or CAPTCHA by hand. */
  private finishing = false;
  private clickTimer: ReturnType<typeof setTimeout> | undefined;
  /** A CAPTCHA stopped a person fill. `planned` is not that interruption. */
  private personInterrupted = false;
  /** The person has shared control. Filling code types and clicks nothing. */
  private sharing = false;
  /** The person's page is renewing shared control. */
  private shareLive = false;
  /** Field keys the person changed or cleared, kept until the browser closes. */
  private readonly personEdits = new Set<string>();
  /** The query Show matches typed into a search box, so Fill these can reuse it. */
  private readonly typedQuery = new Map<string, string>();
  /** Live values at the last accepted take of shared control. */
  private shareSnapshot = new Map<string, string>();
  /** Where the fill was when shared control was taken, so hand-back can continue. */
  private shareFrom: State | null = null;
  private shareLapse: ReturnType<typeof setTimeout> | undefined;
  private shareHolding: ReturnType<typeof setTimeout> | undefined;
  private scripts = 0;
  private turnedAway = 0;
  /** Whether the page asked a known check host for anything. */
  private checkAsked = false;
  private readonly ignored = new Set<Frame>();

  private picture: Picture | null = null;
  private pictures = 0;
  private waiting: (() => void)[] = [];
  private cast: Promise<CDPSession> | null = null;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private watch: ReturnType<typeof setInterval> | undefined;
  private openTimer: ReturnType<typeof setTimeout> | undefined;
  private closeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(id: string, url: string, setup: Setup) {
    this.id = id;
    this.url = url;
    this.setup = setup;
    this.upload = new UploadWindow(setup.hosts, setup.timings.uploadLimit);
    this.lift = new Lift(setup.hosts);
  }

  report(): Report {
    return {
      id: this.id,
      state: this.state,
      reason: this.reason,
      formVersion: this.formVersion,
      fields: this.fields.map((field) => ({ ...field })),
      takeOver: this.lift.taken
        ? { connected: this.lift.active, sends: this.lift.sends, blocked: this.lift.blocked }
        : null,
      formRead: this.formRead,
      share: this.sharing ? { connected: this.shareLive } : null,
      personEdits: [...this.personEdits],
    };
  }

  /** Whether the fill still holds a browser. */
  get open(): boolean {
    return !this.released;
  }

  private isOver(): boolean {
    return this.state === "done" || this.state === "ended";
  }

  private current(): State {
    return this.state;
  }

  private move(state: State, reason: Reason | null = null): boolean {
    if (this.isOver()) return false;
    this.state = state;
    this.reason = reason;
    return true;
  }

  async start(): Promise<void> {
    try {
      this.launched = await launch(this.setup.hosts, this.setup.screen, this.setup.args, this.upload, this.lift);
    } catch {
      await this.end("browser_unavailable");
      return;
    }
    if (this.isOver()) {
      await this.launched.close().catch(() => undefined);
      return;
    }
    try {
      await this.prepare(this.launched.browser);
      await this.load();
    } catch {
      await this.end(this.launched.browser.isConnected() ? "not_open" : "browser_crashed");
    }
  }

  private async prepare(browser: Browser): Promise<void> {
    const context = await browser.newContext({ viewport: VIEWPORT, serviceWorkers: "block", acceptDownloads: false });
    this.context = context;
    context.setDefaultTimeout(this.setup.timings.actionLimit);
    await context.addInitScript(guard, { captcha: this.setup.hosts.captcha, toggle: this.toggle });
    await context.route("**/*", (route) => this.judge(route));
    await context.routeWebSocket(/.*/, (socket) => socket.close());
    const page = await context.newPage();
    this.page = page;
    const session = await context.newCDPSession(page);
    this.upload.mainFrame = (await session.send("Page.getFrameTree")).frameTree.frame.id;
    await session.detach();
    this.watchUploads(page);
    context.on("page", (other) => {
      if (other !== page) void other.close().catch(() => undefined);
    });
    page.on("dialog", (dialog) => void dialog.dismiss().catch(() => undefined));
    page.on("crash", () => void this.end("browser_crashed"));
    page.on("response", (response) => {
      if (this.lift.held) this.lift.answered(response.request().method(), response.url(), response.status());
    });
    // A page that a submit opens starts blocked, as every page does.
    page.on("framenavigated", (frame) => {
      if (this.lift.active) void this.setFrame(frame, true);
    });
    browser.on("disconnected", () => {
      if (this.closing === null) void this.end("browser_crashed");
    });
    const counted = (request: { resourceType(): string }) => {
      if (request.resourceType() === "script") this.scripts += 1;
    };
    page.on("request", counted);
    page.on("requestfinished", counted);
    // A redirect off the list is not routed: it fails to resolve.
    page.on("requestfailed", (request) => {
      if (request.isNavigationRequest() && !requestAllowed(this.setup.hosts, "GET", request.url())) {
        this.turnedAway += 1;
      }
    });
  }

  /** Follows each post that carries the attached file. The upload's window closes when it ends. */
  private watchUploads(page: Page): void {
    page.on("request", (request) => {
      if (request.method() === "POST" && this.upload.holds(request.postDataBuffer())) {
        this.uploads.push({ request, ended: false, failed: false });
      }
    });
    const ended = (request: Request, failed: boolean) => {
      const upload = this.uploads.find((candidate) => candidate.request === request);
      if (upload === undefined) return;
      upload.ended = true;
      upload.failed = failed;
      // A refused post leaves the window open for the one that the rule allows.
      if (!failed) this.upload.close();
    };
    page.on("requestfailed", (request) => {
      ended(request, true);
    });
    page.on("requestfinished", (request) => {
      void request.response().then((response) => {
        ended(request, (response?.status() ?? 500) >= 400);
      });
    });
  }

  /** Every request passes here. After the form is read, the page stays where it is. */
  private async judge(route: Route): Promise<void> {
    const request = route.request();
    const url = request.url();
    const { hosts } = this.setup;
    try {
      const uploading = () =>
        request.method() === "POST" &&
        request.frame() === this.page?.mainFrame() &&
        this.upload.permits("page", request.method(), url, request.postDataBuffer(), this.upload.mainFrame);
      if (
        !requestAllowed(hosts, request.method(), url) &&
        !uploading() &&
        !(this.lift.held && this.lift.permits(request.method(), url))
      ) {
        if (this.lift.held) this.lift.refused(request.method(), url);
        if (listed(parse(url)?.hostname ?? "", hosts.checks)) this.checkAsked = true;
        if (request.isNavigationRequest()) this.turnedAway += 1;
        await route.abort("blockedbyclient");
        return;
      }
      if (request.isNavigationRequest()) {
        // A new window has no frame yet, and is not ours.
        const frame = request.frame();
        const main = this.page?.mainFrame();
        const stays =
          frame.page() !== this.page ||
          (this.formRead &&
            !(this.lift.held && this.lift.navigable(url)) &&
            (frame === main ||
              !(isCaptchaUrl(hosts, url) && (frame.url() === "" || frame.url() === "about:blank" || isCaptchaUrl(hosts, frame.url())))));
        if (stays) {
          await route.abort("aborted");
          return;
        }
      }
      await route.continue();
    } catch {
      await route.abort("aborted").catch(() => undefined);
    }
  }

  private async load(): Promise<void> {
    const page = this.page;
    if (page === null) return;
    const { openLimit } = this.setup.timings;
    clearTimeout(this.openTimer);
    this.openTimer = setTimeout(() => void this.end("not_open"), openLimit);
    const deadline = Date.now() + openLimit;
    let opened = false;
    for (let attempt = 0; attempt < 3 && !opened && Date.now() < deadline; attempt += 1) {
      const before = this.turnedAway;
      try {
        const response = await page.goto(this.url, { waitUntil: "load", timeout: Math.max(1, deadline - Date.now()) });
        const status = response?.status() ?? 200;
        // A refusal is most often a check, whatever else it shows. Another error page counts only when a check is on it.
        opened = status < 400 || REFUSED.includes(status) || (await this.blocked());
      } catch {
        if (this.isOver()) return;
        if (this.turnedAway > before) {
          clearTimeout(this.openTimer);
          this.needs("check_blocked");
          return;
        }
      }
    }
    if (this.isOver()) return;
    if (!opened) {
      await this.end("not_open");
      return;
    }
    await this.read();
  }

  /** Waits until the field list and the page's script requests have not changed for a while. */
  private async settle(page: Page): Promise<void> {
    const { settle, settleLimit, actionLimit } = this.setup.timings;
    const deadline = Date.now() + settleLimit;
    let last = "";
    let since = Date.now();
    while (Date.now() < deadline && !this.isOver()) {
      const form = await within(actionLimit, page.evaluate(readForm)).catch(() => null);
      const seen = JSON.stringify([form, this.scripts]);
      if (seen !== last) {
        last = seen;
        since = Date.now();
      } else if (Date.now() - since >= settle) {
        return;
      }
      await sleep(100);
    }
  }

  private closedPosting(page: Page): boolean {
    const at = parse(page.url());
    return (
      at !== null &&
      this.setup.hosts.form.includes(at.hostname) &&
      at.pathname === "/embed/job_board" &&
      at.searchParams.get("error") === "true"
    );
  }

  private async read(): Promise<void> {
    const page = this.page;
    if (page === null) return;
    try {
      await this.settle(page);
      if (this.isOver()) return;
      if (this.closedPosting(page)) {
        await this.end("closed");
        return;
      }
      const { actionLimit } = this.setup.timings;
      const form = await within(actionLimit, page.evaluate(readForm));
      let captcha = await this.blocked();
      if (form.isForm && !captcha) {
        await this.readMenus(form);
        captcha = await this.blocked();
      }
      const frames = form.isForm ? [] : await within(actionLimit, page.evaluate(shownFrames));
      if (this.isOver()) return;
      clearTimeout(this.openTimer);
      // From here to the end nothing waits, so a plan cannot arrive between the fields and the state.
      if (form.isForm) {
        this.formRead = true;
        this.formVersion += 1;
        this.planned = false;
        this.queue = [];
        this.fields = form.fields.map((field) => ({ ...field, status: "waiting", note: null }));
      }
      if (captcha) {
        this.needs("captcha");
      } else if (form.isForm) {
        this.move("opening");
      } else {
        const check =
          this.checkAsked ||
          frames.some((src) => src !== "" && src !== "about:blank" && !requestAllowed(this.setup.hosts, "GET", src));
        this.needs(check ? "check_blocked" : "unknown_page");
      }
    } catch {
      await this.end(this.launched?.browser.isConnected() === true ? "not_open" : "browser_crashed");
    }
  }

  private waits(): { menu: number; action: number } {
    return { menu: this.setup.timings.menuWait, action: this.setup.timings.actionLimit };
  }

  private searchWaits(): { menu: number; action: number } {
    return { menu: this.setup.timings.searchWait, action: this.setup.timings.actionLimit };
  }

  /** Reads the options of each menu, which a menu shows only when it is open. A field read before keeps them.
   * A menu whose options were late is opened once more, with the same wait. A search box still has none. */
  private async readMenus(form: ReadForm): Promise<void> {
    for (const field of form.fields) {
      if (field.control !== "combobox") continue;
      const old = this.fields.find((candidate) => candidate.key === field.key || isSame(candidate.domId, field.domId));
      if (old !== undefined && old.options.length > 0) {
        field.options = old.options;
        field.multiple = old.multiple;
        continue;
      }
      if (this.isOver() || (await this.blocked())) return;
      const box = this.box(field);
      if (box === null) continue;
      let menu = await menuOptions(box, this.waits());
      if (menu.texts.length === 0 && !this.isOver() && !(await this.blocked())) {
        menu = await menuOptions(box, this.waits());
      }
      field.options = menu.texts;
      field.multiple = menu.multiple;
    }
  }

  /**
   * Reads the form again after filling, and waits for the review: a choice can show a field that was not there. A field
   * keeps what is known of it, and one that the page took away after it was filled stays listed.
   */
  private async reread(): Promise<void> {
    const page = this.page;
    if (page === null) return;
    try {
      await this.settle(page);
      if (this.isOver()) return;
      const form = await within(this.setup.timings.actionLimit, page.evaluate(readForm));
      await this.readMenus(form);
      if (this.current() !== "filling" && this.current() !== "pausing") return;
      const fields: Field[] = form.fields.map((read) => {
        const old = this.fields.find((field) => field.key === read.key || isSame(field.domId, read.domId));
        return old === undefined
          ? { ...read, status: "waiting", note: null }
          : { ...read, key: old.key, status: old.status, note: old.note };
      });
      for (const [at, old] of this.fields.entries()) {
        const kept = old.status === "filled" || old.status === "already_there";
        if (kept && !fields.some((field) => field.key === old.key)) fields.splice(at, 0, old);
      }
      this.fields = fields;
      this.formVersion += 1;
      this.planned = false;
      await this.shoot();
      // A Pause pressed while the form was checked holds the fill, as at any other field: nothing is planned on.
      this.move(this.current() === "pausing" ? "paused" : "filled");
    } catch {
      await this.end(this.launched?.browser.isConnected() === true ? "not_open" : "browser_crashed");
    }
  }

  private needs(reason: "captcha" | "check_blocked" | "unknown_page"): void {
    if (!this.move("needs_you", reason)) return;
    clearInterval(this.watch);
    if (reason !== "captcha") return;
    let looking = false;
    this.watch = setInterval(() => {
      if (looking) return;
      looking = true;
      void this.blocked().then((still) => {
        looking = false;
        if (!still && this.state === "needs_you" && this.reason === "captcha" && !this.sharing) this.resume();
      });
    }, this.setup.timings.captchaEvery);
  }

  private resume(): void {
    clearInterval(this.watch);
    // A person fill that a CAPTCHA stopped stays held. Typing again would use `planned` from the earlier fill.
    if (this.personInterrupted) return;
    if (!this.formRead) {
      this.move("opening");
      const failed = this.page?.url().startsWith("chrome-error:") === true;
      void (failed ? this.load() : this.read());
    } else if (this.planned) {
      this.move("filling");
      void this.type();
    } else {
      this.move("opening");
    }
  }

  /** The CAPTCHA frames of the page that are not inside another one. Nothing is sent into them. */
  private captchaFrames(page: Page): Frame[] {
    const { hosts } = this.setup;
    return page.frames().filter((frame) => {
      const parent = frame.parentFrame();
      return parent !== null && !isCaptchaUrl(hosts, parent.url());
    });
  }

  private async shows(frame: Frame): Promise<boolean> {
    let element: ElementHandle | null = null;
    try {
      element = await frame.frameElement();
      const src = isCaptchaUrl(this.setup.hosts, frame.url()) ? frame.url() : ((await element.getAttribute("src")) ?? "");
      if (!isCaptchaUrl(this.setup.hosts, src) || src.includes("size=invisible")) return false;
      const seen = element as ElementHandle<Element>;
      if (!(await seen.evaluate(frameShows, CAPTCHA_SIZE))) return false;
      // An empty layer over the whole page is not a CAPTCHA that anyone can see.
      return !((await seen.evaluate(frameCovers)) && (await frame.evaluate(frameEmpty)));
    } catch {
      // The frame is gone.
      return false;
    } finally {
      await element?.dispose().catch(() => undefined);
    }
  }

  /** Whether a CAPTCHA can be seen and is not solved. */
  private async blocked(): Promise<boolean> {
    const page = this.page;
    if (page === null || this.isOver()) return false;
    const { actionLimit } = this.setup.timings;
    try {
      for (const frame of this.captchaFrames(page)) {
        if (this.ignored.has(frame)) continue;
        if (await within(actionLimit, this.shows(frame))) return !(await within(actionLimit, page.evaluate(solved)));
      }
    } catch {
      return false;
    }
    return false;
  }

  plan(plan: Plan): "form_changed" | "already_planned" | null {
    if (plan.formVersion !== this.formVersion || this.isOver() || this.lift.held || this.personBusy || this.sharing || this.askHold) {
      return "form_changed";
    }
    if (this.planned) return "already_planned";
    this.planned = true;
    this.hold = plan.hold === true;
    const values = new Map(plan.values.map((value) => [value.key, value]));
    const left = new Map(plan.left.map((field) => [field.key, field.note]));
    this.queue = [];
    for (const field of this.fields) {
      const value = values.get(field.key);
      if (value !== undefined) {
        field.status = "waiting";
        field.note = null;
        this.queue.push(value);
        this.values.set(field.key, value);
      } else if (left.has(field.key) || field.status === "waiting") {
        field.status = "left_for_you";
        field.note = left.get(field.key) ?? "question";
        this.values.delete(field.key);
      }
    }
    if (this.state === "opening" || this.state === "filled") {
      this.move("filling");
      void this.type();
    }
    return null;
  }

  private box(field: { key: string; domId: string | null }): Locator | null {
    const selector = field.domId === null ? `[data-axo-key=${quoted(field.key)}]` : `[id=${quoted(field.domId)}]`;
    return this.page?.locator(selector) ?? null;
  }

  /** One character at a time, so that the person can follow. */
  private async keys(box: Locator, text: string): Promise<void> {
    const { typeDelay, actionLimit } = this.setup.timings;
    for (const character of text) {
      if (this.isOver()) return;
      await box.pressSequentially(character, { timeout: actionLimit });
      await sleep(typeDelay);
    }
  }

  private async type(): Promise<void> {
    if (this.typing) return;
    this.typing = true;
    try {
      while (this.current() === "filling") {
        if (this.sharing) break;
        const next = this.queue[0];
        if (next === undefined) {
          await this.verify();
          if (this.hold) await this.reread();
          else await this.finish();
          break;
        }
        if (await this.blocked()) {
          this.needs("captcha");
          return;
        }
        if (this.current() !== "filling") break;
        await this.fillField(next);
        this.queue.shift();
      }
      if (this.current() === "pausing") this.move("paused");
    } finally {
      this.typing = false;
    }
    // Continue may have been pressed while the loop was ending.
    if (this.current() === "filling") void this.type();
  }

  private async fillField(value: Value): Promise<void> {
    const field = this.fields.find((candidate) => candidate.key === value.key);
    const box = field === undefined ? null : this.box(field);
    if (field === undefined || box === null) return;
    if (this.personEdits.has(field.key) || this.sharing) return;
    field.status = "typing";
    try {
      if ("value" in value) await this.typeField(field, box, value);
      else if ("choose" in value) await this.chooseField(field, box, value.choose);
      else if ("search" in value) await this.searchField(field, box, value.search);
      else if ("exact" in value) await this.exactField(field, box, value.exact);
      else if ("pick" in value) await this.pickField(field, box, value.pick);
      else await this.attachFile(field, box, value.file);
    } catch {
      field.status = "could_not_fill";
    }
  }

  private hasOtherText(field: Field): void {
    field.status = "left_for_you";
    field.note = "has_other_text";
  }

  private async typeField(field: Field, box: Locator, value: Text): Promise<void> {
    // A text plan on a combobox can leave typed letters in the box while no option is chosen, and then look filled.
    if (field.control === "combobox") {
      field.status = "could_not_fill";
      return;
    }
    const held = await box.inputValue();
    if (held !== "") {
      const ours = this.put.get(field.key)?.[0];
      if (same(value, held)) {
        field.status = ours === undefined ? "already_there" : "filled";
        return;
      }
      if (ours === undefined || !same({ ...value, value: ours }, held)) {
        this.hasOtherText(field);
        return;
      }
      await box.fill("");
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (attempt > 0) await box.fill("");
      this.put.set(field.key, [value.value]);
      if (await this.typeOnce(field, box, value)) {
        field.status = "filled";
        return;
      }
    }
    field.status = "could_not_fill";
  }

  private async typeOnce(field: Field, box: Locator, value: Text): Promise<boolean> {
    // Lines are set at once: typing a line break would press Enter.
    if (field.control === "textarea" && value.value.includes("\n")) await box.fill(value.value);
    else await this.keys(box, oneLine(value.value));
    await sleep(this.setup.timings.readBack);
    return same(value, await box.inputValue());
  }

  private async chosen(box: Locator, field: Field, known: readonly string[]): Promise<string[]> {
    return box.evaluate(chosenIn, { options: field.options, wanted: known }, { timeout: this.setup.timings.actionLimit });
  }

  private async chooseField(field: Field, box: Locator, texts: readonly string[]): Promise<void> {
    const page = this.page;
    if (page === null) return;
    const ours = this.put.get(field.key) ?? [];
    const before = await this.chosen(box, field, [...texts, ...ours]);
    // What the worker chose before and no longer wants is unticked or unchosen, so a changed answer does not keep both:
    // a choice still shown after that is not filled.
    const previous = ours.filter((text) => !texts.includes(text));
    const holds = (shown: string[]) =>
      texts.every((text) => shown.includes(text)) && previous.every((text) => !shown.includes(text));
    if (before.some((text) => !ours.includes(text) && !texts.includes(text))) {
      this.hasOtherText(field);
      return;
    }
    if (before.length === texts.length && holds(before)) {
      field.status = ours.length === 0 ? "already_there" : "filled";
      return;
    }
    let now = before;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      this.put.set(field.key, [...texts]);
      // A click on an option that is already chosen can unchoose it, so each try acts only on what differs now.
      const stale = previous.filter((text) => now.includes(text));
      let done: boolean;
      if (field.control === "select") done = await chooseSelect(box, texts, this.waits());
      else if (field.control === "combobox") {
        const missing = texts.filter((text) => !now.includes(text));
        done = await chooseMenu(box, missing, this.waits(), stale);
      } else done = await chooseGroup(page, box, texts, this.waits(), previous);
      if (!done) break;
      await sleep(this.setup.timings.readBack);
      now = await this.chosen(box, field, [...texts, ...previous]);
      if (holds(now)) {
        field.status = "filled";
        return;
      }
    }
    field.status = "could_not_fill";
  }

  /**
   * Types the query into a search box and chooses the one result that passes. Nothing is chosen when none, or more than
   * one, does: the field is then left, with the reason. A field that a search fills is checked by the form afterwards.
   */
  private async searchField(
    field: Field,
    box: Locator,
    wanted: { query: string; retry: string | null; matches: string[][] },
  ): Promise<void> {
    const pick = (text: string) => isPlace(text, wanted.matches);
    const exact = (text: string) => isExactPlace(text, wanted.matches);
    await this.pickResult(field, box, pick, wanted.query, wanted.retry, (failed) => FAILURE_NOTE[failed], exact);
  }

  /**
   * Types the name into a school's search box and chooses the one result whose whole text is the name. A school that is
   * not chosen is left with the school's own reason, whatever the search found.
   */
  private async exactField(field: Field, box: Locator, wanted: { query: string; name: string }): Promise<void> {
    await this.pickResult(field, box, (text) => isName(text, wanted.name), wanted.query, null, (failed) => SCHOOL_NOTE[failed]);
  }

  private async pickResult(
    field: Field,
    box: Locator,
    pick: (text: string) => boolean,
    query: string,
    retry: string | null,
    reason: (failed: "no_match" | "several" | "no_result" | "not_clicked") => Note | null,
    prefer?: (text: string) => boolean,
  ): Promise<void> {
    const ours = this.put.get(field.key) ?? [];
    if (ours.length > 0 && (await this.chosen(box, field, ours)).includes(ours[0] ?? "")) {
      field.status = "filled";
      return;
    }
    const held = await box.inputValue();
    const typed = this.typedQuery.get(field.key);
    if (held !== "" && held !== typed) {
      this.hasOtherText(field);
      return;
    }
    if (held !== "") await box.fill("");
    const attempt = (text: string) => search(box, pick, () => this.keys(box, oneLine(text)), this.searchWaits(), prefer);
    let outcome: Outcome = await attempt(query);
    // The city alone may be no match or give no result in time, so the region is typed after it once more.
    if (
      "failed" in outcome &&
      (outcome.failed === "no_match" || outcome.failed === "no_result") &&
      retry !== null
    ) {
      outcome = await attempt(retry);
    }
    if ("failed" in outcome) {
      field.status = "left_for_you";
      field.note = reason(outcome.failed);
      return;
    }
    const text = outcome.chosen;
    this.put.set(field.key, [text]);
    await sleep(this.setup.timings.readBack);
    field.status = (await this.chosen(box, field, [text])).includes(text) ? "filled" : "could_not_fill";
  }

  /** Types the query if needed and clicks the option the person picked. */
  private async pickField(field: Field, box: Locator, wanted: { query: string; text: string }): Promise<void> {
    const ours = this.put.get(field.key) ?? [];
    if (ours.length > 0 && (await this.chosen(box, field, ours)).includes(ours[0] ?? "")) {
      field.status = "filled";
      return;
    }
    const held = await box.inputValue();
    const typed = this.typedQuery.get(field.key);
    if (held !== "" && held !== typed && held !== wanted.query) {
      this.hasOtherText(field);
      return;
    }
    if (held !== "" && held !== wanted.query) await box.fill("");
    this.typedQuery.set(field.key, wanted.query);
    const outcome = await pickShown(
      box,
      wanted.text,
      () => this.keys(box, oneLine(wanted.query)),
      this.searchWaits(),
    );
    if ("failed" in outcome) {
      field.status = "left_for_you";
      field.note = FAILURE_NOTE[outcome.failed];
      this.typedQuery.delete(field.key);
      return;
    }
    this.put.set(field.key, [outcome.chosen]);
    this.typedQuery.delete(field.key);
    await sleep(this.setup.timings.readBack);
    field.status = (await this.chosen(box, field, [outcome.chosen])).includes(outcome.chosen) ? "filled" : "could_not_fill";
  }

  /** Attaches the file, and waits for the upload the page starts, if it starts one. */
  private async attachFile(field: Field, box: Locator, file: { name: string; data: string }): Promise<void> {
    const held = await box.evaluate((input) => (input as HTMLInputElement).files?.[0]?.name ?? null);
    if (held !== null) {
      if (this.put.get(field.key)?.[0] === held) field.status = "filled";
      else this.hasOtherText(field);
      return;
    }
    const bytes = Buffer.from(file.data, "base64");
    this.uploads = [];
    this.upload.open(bytes);
    await attach(box, file.name, bytes, this.waits());
    this.put.set(field.key, [file.name]);
    const { uploadLimit } = this.setup.timings;
    const deadline = Date.now() + uploadLimit;
    // The window stays open until a post of the file has ended, or the limit passes: a page may start its post later
    // than a moment after the attach.
    while (
      (this.uploads.length === 0 || this.uploads.some((upload) => !upload.ended)) &&
      Date.now() < deadline &&
      !this.isOver()
    ) {
      await sleep(100);
    }
    this.upload.close();
    // A page that posts nothing keeps the file in the box, and sends it with the application.
    const sent = this.uploads.length === 0 || this.uploads.some((upload) => upload.ended && !upload.failed);
    field.status = sent ? "filled" : "left_for_you";
    if (!sent) field.note = "file";
  }

  /** Reads every filled field once more: one that lost our value is filled once more. */
  private async verify(): Promise<void> {
    for (const value of this.values.values()) {
      if (this.current() !== "filling") return;
      const field = this.fields.find((candidate) => candidate.key === value.key);
      const box = field === undefined ? null : this.box(field);
      if (field?.status !== "filled" || box === null) continue;
      try {
        if ("value" in value) {
          if ((await box.inputValue()) === "" && !(await this.typeOnce(field, box, value))) field.status = "could_not_fill";
        } else if ("choose" in value || "search" in value || "exact" in value || "pick" in value) {
          const texts = this.put.get(field.key) ?? [];
          const shown = await this.chosen(box, field, texts);
          if (!texts.every((text) => shown.includes(text))) field.status = "could_not_fill";
        }
      } catch {
        field.status = "could_not_fill";
      }
    }
  }

  private async finish(): Promise<void> {
    if (this.current() !== "filling" && this.current() !== "filled") return;
    await this.stopStream();
    await this.shoot(true);
    if (!this.move("done")) return;
    this.wake();
    this.closeTimer = setTimeout(() => void this.close(), this.setup.timings.closeAfterDone);
  }

  control(action: Action): boolean {
    // Nothing but Stop leaves a take-over. Shared control also keeps the agent paused.
    if ((this.lift.held || this.sharing) && action !== "stop") return false;
    if (action === "finish") {
      if (this.state !== "filled") return false;
      void this.finish();
    } else if (action === "stop") {
      if (this.isOver()) return false;
      void this.end("stopped");
    } else if (action === "pause") {
      if (this.state !== "filling") return false;
      this.move(this.typing ? "pausing" : "paused");
    } else if (action === "continue") {
      if (this.state !== "paused") return false;
      this.move("filling");
      void this.type();
    } else {
      if (this.state !== "needs_you") return false;
      // A false alarm: the frames seen now are ignored from here on, and none is touched.
      if (this.reason === "captcha" && this.page !== null) {
        for (const frame of this.captchaFrames(this.page)) this.ignored.add(frame);
      }
      this.resume();
    }
    return true;
  }

  /**
   * Puts the person's answers into a held finished form, rereads it, and returns it to `done`. Refused when the fill is
   * not a held `done`, is taken over, or a person fill is already running. Take-over and this door cannot both enter:
   * this sets `personBusy` and leaves `done` before the first await.
   */
  async personFill(plan: PersonPlan): Promise<"form_changed" | "busy" | null> {
    if (this.personBusy) return "busy";
    if (this.closing !== null || this.released || this.page === null) return "form_changed";
    if (this.state !== "done" || this.lift.held || this.sharing) return "form_changed";
    if (plan.formVersion !== this.formVersion) return "form_changed";
    this.personBusy = true;
    this.personInterrupted = false;
    this.state = "filling";
    this.reason = null;
    clearTimeout(this.closeTimer);
    this.queue = [];
    for (const value of plan.values) {
      const field = this.fields.find((candidate) => candidate.key === value.key);
      if (field === undefined) continue;
      // A search box is a combobox with no options. Only a pick from Show matches fills it.
      if (field.control === "combobox" && field.options.length === 0 && !("pick" in value)) continue;
      if ("pick" in value && (field.control !== "combobox" || field.options.length > 0)) continue;
      field.status = "waiting";
      field.note = null;
      this.queue.push(value);
      this.values.set(field.key, value);
    }
    try {
      this.typing = true;
      while (this.queue.length > 0 && this.current() === "filling") {
        if (await this.blocked()) {
          this.personInterrupted = true;
          this.needs("captcha");
          break;
        }
        const next = this.queue[0];
        if (next === undefined) break;
        await this.fillField(next);
        this.queue.shift();
      }
      if (this.current() === "filling" && (await this.blocked())) {
        this.personInterrupted = true;
        this.needs("captcha");
      }
      if (this.current() === "filling") {
        await this.verify();
        await this.personReread();
      }
    } finally {
      this.typing = false;
      this.personBusy = false;
      if (this.current() === "filling") {
        this.state = "done";
        this.closeTimer = setTimeout(() => void this.close(), this.setup.timings.closeAfterDone);
      } else if (this.personInterrupted) {
        this.closeTimer = setTimeout(() => void this.close(), this.setup.timings.closeAfterDone);
      }
    }
    return null;
  }

  /**
   * Types a query into a search box and returns the option texts. Nothing is clicked. Refused on the same
   * terms as a person fill.
   */
  async personMatches(asked: { formVersion: number; key: string; query: string }): Promise<Matches | "form_changed" | "busy"> {
    if (this.personBusy) return "busy";
    if (this.closing !== null || this.released || this.page === null) return "form_changed";
    if (this.state !== "done" || this.lift.held || this.sharing) return "form_changed";
    if (asked.formVersion !== this.formVersion) return "form_changed";
    const field = this.fields.find((candidate) => candidate.key === asked.key);
    if (field === undefined || field.control !== "combobox" || field.options.length > 0) return "form_changed";
    const box = this.box(field);
    if (box === null) return "form_changed";
    this.personBusy = true;
    this.personInterrupted = false;
    this.state = "filling";
    this.reason = null;
    clearTimeout(this.closeTimer);
    try {
      this.typing = true;
      if (await this.blocked()) {
        this.personInterrupted = true;
        this.needs("captcha");
        return { options: [], reason: "no_result_in_time" };
      }
      const held = await box.inputValue();
      const typed = this.typedQuery.get(field.key);
      if (held !== "" && held !== typed) {
        this.hasOtherText(field);
        return { options: [], reason: "no_match" };
      }
      if (held !== "") await box.fill("");
      this.typedQuery.set(field.key, asked.query);
      const shown = await listSearch(box, () => this.keys(box, oneLine(asked.query)), this.searchWaits());
      await this.shoot(true);
      if (shown.texts.length > 0) return { options: shown.texts, reason: null };
      return { options: [], reason: shown.none ? "no_match" : "no_result_in_time" };
    } finally {
      this.typing = false;
      this.personBusy = false;
      if (this.current() === "filling") {
        this.state = "done";
        this.closeTimer = setTimeout(() => void this.close(), this.setup.timings.closeAfterDone);
      } else if (this.personInterrupted) {
        this.closeTimer = setTimeout(() => void this.close(), this.setup.timings.closeAfterDone);
      }
    }
  }

  /** Reads the form again after a person fill, including fields that answer revealed. */
  private async personReread(): Promise<void> {
    const page = this.page;
    if (page === null) return;
    try {
      await this.settle(page);
      if (this.released || this.lift.held) return;
      const form = await within(this.setup.timings.actionLimit, page.evaluate(readForm));
      await this.readMenus(form);
      if (this.current() !== "filling") return;
      const fields: Field[] = form.fields.map((read) => {
        const old = this.fields.find((field) => field.key === read.key || isSame(field.domId, read.domId));
        if (old === undefined) return { ...read, status: "left_for_you" as const, note: "question" as const };
        return { ...read, key: old.key, status: old.status, note: old.note };
      });
      for (const [at, old] of this.fields.entries()) {
        const kept = old.status === "filled" || old.status === "already_there";
        if (kept && !fields.some((field) => field.key === old.key)) fields.splice(at, 0, old);
      }
      this.fields = fields;
      this.formVersion += 1;
      this.planned = false;
      await this.shoot(true);
    } catch {
      await this.end(this.launched?.browser.isConnected() === true ? "not_open" : "browser_crashed");
    }
  }

  /** Live text of one field, for the person-edit snapshot. Never logged. */
  private async heldOf(field: Field): Promise<string> {
    const box = this.box(field);
    if (box === null) return "";
    try {
      if (field.control === "checkbox" || field.control === "radio") {
        return (await box.isChecked()) ? "1" : "";
      }
      return await box.inputValue();
    } catch {
      return ((await box.textContent().catch(() => "")) ?? "").trim();
    }
  }

  private async snapshotValues(): Promise<Map<string, string>> {
    const held = new Map<string, string>();
    for (const field of this.fields) held.set(field.key, await this.heldOf(field));
    return held;
  }

  private async pageMark(): Promise<string> {
    const page = this.page;
    if (page === null) return "";
    try {
      return await page.evaluate(() => `${String(window.scrollX)},${String(window.scrollY)},${String(document.body.innerHTML.length)}`);
    } catch {
      return "";
    }
  }

  /**
   * The person takes shared control after the first read. Filling stops, the queue is emptied, and every send block
   * stays on. False when the form cannot be taken.
   */
  async share(): Promise<{ dropped: boolean } | false> {
    if (this.closing !== null || this.released || this.page === null) return false;
    if (!this.formRead || this.lift.held || this.personBusy || this.askHold) return false;
    if (this.state === "opening" || this.state === "ended") return false;
    if (this.sharing) return { dropped: false };
    const before = await this.pageMark();
    this.sharing = true;
    this.shareFrom = this.state;
    this.queue = [];
    clearInterval(this.watch);
    this.watch = undefined;
    clearTimeout(this.closeTimer);
    if (this.state === "filling" || this.state === "pausing") this.move("paused");
    while (this.typing) await sleep(50);
    this.shareSnapshot = await this.snapshotValues();
    const after = await this.pageMark();
    await this.keepShare();
    await this.shoot();
    return { dropped: before !== after };
  }

  /** Shared control's page is still there. Blocks stay on. */
  keepShare(): Promise<boolean> {
    return Promise.resolve(this.markShare());
  }

  private markShare(): boolean {
    if (!this.sharing || this.page === null) return false;
    const { lease, hold } = this.setup.timings;
    this.shareLive = true;
    clearTimeout(this.shareHolding);
    clearTimeout(this.shareLapse);
    this.shareLapse = setTimeout(() => {
      this.shareLive = false;
      this.upload.close();
      this.shareHolding = setTimeout(() => void this.end("parked"), hold);
    }, lease);
    if (this.idling === undefined) this.used();
    return true;
  }

  /**
   * Hand control back: refuse input, reread, keep person edits, then return the controller to the agent.
   * False when the reread failed; the person keeps control.
   */
  async handBack(): Promise<boolean> {
    if (!this.sharing || this.page === null) return false;
    this.shareLive = false;
    try {
      await this.settle(this.page);
      if (this.released) return false;
      const form = await within(this.setup.timings.actionLimit, this.page.evaluate(readForm));
      await this.readMenus(form);
      const now = await this.snapshotValues();
      for (const field of this.fields) {
        const was = this.shareSnapshot.get(field.key);
        const live = now.get(field.key) ?? "";
        if (was !== undefined && was !== live) this.personEdits.add(field.key);
      }
      const fields: Field[] = form.fields.map((read) => {
        const old = this.fields.find((field) => field.key === read.key || isSame(field.domId, read.domId));
        if (old === undefined) return { ...read, status: "left_for_you" as const, note: "question" as const };
        return { ...read, key: old.key, status: old.status, note: old.note };
      });
      this.fields = fields;
      this.formVersion += 1;
      this.planned = false;
      await this.shoot(true);
    } catch {
      this.shareLive = true;
      await this.keepShare();
      return false;
    }
    const from = this.shareFrom;
    this.sharing = false;
    this.shareFrom = null;
    clearTimeout(this.shareLapse);
    clearTimeout(this.shareHolding);
    if (this.state === "done") {
      this.closeTimer = setTimeout(() => void this.close(), this.setup.timings.closeAfterDone);
    } else if (this.state === "paused" && (from === "filling" || from === "pausing" || from === "filled")) {
      this.move("filled");
    }
    return true;
  }

  /**
   * Hold the form for Ask or the dry-run check. If the person has shared control, reread and keep edits, but do not
   * return the controller to the agent. Blocks stay on.
   */
  async holdAsk(): Promise<boolean> {
    if (this.closing !== null || this.released || this.page === null) return false;
    if (!this.formRead || this.lift.held || this.personBusy) return false;
    if (this.sharing) {
      const handed = await this.handBack();
      if (!handed) return false;
    }
    this.askHold = true;
    this.queue = [];
    clearTimeout(this.closeTimer);
    return true;
  }

  /** End the Ask hold. `restoreShare` gives shared control back when Ask was cancelled from that mode. */
  async releaseAsk(restoreShare: boolean): Promise<boolean> {
    this.askHold = false;
    if (!restoreShare) {
      if (this.state === "done") {
        this.closeTimer = setTimeout(() => void this.close(), this.setup.timings.closeAfterDone);
      }
      return true;
    }
    const taken = await this.share();
    return taken !== false;
  }

  /**
   * Live values, file hashes and Submit controls for the gate. Values stay in this answer and are not logged.
   */
  async inspect(): Promise<{
    formVersion: number;
    fields: { key: string; label: string; required: boolean; value: string; file: { bytes: number; sha256: string } | null; prefilled: boolean }[];
    submits: number;
  } | null> {
    const page = this.page;
    if (page === null || this.released) return null;
    try {
      await this.settle(page);
      const values = await this.snapshotValues();
      const submits = await page.evaluate(() => {
        const nodes = [...document.querySelectorAll("button, input[type=submit], input[type=button]")];
        return nodes.filter((node) => {
          const el = node as HTMLButtonElement | HTMLInputElement;
          if (el.disabled) return false;
          const style = window.getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden") return false;
          const text = `${el.getAttribute("type") ?? ""} ${el.textContent} ${"value" in el ? el.value : ""}`.toLowerCase();
          if (el.getAttribute("type") === "submit") return true;
          return /\bsubmit\b/.test(text) && el.tagName !== "A";
        }).length;
      });
      const fields = [];
      for (const field of this.fields) {
        const value = values.get(field.key) ?? "";
        let file: { bytes: number; sha256: string } | null = null;
        if (field.control === "file" && field.domId !== null) {
          const hashed = await page.evaluate(async (id) => {
            const input = document.getElementById(id) as HTMLInputElement | null;
            const chosen = input?.files?.[0];
            if (chosen === undefined) return null;
            const buffer = await chosen.arrayBuffer();
            const digest = await crypto.subtle.digest("SHA-256", buffer);
            const sha256 = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
            return { bytes: chosen.size, sha256 };
          }, field.domId);
          file = hashed;
        }
        const put = this.put.get(field.key) ?? [];
        const prefilled = value !== "" && !put.includes(value) && !this.personEdits.has(field.key);
        fields.push({
          key: field.key,
          label: field.label,
          required: field.required,
          value,
          file,
          prefilled,
        });
      }
      return { formVersion: this.formVersion, fields, submits };
    } catch {
      return null;
    }
  }

  /** The page the Submit click uses. Filling code does not call this. */
  clickPage(): Page | null {
    return this.page;
  }

  clickLimit(): number {
    return this.setup.timings.actionLimit;
  }

  readyToClick(): boolean {
    return this.askHold && !this.clicked && this.page !== null && !this.released && this.lift.agent;
  }

  markClicked(): void {
    this.clicked = true;
  }

  alreadyClicked(): boolean {
    return this.clicked;
  }

  sends(): "none" | "sent" | "failed" {
    return this.lift.sends;
  }

  /** Lift this browser for the agent's one click. Take-over is not started. */
  async beginAgentClick(): Promise<boolean> {
    if (this.closing !== null || this.released || this.page === null) return false;
    if (!this.askHold || this.lift.taken || this.sharing || this.clicked) return false;
    this.lift.agent = true;
    this.lift.renew(this.setup.timings.clickLift);
    clearTimeout(this.clickTimer);
    this.clickTimer = setTimeout(() => {
      if (!this.finishing) {
        this.lift.stop();
        this.lift.agent = false;
        void this.setFrames(false);
      }
    }, this.setup.timings.clickLift);
    await this.setFrames(true);
    return true;
  }

  /** After the click: wait a moment for the result page, then keep the browser open. */
  async afterClick(): Promise<void> {
    const page = this.page;
    if (page === null) return;
    await sleep(Math.min(1000, this.setup.timings.settle));
    await this.shoot(true);
  }

  async captchaShowing(): Promise<boolean> {
    return this.blocked();
  }

  async codeShowing(): Promise<boolean> {
    const page = this.page;
    if (page === null) return false;
    try {
      return await page.evaluate(() => {
        const text = document.body.innerText.toLowerCase();
        if (/\b(verification|security|one[- ]time|email) code\b/.test(text) || /\benter the code\b/.test(text)) {
          return true;
        }
        return [...document.querySelectorAll("input")].some((node) => {
          const el = node;
          const named = el.getAttribute("aria-label") ?? "";
          const labelled = el.labels?.[0]?.textContent ?? "";
          const label = `${el.name} ${el.id} ${el.placeholder} ${named} ${labelled}`.toLowerCase();
          return /\bcode\b/.test(label);
        });
      });
    } catch {
      return false;
    }
  }

  /** Hand the same browser to the person for a code or CAPTCHA. The agent does not click again. */
  async beginFinish(): Promise<boolean> {
    if (this.page === null || this.released || this.lift.taken) return false;
    this.finishing = true;
    this.lift.agent = true;
    return this.renewFinish();
  }

  private async renewFinish(): Promise<boolean> {
    if (!this.finishing || this.page === null) return false;
    const { lease, hold } = this.setup.timings;
    const lifted = this.lift.active;
    this.lift.renew(lease);
    clearTimeout(this.holding);
    clearTimeout(this.lapse);
    this.lapse = setTimeout(() => {
      this.lift.stop();
      this.upload.close();
      void this.setFrames(false);
      this.holding = setTimeout(() => void this.end("parked"), hold);
    }, lease);
    if (this.idling === undefined) this.used();
    if (!lifted) await this.setFrames(true);
    return true;
  }

  /** Put the agent's lift back. Finish-by-hand keeps its own lease. */
  async endAgentClick(): Promise<void> {
    if (this.finishing) return;
    clearTimeout(this.clickTimer);
    this.lift.stop();
    this.lift.agent = false;
    await this.setFrames(false);
  }

  /**
   * The user takes over, from a state where the worker is not working in the page: it needs them, is paused, or has
   * finished. Nothing but closing leaves it. Everything the worker could still do is stopped before the lift can start,
   * and an action in progress is waited for. False when there is no browser to take over.
   */
  async takeOver(): Promise<boolean> {
    if (this.closing !== null || this.released || this.page === null) return false;
    if (this.personBusy || this.lift.agent) return false;
    if (this.state === "taken_over") return true;
    if (this.sharing) {
      this.shareLive = false;
      try {
        await this.settle(this.page);
        const form = await within(this.setup.timings.actionLimit, this.page.evaluate(readForm));
        await this.readMenus(form);
        const now = await this.snapshotValues();
        for (const field of this.fields) {
          const was = this.shareSnapshot.get(field.key);
          const live = now.get(field.key) ?? "";
          if (was !== undefined && was !== live) this.personEdits.add(field.key);
        }
        const fields: Field[] = form.fields.map((read) => {
          const old = this.fields.find((field) => field.key === read.key || isSame(field.domId, read.domId));
          if (old === undefined) return { ...read, status: "left_for_you" as const, note: "question" as const };
          return { ...read, key: old.key, status: old.status, note: old.note };
        });
        this.fields = fields;
        this.formVersion += 1;
        await this.shoot(true);
      } catch {
        this.shareLive = true;
        await this.keepShare();
        return false;
      }
      this.sharing = false;
      this.shareFrom = null;
      clearTimeout(this.shareLapse);
      clearTimeout(this.shareHolding);
    }
    if (this.state !== "needs_you" && this.state !== "paused" && this.state !== "done") return false;
    this.state = "taken_over";
    this.reason = null;
    clearInterval(this.watch);
    clearTimeout(this.openTimer);
    clearTimeout(this.closeTimer);
    this.queue = [];
    while (this.typing) await sleep(50);
    this.upload.close();
    // It ended while an action was finishing.
    if (this.current() !== "taken_over") return false;
    this.lift.taken = true;
    await this.shoot();
    return true;
  }

  /** What `hands.ts` forwards the user's input to, while the user is in control and connected. */
  get seat(): { page: Page; upload: UploadWindow } | null {
    if (this.page === null) return null;
    if (this.state === "taken_over" && this.lift.active) return { page: this.page, upload: this.upload };
    if (this.finishing && this.lift.active) return { page: this.page, upload: this.upload };
    if (this.sharing && this.shareLive) return { page: this.page, upload: this.upload };
    return null;
  }

  get heldByPerson(): boolean {
    return this.sharing;
  }

  /** The user's page is there: the lift holds for one more lease. */
  async renew(): Promise<boolean> {
    if (this.sharing) return this.keepShare();
    if (this.finishing) return this.renewFinish();
    if (this.state !== "taken_over" || !this.lift.taken) return false;
    const { lease, hold } = this.setup.timings;
    const lifted = this.lift.active;
    this.lift.renew(lease);
    clearTimeout(this.holding);
    clearTimeout(this.lapse);
    this.lapse = setTimeout(() => {
      this.lift.stop();
      this.upload.close();
      void this.setFrames(false);
      this.holding = setTimeout(() => void this.end("parked"), hold);
    }, lease);
    if (this.idling === undefined) this.used();
    if (!lifted) await this.setFrames(true);
    return true;
  }

  /** The user did something, so the browser is not forgotten. */
  used(): void {
    clearTimeout(this.idling);
    this.idling = setTimeout(() => void this.end("parked"), this.setup.timings.idle);
  }

  /** Lays the page out at the size of the user's screen. */
  async resize(width: number, height: number): Promise<void> {
    if (this.page === null || (width === this.viewport.width && height === this.viewport.height)) return;
    this.viewport = { width, height };
    await this.page.setViewportSize(this.viewport);
    await this.stopStream();
    await this.shoot();
  }

  get size(): { width: number; height: number } {
    return this.viewport;
  }

  private async setFrame(frame: Frame, on: boolean): Promise<void> {
    await within(
      this.setup.timings.actionLimit,
      frame.evaluate(setGuard, { name: this.toggle, detail: on }),
    ).catch(() => undefined);
  }

  private async setFrames(on: boolean): Promise<void> {
    await Promise.all((this.page?.frames() ?? []).map((frame) => this.setFrame(frame, on)));
  }

  private keep(jpeg: Uint8Array): void {
    this.pictures += 1;
    this.picture = { number: this.pictures, jpeg };
    this.wake();
  }

  private wake(): void {
    for (const resolve of this.waiting.splice(0)) resolve();
  }

  /** `whole` takes the whole page, which is the picture of the finished form. */
  private async shoot(whole = false): Promise<void> {
    try {
      const page = this.page;
      if (page !== null) {
        this.keep(await page.screenshot({ type: "jpeg", quality: 70, timeout: whole ? 8000 : 3000, fullPage: whole }));
      }
    } catch {
      // The last picture the stream sent stays.
    }
  }

  /** The newest picture after `after`, waiting for one while the fill is open. It streams only while asked. */
  async frame(after: number): Promise<Picture | null> {
    const newer = () => (this.picture !== null && this.picture.number > after ? this.picture : null);
    if (!this.isOver() && this.closing === null) await this.stream();
    const now = newer();
    if (now !== null || this.isOver()) return now;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, this.setup.timings.frameWait);
      this.waiting.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    return newer();
  }

  private async stream(): Promise<void> {
    const { context, page } = this;
    if (context === null || page === null) return;
    clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.stopStream(), this.setup.timings.streamIdle);
    if (this.cast !== null) return;
    this.cast = context.newCDPSession(page);
    try {
      const session = await this.cast;
      session.on("Page.screencastFrame", (event) => {
        this.keep(Buffer.from(event.data, "base64"));
        void session.send("Page.screencastFrameAck", { sessionId: event.sessionId }).catch(() => undefined);
      });
      await session.send("Page.startScreencast", {
        format: "jpeg",
        quality: 70,
        maxWidth: this.viewport.width,
        maxHeight: this.viewport.height,
      });
    } catch {
      this.cast = null;
    }
  }

  private async stopStream(): Promise<void> {
    clearTimeout(this.idle);
    const cast = this.cast;
    this.cast = null;
    try {
      await (await cast)?.detach();
    } catch {
      // The page is gone, and the stream with it.
    }
  }

  async end(reason: Reason): Promise<void> {
    if (!this.isOver()) {
      this.state = "ended";
      this.reason = reason;
      if (reason !== "browser_crashed") {
        await this.stopStream();
        await this.shoot();
      }
      this.wake();
    }
    await this.close();
  }

  private close(): Promise<void> {
    this.closing ??= (async () => {
      clearInterval(this.watch);
      clearTimeout(this.openTimer);
      clearTimeout(this.closeTimer);
      clearTimeout(this.lapse);
      clearTimeout(this.holding);
      clearTimeout(this.idling);
      clearTimeout(this.shareLapse);
      clearTimeout(this.shareHolding);
      clearTimeout(this.clickTimer);
      this.lift.stop();
      await this.stopStream();
      await within(5000, this.launched?.close() ?? Promise.resolve()).catch(() => undefined);
      this.released = true;
    })();
    return this.closing;
  }
}
