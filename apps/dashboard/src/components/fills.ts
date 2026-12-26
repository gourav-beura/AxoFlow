// The list of forms being filled, shared by Home and the job page, and what the person is told about it
// (docs/adr/0062-live-filling.md). No React and no browser globals here, so the Node tests run it.
import type { Visibility } from "./refresh.ts";

// Reads the list this often while a fill waits or runs, and after a press, even with the page hidden.
export const BUSY_MS = 2_000;
const IDLE_MS = 30_000;
// How long after a press the list is still read at the busy pace, until the new fill shows.
const EXPECT_MS = 8_000;

export type FillState = "waiting" | "opening" | "filling" | "pausing" | "paused" | "needs_you" | "done" | "ended";

// A row of `GET /api/fills`, as the contract has it.
export type FillRow = {
  readonly jobId: string;
  readonly company: string | null;
  readonly title: string | null;
  readonly state: FillState;
  readonly reason: "captcha" | "check_blocked" | "unknown_page" | "stopped" | "job_changed" | "parked" | "time_limit" | "restarted" | "not_open" | "closed" | "browser_unavailable" | "browser_crashed" | null;
  readonly position: number | null;
  readonly filled: number;
  readonly total: number;
  readonly startedAt: string;
};

const RUNNING: readonly FillState[] = ["waiting", "opening", "filling", "pausing"];

export const isRunning = (state: FillState): boolean => RUNNING.includes(state);
// A fill that still holds a place: Stop is offered.
export const isOpenFill = (state: FillState): boolean => state !== "done" && state !== "ended";

export function ordinal(place: number): string {
  const teen = place % 100 >= 11 && place % 100 <= 13;
  const suffix = teen ? "th" : (["th", "st", "nd", "rd"][place % 10] ?? "th");
  return `${String(place)}${suffix}`;
}

export type Alert =
  | { readonly kind: "needs-you"; readonly row: FillRow }
  | { readonly kind: "finished" };

const key = (row: FillRow): string => `${row.jobId}@${row.startedAt}`;

// What changed between two reads of the list that the person should hear about: a job that now needs them, and the
// last fill ending. Nothing is said about the first read.
export function alertsBetween(before: readonly FillRow[] | undefined, after: readonly FillRow[]): readonly Alert[] {
  if (before === undefined) return [];
  const needed = new Set(before.filter((row) => row.state === "needs_you").map(key));
  const alerts: Alert[] = after
    .filter((row) => row.state === "needs_you" && !needed.has(key(row)))
    .map((row) => ({ kind: "needs-you", row }));
  // A paused fill, or one that needs you, is not over.
  const over = (rows: readonly FillRow[]): boolean => rows.every((row) => !isOpenFill(row.state));
  if (!over(before) && over(after)) alerts.push({ kind: "finished" });
  return alerts;
}

let rows: readonly FillRow[] | undefined;
const listeners = new Set<() => void>();

export const fillRows = (): readonly FillRow[] | undefined => rows;

export function subscribeFills(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function setRows(next: readonly FillRow[] | undefined): void {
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
  readonly load: (signal: AbortSignal) => Promise<{ readonly ok: true; readonly value: { readonly fills: readonly FillRow[] } } | { readonly ok: false }>;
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
    else if (options.visibility.visible()) timer = options.setTimeout(read, IDLE_MS);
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
