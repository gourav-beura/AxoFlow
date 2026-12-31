export type ActivityMetric = "applied" | "found" | "replies";

export type ActivityOutcomeId = "" | "callback" | "interview" | "offer" | "rejected";

export type ActivityDay = {
  readonly t: number;
  readonly found: number;
  readonly kept: number;
  readonly applied: number;
  readonly replies: number;
  readonly interviews: number;
};

export type ActivityOutcome = {
  readonly id: string;
  readonly company: string;
  readonly role: string;
  readonly when: string;
  readonly outcome: ActivityOutcomeId;
};

export type ActivitySource = {
  readonly days: readonly ActivityDay[];
  readonly outcomes: readonly ActivityOutcome[];
  readonly goal: number;
};

const DAY = 86_400_000;
const TODAY = Date.UTC(2026, 11, 21);

function hash(value: string): number {
  let next = 0;
  for (const char of value) next = (next * 31 + char.charCodeAt(0)) >>> 0;
  return next;
}

function history(count: number): ActivityDay[] {
  return Array.from({ length: count }, (_, index) => {
    const t = TODAY - (count - 1 - index) * DAY;
    const mixed = hash(`d${String(t)}`);
    const age = (TODAY - t) / DAY;
    const weekday = new Date(t).getUTCDay();
    const weekend = weekday === 0 || weekday === 6;
    const cap = age > 90 ? 5 : age > 70 ? 15 : age > 45 ? 30 : 60;
    const found = (weekend ? 30 : age > 45 ? 80 : 150) + (mixed % (weekend ? 25 : 70));
    const kept = Math.round(found * (0.3 + (mixed % 17) / 100));
    const applied = mixed % 13 === 0 ? 0 : Math.min(cap, Math.round(kept * (0.7 + (mixed % 29) / 100) * (weekend ? 0.6 : 1)));
    const replies = age < 3 ? 0 : Math.round(applied * (0.05 + ((mixed >> 3) % 7) / 100));
    const interviews = age < 6 ? 0 : Math.floor(replies * (0.25 + ((mixed >> 5) % 3) / 10));
    return { t, found, kept, applied, replies, interviews };
  });
}

// Invented Activity preview values. Home, the board, Profile and the job page never import this file.
export const PREVIEW_ACTIVITY: ActivitySource = {
  days: history(355),
  goal: 50,
  outcomes: [
    { id: "preview-activity-1", company: "Corvid Software", role: "Backend engineer", when: "Dec 18", outcome: "interview" },
    { id: "preview-activity-2", company: "Delphine Systems", role: "Platform engineer", when: "Dec 16", outcome: "" },
    { id: "preview-activity-3", company: "Mosaic Systems", role: "Frontend engineer", when: "Dec 12", outcome: "callback" },
    { id: "preview-activity-4", company: "Redwater Systems", role: "Data engineer", when: "Dec 9", outcome: "rejected" },
  ],
};

export const ACTIVITY_METRICS: readonly (readonly [ActivityMetric, string])[] = [
  ["applied", "Applied"],
  ["found", "Found"],
  ["replies", "Replies"],
];

export const ACTIVITY_OUTCOMES: readonly (readonly [ActivityOutcomeId, string])[] = [
  ["", "Pending"],
  ["callback", "Callback"],
  ["interview", "Interview"],
  ["offer", "Offer"],
  ["rejected", "Rejected"],
];

export const ACTIVITY_SOURCES: readonly (readonly [string, number, number])[] = [
  ["Greenhouse", 0.56, 1.1],
  ["Ashby", 0.2, 1.3],
  ["Lever (by hand)", 0.13, 0.7],
  ["Web search", 0.11, 0.6],
];
