// The user's hands (docs/adr/0065-take-over.md, docs/adr/0072-share-live-control.md): the only code that forwards free
// input to the page and presses Enter. It runs for a fill that was taken over, while its lift holds, or for shared
// control, while blocks stay on, for the holder of the control ID. Nothing here decides what to press, and no value is
// logged. The filling code does not import this file.

import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { FileChooser, Page } from "playwright-core";

import type { Fill } from "./fill.ts";

export interface Size {
  width: number;
  height: number;
}

const KEYS = [
  "Enter",
  "Tab",
  "Backspace",
  "Delete",
  "Escape",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Space",
] as const;

export type Input =
  | { kind: "down"; x: number; y: number }
  | { kind: "up"; x: number; y: number }
  | { kind: "move"; x: number; y: number }
  | { kind: "wheel"; x: number; y: number; dx: number; dy: number }
  | { kind: "text"; text: string }
  | { kind: "paste"; text: string }
  | { kind: "key"; key: string; shift: boolean; ctrl: boolean }
  | { kind: "choose"; menu: string; options: number[] }
  | ({ kind: "resize" } & Size);

export interface Batch {
  control: string;
  seq: number;
  /** The size of the picture the user looked at when they pointed. */
  seen: Size;
  events: Input[];
}

export interface Chosen {
  control: string;
  /** The file box this is for, as the worker named it. */
  box: string;
  name: string;
  type: string;
  data: Buffer;
}

export interface Feedback {
  /** Where the text boxes are, so that the user's device opens its keyboard on a tap there. */
  boxes: { x: number; y: number; width: number; height: number }[];
  menu: { id: string; label: string; multiple: boolean; options: { label: string; selected: boolean }[] } | null;
  file: { id: string; accept: string } | null;
}

const MAX_EVENTS = 64;
const MAX_TEXT = 5000;
const MAX_FILE = 5 * 1024 * 1024;
const MIN_SIZE = { width: 320, height: 200 };
const MAX_SIZE = { width: 1600, height: 1600 };

const whole = (value: unknown, min: number, max: number): value is number =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max;

/** An object with exactly these members, or null. */
function members(value: unknown, names: readonly string[]): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  return keys.length === names.length && names.every((name) => keys.includes(name)) ? record : null;
}

export function parseSize(value: unknown): Size | null {
  const size = members(value, ["width", "height"]);
  const width = size?.["width"];
  const height = size?.["height"];
  return whole(width, MIN_SIZE.width, MAX_SIZE.width) && whole(height, MIN_SIZE.height, MAX_SIZE.height)
    ? { width, height }
    : null;
}

function parseInput(value: unknown, seen: Size): Input | null {
  if (typeof value !== "object" || value === null) return null;
  const kind = (value as { kind?: unknown }).kind;
  const inside = (x: unknown, y: unknown) => whole(x, 0, seen.width - 1) && whole(y, 0, seen.height - 1);
  if (kind === "down" || kind === "up" || kind === "move") {
    const event = members(value, ["kind", "x", "y"]);
    return event !== null && inside(event["x"], event["y"])
      ? { kind, x: event["x"] as number, y: event["y"] as number }
      : null;
  }
  if (kind === "wheel") {
    const event = members(value, ["kind", "x", "y", "dx", "dy"]);
    return event !== null && inside(event["x"], event["y"]) && whole(event["dx"], -5000, 5000) && whole(event["dy"], -5000, 5000)
      ? { kind, x: event["x"] as number, y: event["y"] as number, dx: event["dx"], dy: event["dy"] }
      : null;
  }
  if (kind === "text" || kind === "paste") {
    const text = members(value, ["kind", "text"])?.["text"];
    return typeof text === "string" && text.length > 0 && text.length <= MAX_TEXT ? { kind, text } : null;
  }
  if (kind === "key") {
    const event = members(value, ["kind", "key", "shift", "ctrl"]);
    if (event === null) return null;
    const { key, shift, ctrl } = event;
    if (typeof key !== "string" || typeof shift !== "boolean" || typeof ctrl !== "boolean") return null;
    // With Ctrl, only what edits text: a browser's own shortcuts are not passed on.
    const known = ctrl ? ["a", "Backspace", "Delete", "ArrowLeft", "ArrowRight"].includes(key) : (KEYS as readonly string[]).includes(key);
    return known ? { kind, key, shift, ctrl } : null;
  }
  if (kind === "choose") {
    const event = members(value, ["kind", "menu", "options"]);
    const menu = event?.["menu"];
    const options = event?.["options"];
    return typeof menu === "string" && Array.isArray(options) && options.length <= 300 && options.every((at) => whole(at, 0, 1000))
      ? { kind, menu, options }
      : null;
  }
  if (kind === "resize") {
    const event = members(value, ["kind", "width", "height"]);
    const size = event === null ? null : parseSize({ width: event["width"], height: event["height"] });
    return size === null ? null : { kind, ...size };
  }
  return null;
}

/** A batch is taken whole or not at all. */
export function parseBatch(value: unknown): Batch | null {
  const batch = members(value, ["control", "seq", "seen", "events"]);
  if (batch === null) return null;
  const { control, seq, events } = batch;
  const seen = parseSize(batch["seen"]);
  if (typeof control !== "string" || !whole(seq, 1, Number.MAX_SAFE_INTEGER) || seen === null) return null;
  if (!Array.isArray(events) || events.length === 0 || events.length > MAX_EVENTS) return null;
  const parsed: Input[] = [];
  for (const entry of events) {
    const input = parseInput(entry, seen);
    if (input === null) return null;
    parsed.push(input);
  }
  return { control, seq, seen, events: parsed };
}

export function parseFile(value: unknown): Chosen | null {
  const file = members(value, ["control", "box", "name", "type", "data"]);
  if (file === null) return null;
  const { control, box, name, type, data } = file;
  if (typeof control !== "string" || typeof box !== "string" || typeof type !== "string" || typeof data !== "string") return null;
  if (typeof name !== "string" || name === "" || name.length > 200 || /[/\\\p{Cc}]/u.test(name)) return null;
  const bytes = Buffer.from(data, "base64");
  return bytes.length === 0 || bytes.length > MAX_FILE ? null : { control, box, name, type, data: bytes };
}

/** Whether the box's `accept` takes the file. An empty one takes any. */
export function accepts(accept: string, name: string, type: string): boolean {
  const wanted = accept
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry !== "");
  if (wanted.length === 0) return true;
  return wanted.some((entry) => {
    if (entry.startsWith(".")) return name.toLowerCase().endsWith(entry);
    if (entry.endsWith("/*")) return type.toLowerCase().startsWith(entry.slice(0, -1));
    return type.toLowerCase() === entry;
  });
}

/** The `<select>` at this point, named so that a choice can find it. Its own popup is not in the picture. */
function selectAt({ x, y, id }: { x: number; y: number; id: string }): Feedback["menu"] {
  let element: Element | null = document.elementFromPoint(x, y);
  if (element instanceof HTMLLabelElement) element = element.control;
  if (!(element instanceof HTMLSelectElement) || element.disabled) return null;
  element.dataset["axoMenu"] = id;
  element.focus();
  return {
    id,
    label: (element.labels[0]?.textContent ?? element.getAttribute("aria-label") ?? "").replace(/\s+/g, " ").trim().slice(0, 200),
    multiple: element.multiple,
    options: [...element.options].slice(0, 1000).map((option) => ({
      label: option.label.slice(0, 200),
      selected: option.selected,
    })),
  };
}

/** The boxes that take text and can be seen. */
function textBoxes(): Feedback["boxes"] {
  const boxes = "textarea, [contenteditable=true], [contenteditable=''], input:not([type]), input[type=text], input[type=email], input[type=tel], input[type=url], input[type=number], input[type=search], input[type=password]";
  return [...document.querySelectorAll(boxes)]
    .map((element) => element.getBoundingClientRect())
    .filter((box) => box.width > 1 && box.height > 1 && box.bottom > 0 && box.top < window.innerHeight)
    .slice(0, 200)
    .map((box) => ({
      x: Math.round(box.x),
      y: Math.round(box.y),
      width: Math.round(box.width),
      height: Math.round(box.height),
    }));
}

/** Brings the box that has the focus into view, after the page was laid out again. */
function showFocused(): void {
  const focused = document.activeElement;
  if (focused !== null && focused !== document.body) focused.scrollIntoView({ block: "nearest" });
}

export class Hands {
  private control = "";
  private last = 0;
  private busy: Promise<unknown> = Promise.resolve();
  private menu: Feedback["menu"] = null;
  private chooser: { id: string; accept: string; chooser: FileChooser } | null = null;
  /** A press on a select is not passed on, and neither is its release. */
  private swallow = false;
  private watched: Page | null = null;
  private readonly fill: Fill;

  constructor(fill: Fill) {
    this.fill = fill;
  }

  holds(control: string): boolean {
    return control !== "" && control === this.control;
  }

  /** A take-over, by this device: the control ID before it stops working. */
  async claim(size: Size): Promise<Feedback & { control: string }> {
    return this.take(size, false);
  }

  /** Shared control, by this device. Blocks stay on. */
  async claimShare(size: Size): Promise<Feedback & { control: string }> {
    return this.take(size, true);
  }

  private async take(size: Size, shared: boolean): Promise<Feedback & { control: string }> {
    this.control = randomBytes(16).toString("hex");
    this.last = 0;
    this.menu = null;
    this.chooser = null;
    this.swallow = false;
    if (shared) await this.fill.keepShare();
    else await this.fill.renew();
    const page = this.fill.seat?.page;
    if (page !== undefined && page !== this.watched) {
      this.watched = page;
      // With a listener, the browser opens no chooser of its own, and the box waits for the user's file.
      page.on("filechooser", (chooser) => {
        const id = randomBytes(8).toString("hex");
        void chooser
          .element()
          .getAttribute("accept")
          .then((accept) => {
            this.chooser = { id, accept: accept ?? "", chooser };
          })
          .catch(() => undefined);
      });
    }
    await this.fill.resize(size.width, size.height);
    return { control: this.control, ...(await this.feedback()) };
  }

  /** Forwards the taking click after the pause, unless the caller already dropped it. */
  async takingClick(x: number, y: number, seen: Size): Promise<void> {
    await this.input({
      control: this.control,
      seq: this.last + 1,
      seen,
      events: [
        { kind: "down", x, y },
        { kind: "up", x, y },
      ],
    });
  }

  /** The user's page is still there. */
  async renew(): Promise<Feedback | null> {
    return (await this.fill.renew()) ? this.feedback() : null;
  }

  private async feedback(): Promise<Feedback> {
    const page = this.fill.seat?.page;
    const boxes = page === undefined ? [] : await page.evaluate(textBoxes).catch(() => []);
    return {
      boxes,
      menu: this.menu,
      file: this.chooser === null ? null : { id: this.chooser.id, accept: this.chooser.accept },
    };
  }

  /** One thing at a time, in the order of the calls. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.busy.then(work, work);
    this.busy = next.catch(() => undefined);
    return next;
  }

  /**
   * Applies a batch once and in order: one whose number is not above the last is dropped. Nothing is applied once the
   * lift has lapsed or another device has taken over.
   */
  input(batch: Batch): Promise<Feedback | "lapsed"> {
    return this.inTurn(async () => {
      if (this.fill.seat === null) return "lapsed" as const;
      if (batch.seq > this.last) {
        this.last = batch.seq;
        this.fill.used();
        let pressed = false;
        const over = () => !this.holds(batch.control) || this.fill.seat === null;
        for (const event of batch.events) {
          if (over()) return "lapsed" as const;
          pressed ||= event.kind === "up" || event.kind === "key";
          // A page that cannot take one event takes the next.
          await this.apply(event, batch.seen).catch(() => undefined);
        }
        // What a press opens, a file chooser among it, takes a moment to show.
        if (pressed) await sleep(120);
      }
      return this.feedback();
    });
  }

  private async apply(event: Input, seen: Size): Promise<void> {
    const seat = this.fill.seat;
    if (seat === null) return;
    const { page } = seat;
    if (event.kind === "resize") {
      await this.fill.resize(event.width, event.height);
      await page.evaluate(showFocused);
      return;
    }
    if (event.kind === "down" || event.kind === "up" || event.kind === "move" || event.kind === "wheel") {
      // A point on an old layout means nothing on the new one.
      const { width, height } = this.fill.size;
      if (seen.width !== width || seen.height !== height) return;
      if (event.kind === "up" && this.swallow) {
        this.swallow = false;
        return;
      }
      if (event.kind === "down") {
        const id = randomBytes(8).toString("hex");
        this.menu = await page.evaluate(selectAt, { x: event.x, y: event.y, id });
        this.swallow = this.menu !== null;
        if (this.swallow) return;
      }
      await page.mouse.move(event.x, event.y);
      if (event.kind === "down") await page.mouse.down();
      else if (event.kind === "up") await page.mouse.up();
      else if (event.kind === "wheel") await page.mouse.wheel(event.dx, event.dy);
      return;
    }
    if (event.kind === "text") await page.keyboard.type(event.text);
    else if (event.kind === "paste") await page.keyboard.insertText(event.text);
    else if (event.kind === "key") {
      const held = `${event.ctrl ? "Control+" : ""}${event.shift ? "Shift+" : ""}`;
      await page.keyboard.press(`${held}${event.key}`);
    } else if (this.menu !== null && this.menu.id === event.menu) {
      await page
        .locator(`select[data-axo-menu="${this.menu.id}"]`)
        .selectOption(event.options.map((index) => ({ index })), { timeout: 3000 });
      this.menu = null;
    }
  }

  /** Puts the user's file on the box that asked for it. Its upload passes the upload rule once. */
  attach(file: Chosen): Promise<Feedback | "lapsed" | "gone" | "kind"> {
    return this.inTurn(async () => {
      const seat = this.fill.seat;
      if (seat === null) return "lapsed" as const;
      const box = this.chooser;
      if (box?.id !== file.box) return "gone" as const;
      if (!accepts(box.accept, file.name, file.type)) return "kind" as const;
      this.fill.used();
      seat.upload.open(file.data);
      await box.chooser.setFiles({ name: file.name, mimeType: file.type, buffer: file.data }, { timeout: 10_000 });
      this.chooser = null;
      return this.feedback();
    });
  }
}
