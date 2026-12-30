// The list of forms being filled, shared by Home and the job page, and what the person is told about it
// (docs/adr/0062-live-filling.md). No React and no browser globals here, so the Node tests run it.
import type { Visibility } from "./refresh.ts";

// What the list itself reads of a row of `GET /api/fills`. The whole row is the contract's (`FillRow` in
// src/api/types.ts), which this folder may not import: it passes through to the features that show it.
export type Watched = {
  readonly jobId: string;
  readonly state: string;
  readonly startedAt: string;
  readonly verdict?: string | null;
  // The job asks whether you submitted the form you took over.
  readonly question?: boolean;
};

// Reads the list this often while a fill waits or runs, and after a press, even with the page hidden.
export const BUSY_MS = 2_000;
const IDLE_MS = 30_000;
// How long after a press the list is still read at the busy pace, until the new fill shows.
const EXPECT_MS = 8_000;

const RUNNING: readonly string[] = ["waiting", "opening", "filling", "pausing"];

export const isRunning = (state: string): boolean => RUNNING.includes(state);
// A fill that still holds a place: Stop is offered.
export const isOpenFill = (state: string): boolean => state !== "done" && state !== "ended";

export function ordinal(place: number): string {
  const teen = place % 100 >= 11 && place % 100 <= 13;
  const suffix = teen ? "th" : (["th", "st", "nd", "rd"][place % 10] ?? "th");
  return `${String(place)}${suffix}`;
}

// A form that stopped for the person, one that was filled and did not pass its checks, or one that asks whether it was
// submitted. One you have, or one you have closed, needs nothing else.
export const needsYou = (
  row: { readonly state: string; readonly verdict?: string | null; readonly question?: boolean },
): boolean =>
  row.question === true ||
  (row.state !== "taken_over" && (row.state === "needs_you" || row.verdict === "needs_you"));

export type Alert =
  | { readonly kind: "needs-you"; readonly row: Watched }
  | { readonly kind: "finished" };

const key = (row: Watched): string => `${row.jobId}@${row.startedAt}`;

// What changed between two reads of the list that the person should hear about: a job that now needs them, and the
// last fill ending. Nothing is said about the first read.
export function alertsBetween(before: readonly Watched[] | undefined, after: readonly Watched[]): readonly Alert[] {
  if (before === undefined) return [];
  // A question is new news, also on a row that needed them before.
  const asking = (row: Watched): string => `${key(row)}${row.question === true ? "?" : ""}`;
  const needed = new Set(before.filter(needsYou).map(asking));
  const alerts: Alert[] = after
    .filter((row) => needsYou(row) && !needed.has(asking(row)))
    .map((row) => ({ kind: "needs-you", row }));
  // Finished is said when a fill has ended and nothing waits or runs, though another may still be paused or need them.
  const open = new Set(after.filter((row) => isOpenFill(row.state)).map(key));
  const ended = before.some((row) => isOpenFill(row.state) && !open.has(key(row)));
  if (ended && !after.some((row) => isRunning(row.state))) alerts.push({ kind: "finished" });
  return alerts;
}

let rows: readonly Watched[] | undefined;
const listeners = new Set<() => void>();

export const fillRows = (): readonly Watched[] | undefined => rows;

export function subscribeFills(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function setRows(next: readonly Watched[] | undefined): void {
  rows = next;
  for (const listener of listeners) listener();
}

let watch: { readonly kick: () => void } | undefined;

// Reads the list again now, and keeps reading quickly for a moment: called after a press that may start or change a
// fill. Does nothing where nothing watches the list, as in a sample build.
export function kickFills(): void {
  watch?.kick();
}

export type WatchOptions = {
  readonly load: (signal: AbortSignal) => Promise<{ readonly ok: true; readonly value: { readonly fills: readonly Watched[] } } | { readonly ok: false }>;
  readonly onAlert: (alert: Alert) => void;
  readonly visibility: Visibility;
  readonly setTimeout: (run: () => void, ms: number) => number;
  readonly clearTimeout: (id: number) => void;
  readonly now: () => number;
};

// Keeps the list current until the returned function is called.
export function watchFills(options: WatchOptions): () => void {
  const abort = new AbortController();
  let timer: number | undefined;
  let reading = false;
  // A kick during a read: its answer may be older than the press, so the list is read once more.
  let again = false;
  let expectUntil = 0;
  let stopped = false;

  const busy = (): boolean => options.now() < expectUntil || (rows ?? []).some((row) => isRunning(row.state));

  function schedule(): void {
    if (stopped) return;
    if (timer !== undefined) options.clearTimeout(timer);
    timer = undefined;
    if (busy()) timer = options.setTimeout(read, BUSY_MS);
    // A hidden page reads on, slowly, while a fill is open: one that needs them can clear by itself and run again.
    else if (options.visibility.visible() || (rows ?? []).some((row) => isOpenFill(row.state))) {
      timer = options.setTimeout(read, IDLE_MS);
    }
  }

  function read(): void {
    if (stopped) return;
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    void options.load(abort.signal).then((outcome) => {
      reading = false;
      if (stopped) return;
      if (outcome.ok) {
        const alerts = alertsBetween(rows, outcome.value.fills);
        setRows(outcome.value.fills);
        for (const alert of alerts) options.onAlert(alert);
      }
      if (again) {
        again = false;
        read();
      } else {
        schedule();
      }
    });
  }

  watch = {
    kick: () => {
      expectUntil = options.now() + EXPECT_MS;
      read();
    },
  };
  const unlisten = options.visibility.onChange(() => {
    if (options.visibility.visible()) read();
    else schedule();
  });
  read();

  return () => {
    stopped = true;
    abort.abort();
    unlisten();
    if (timer !== undefined) options.clearTimeout(timer);
    watch = undefined;
    setRows(undefined);
  };
}
