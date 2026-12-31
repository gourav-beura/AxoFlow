// Invented Sources preview values. Real pull facts never read these, and Home, the board, Profile and the job page
// never import this file.

export type PreviewSource = {
  readonly id: string;
  readonly name: string;
  readonly plat: string;
  readonly boards: number;
  readonly unit: string;
  readonly fill: boolean;
  readonly on: boolean;
  readonly sched: string;
  readonly thr: number;
  readonly last: string;
  readonly found: number;
  readonly kept: number;
  readonly next: string | null;
};

export type CoverageRun = {
  readonly at: string;
  readonly st: "ok" | "miss" | "later";
  readonly text: string;
};

export type CoverageCell = {
  readonly st: "ok" | "miss" | "off" | "none";
  readonly label: string;
  readonly note: string;
  readonly runs: readonly CoverageRun[];
};

export const PREVIEW_TITLES = ["software engineer", "full stack engineer", "backend engineer"] as const;

export const PREVIEW_SOURCES: readonly PreviewSource[] = [
  {
    id: "gh",
    name: "Greenhouse company boards",
    plat: "Greenhouse",
    boards: 490,
    unit: "boards",
    fill: true,
    on: true,
    sched: "6 AM · 12 PM · 6 PM",
    thr: 3.0,
    last: "6:00 AM",
    found: 38,
    kept: 7,
    next: "12:00 PM",
  },
  {
    id: "ab",
    name: "Ashby company boards",
    plat: "Ashby",
    boards: 198,
    unit: "boards",
    fill: false,
    on: true,
    sched: "6 AM · 12 PM · 6 PM",
    thr: 3.0,
    last: "6:00 AM",
    found: 12,
    kept: 3,
    next: "12:00 PM",
  },
  {
    id: "lv",
    name: "Lever company boards",
    plat: "Lever",
    boards: 227,
    unit: "boards",
    fill: false,
    on: true,
    sched: "6 AM · 12 PM · 6 PM",
    thr: 3.5,
    last: "6:00 AM",
    found: 21,
    kept: 2,
    next: "12:00 PM",
  },
  {
    id: "wd",
    name: "Workday sites",
    plat: "Workday",
    boards: 166,
    unit: "sites",
    fill: false,
    on: false,
    sched: "Daily 6 AM",
    thr: 3.5,
    last: "Dec 14",
    found: 0,
    kept: 0,
    next: null,
  },
];

export const PREVIEW_RUN = {
  paused: false,
  start: "9:00 AM",
  cap: 12,
  dry: false,
  greenhouse: "Approve",
} as const;

const DAY_MS = 86_400_000;

function hash(text: string): number {
  let n = 0;
  for (const ch of text) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return n;
}

export function dayLabel(off: number, now = Date.now()): string {
  return new Date(now - off * DAY_MS).toLocaleDateString(undefined, { weekday: "short", day: "numeric" });
}

export function weekRange(week: number, now = Date.now()): string {
  const start = dayLabel(6 + week * 7, now);
  const end = dayLabel(week * 7, now);
  return `${start} – ${end}`;
}

export function weekOffsets(week: number): readonly number[] {
  return [6, 5, 4, 3, 2, 1, 0].map((i) => i + week * 7);
}

export function coverageCell(source: PreviewSource, off: number, now = Date.now()): CoverageCell {
  const times = source.sched.startsWith("Daily") ? ["6 AM"] : ["6 AM", "12 PM", "6 PM"];
  if (source.last === "Not run yet") {
    return { st: "none", label: "–", note: "This source has not run yet.", runs: [] };
  }
  if (source.id === "wd" || (off === 0 && !source.on)) {
    return { st: "off", label: "Off", note: "This source was turned off.", runs: [] };
  }
  const stamp = String(now - off * DAY_MS);
  const runs: CoverageRun[] = times.map((at) => {
    if (off === 0 && at !== "6 AM") return { at, st: "later", text: "Not run yet today" };
    if (off === 3 && at === "6 PM") return { at, st: "miss", text: "Missed: the search host was off" };
    if (off === 4 && at === "6 AM" && source.id === "lv") {
      return { at, st: "miss", text: "Returned an empty list with no error" };
    }
    const h = hash(source.id + stamp + at);
    const found = off === 0 ? source.found : 4 + (h % 30);
    const kept = off === 0 ? source.kept : h % 5;
    return { at, st: "ok", text: `${String(found)} found, ${String(kept)} kept` };
  });
  const due = runs.filter((run) => run.st !== "later");
  const ok = due.filter((run) => run.st === "ok").length;
  return {
    st: ok === due.length ? "ok" : "miss",
    label: `${String(ok)}/${String(due.length)}`,
    note: "",
    runs,
  };
}

export function missedRunCount(sources: readonly PreviewSource[], week: number, now = Date.now()): number {
  const offs = weekOffsets(week);
  return sources.reduce(
    (n, source) => n + offs.reduce((m, off) => m + coverageCell(source, off, now).runs.filter((run) => run.st === "miss").length, 0),
    0,
  );
}
