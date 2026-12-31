// What you do on the picture of a form you took over, as the events the API takes (docs/adr/0065-take-over.md). No React
// and no browser globals, so the Node tests run it.
import type { FormRect, InputEvent } from "../../api/types.ts";

export type Size = { readonly width: number; readonly height: number };
export type Point = { readonly x: number; readonly y: number };

export const MAX_EVENTS = 64;
const MAX_TEXT = 5_000;
const MAX_WHEEL = 5_000;
// A finger that moved this far is scrolling, not pressing.
const SLOP = 10;

const within = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, Math.round(value)));

// The size the page is laid out at, within what the server takes.
export const screenSize = (width: number, height: number): Size => ({
  width: within(width, 320, 1_600),
  height: within(height, 200, 1_600),
});

// The point of the page under a point of the screen, on the picture as it is shown. Null before the picture has a size.
export function pagePoint(
  at: Point,
  box: { readonly left: number; readonly top: number; readonly width: number; readonly height: number },
  picture: Size,
): Point | null {
  if (box.width <= 0 || box.height <= 0 || picture.width <= 0 || picture.height <= 0) return null;
  return {
    x: within((at.x - box.left) * (picture.width / box.width), 0, picture.width - 1),
    y: within((at.y - box.top) * (picture.height / box.height), 0, picture.height - 1),
  };
}

export const inBox = (point: Point, boxes: readonly FormRect[]): boolean =>
  boxes.some((box) =>
    point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height);

const KEYS: readonly string[] = [
  "Enter", "Tab", "Backspace", "Delete", "Escape", "Home", "End", "PageUp", "PageDown",
  "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown",
];
const WITH_CTRL: readonly string[] = ["a", "Backspace", "Delete", "ArrowLeft", "ArrowRight"];

export type Stroke = {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
};

// What a key press does: "leave" gives the keyboard back to AxoFlow, an event goes to the page, and undefined is left to
// the text box, which reports what was typed or pasted.
export function keyOf({ key, shiftKey, ctrlKey, metaKey }: Stroke): InputEvent | "leave" | undefined {
  if (key === "Escape" && shiftKey) return "leave";
  const ctrl = ctrlKey || metaKey;
  if (!(ctrl ? WITH_CTRL : KEYS).includes(key)) return undefined;
  return { kind: "key", key, shift: shiftKey, ctrl };
}

type Down = { readonly from: Point; last: Point; touch: boolean; scrolling: boolean };

// One pointer at a time. A mouse presses, drags and releases as it does. A finger that stays put presses on release, and
// one that moves scrolls.
export function createPointer() {
  let held: Down | undefined;
  return {
    down(at: Point, touch: boolean): readonly InputEvent[] {
      held = { from: at, last: at, touch, scrolling: false };
      return touch ? [] : [{ kind: "down", x: at.x, y: at.y }];
    },
    move(at: Point): readonly InputEvent[] {
      if (held === undefined) return [];
      const last = held.last;
      if (!held.touch) {
        held.last = at;
        return [{ kind: "move", x: at.x, y: at.y }];
      }
      held.scrolling ||= Math.hypot(at.x - held.from.x, at.y - held.from.y) > SLOP;
      if (!held.scrolling) return [];
      held.last = at;
      return [wheel(held.from, last.x - at.x, last.y - at.y)];
    },
    // `pressed` says that this was a press, not a scroll or a drag: the keyboard opens for it on a phone.
    up(at: Point): { readonly events: readonly InputEvent[]; readonly pressed: boolean } {
      const was = held;
      held = undefined;
      if (was === undefined || was.scrolling) return { events: [], pressed: false };
      if (!was.touch) return { events: [{ kind: "up", x: at.x, y: at.y }], pressed: true };
      const { x, y } = was.from;
      return { events: [{ kind: "down", x, y }, { kind: "up", x, y }], pressed: true };
    },
    cancel(): void {
      held = undefined;
    },
  };
}

export function wheel(at: Point, dx: number, dy: number): InputEvent {
  return { kind: "wheel", x: at.x, y: at.y, dx: within(dx, -MAX_WHEEL, MAX_WHEEL), dy: within(dy, -MAX_WHEEL, MAX_WHEEL) };
}

type Queued = { readonly event: InputEvent; readonly seen: Size };

// Two events that one can stand for, so a slow connection is not flooded.
function joined(last: InputEvent, next: InputEvent): InputEvent | undefined {
  if (last.kind === "move" && next.kind === "move") return next;
  if (last.kind === "resize" && next.kind === "resize") return next;
  if (last.kind === "wheel" && next.kind === "wheel") return wheel(next, last.dx + next.dx, last.dy + next.dy);
  if (last.kind === "text" && next.kind === "text" && last.text.length + next.text.length <= MAX_TEXT) {
    return { kind: "text", text: last.text + next.text };
  }
  return undefined;
}

export type Batch = { readonly seq: number; readonly seen: Size; readonly events: readonly InputEvent[] };

// Sends events in order, one request at a time. A batch that fails is dropped with everything behind it: nothing typed
// while the connection was down is sent again later.
export function createSender(send: (batch: Batch) => Promise<boolean>) {
  let queue: Queued[] = [];
  let sending = false;
  let seq = 0;

  async function drain(): Promise<void> {
    sending = true;
    let first = queue[0];
    while (first !== undefined) {
      const { seen } = first;
      const other = queue.findIndex((item) => item.seen.width !== seen.width || item.seen.height !== seen.height);
      const batch = queue.splice(0, Math.min(MAX_EVENTS, other < 0 ? queue.length : other));
      seq += 1;
      if (!(await send({ seq, seen, events: batch.map((item) => item.event) }))) queue = [];
      first = queue[0];
    }
    sending = false;
  }

  return {
    push(events: readonly InputEvent[], seen: Size): void {
      for (const event of events) {
        const last = queue.at(-1);
        const both = last === undefined || last.seen !== seen ? undefined : joined(last.event, event);
        if (both === undefined) queue.push({ event, seen });
        else queue[queue.length - 1] = { event: both, seen };
      }
      if (!sending && queue.length > 0) void drain();
    },
    drop(): void {
      queue = [];
    },
  };
}
