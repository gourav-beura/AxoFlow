import type { ChipTone } from "./Chip.tsx";
import type { IconName } from "./Icon.tsx";

export type StatusIcon = IconName | "dot";

export type JobStatus = {
  readonly label: string;
  readonly tone: ChipTone;
  readonly icon: StatusIcon;
  // The label is the API's activity text, which the card capitalizes with CSS only.
  readonly fromActivity: boolean;
};

// What the API says about a job's letter, as far as its status needs it.
export type Writing = {
  readonly state: "queued_before" | "writing" | "fact_check" | "reviewing" | "waiting_approval" | "approved" | "needs_you";
  readonly round: number;
  readonly blocked: string | null;
};

type Look = readonly [label: string, tone: ChipTone, icon: StatusIcon];

const STAGES: { readonly [stage: string]: Look } = {
  found: ["Found", "gray", "clock"],
  shortlisted: ["Shortlisted", "blue", "clock"],
  drafted: ["Drafted", "blue", "clock"],
  awaiting_approval: ["Waiting for your approval", "orange", "alert"],
  needs_you: ["Needs you", "orange", "alert"],
  with_you: ["With you", "orange", "alert"],
  ready: ["Ready", "gray", "clock"],
  submitting: ["Submitting", "blue", "dot"],
  waiting_code: ["Waiting for the email code", "blue", "clock"],
  filled: ["Dry run complete", "gray", "check"],
  submitted: ["Submitted", "green", "check"],
  confirmed: ["Confirmed", "green", "check"],
  saved: ["Saved", "gray", "clock"],
  skipped: ["Skipped", "gray", "x"],
  failed: ["Failed", "red", "x"],
};

const QUEUED: Look = ["Queued", "blue", "clock"];

// What a submitted or confirmed job shows once the employer has answered.
const OUTCOMES: { readonly [outcome: string]: Look } = {
  callback: ["Callback", "orange", "mail"],
  interview: ["Interview", "blue", "mail"],
  offer: ["Offer", "green", "mail"],
  rejected: ["Rejected", "red", "mail"],
};

// A job you added to the apply queue: shortlisted, and held, so nothing works on it. The API says which. A shortlisted
// job that is not held stays "Shortlisted".
export function isQueued(job: { readonly applyQueue?: string | undefined }): boolean {
  return job.applyQueue === "queued" || job.applyQueue === "queued_unlisted";
}

// A queued job that the last search did not list. It only warns: nothing is removed, moved or blocked. Home's card, the
// board's card and the job page all say this same sentence.
export const UNLISTED_WARNING = "Your last search didn't list it. The posting may have closed, or your answers changed.";

export function isUnlisted(job: { readonly applyQueue?: string | undefined }): boolean {
  return job.applyQueue === "queued_unlisted";
}

// Where a job's letter stands, in the card's words (docs/adr/0061-writer-and-reviewer.md). A job queued before letters
// were written stays "Queued". One that something stops says it waits, not that it is being written.
function writingLook(writing: Writing): Look | undefined {
  const blocked = writing.blocked !== null;
  switch (writing.state) {
    case "writing":
      if (blocked) return ["Waiting to write", "gray", "clock"];
      return writing.round > 1
        ? [`Back with findings, round ${String(writing.round)}`, "orange", "alert"]
        : ["Writing the letter", "blue", "dot"];
    case "fact_check":
      return blocked ? ["Waiting to check", "gray", "clock"] : ["Fact check", "blue", "dot"];
    case "reviewing":
      return ["Reviewer is checking", "blue", "dot"];
    case "waiting_approval":
      return STAGES.awaiting_approval;
    case "approved":
      return ["Approved. Nothing has been sent.", "green", "check"];
    case "needs_you":
      return STAGES.needs_you;
    default:
      return undefined;
  }
}

// A letter that is being written or checked now, so the pages that show it reload sooner.
export function isBeingWritten(job: { readonly writing?: Writing | null | undefined }): boolean {
  const writing = job.writing ?? undefined;
  return (
    writing !== undefined &&
    writing.blocked === null &&
    (writing.state === "writing" || writing.state === "fact_check" || writing.state === "reviewing")
  );
}

// A letter that waits for you to read it, or a job that needs you because of one.
export function waitsForReview(job: { readonly writing?: Writing | null | undefined }): boolean {
  return job.writing?.state === "waiting_approval" || job.writing?.state === "needs_you";
}

// A job you pressed Apply on, at any step: it can be taken back, and it is not one of the found matches.
export function inApplyQueue(job: { readonly applyQueue?: string | undefined }): boolean {
  return isQueued(job) || job.applyQueue === "started";
}

export function jobStatus(job: {
  readonly stage: string;
  readonly outcome: string | null;
  readonly activity: string | null;
  readonly applyQueue?: string | undefined;
  readonly writing?: Writing | null | undefined;
}): JobStatus {
  const written = job.writing ? writingLook(job.writing) : undefined;
  if (written !== undefined) {
    const [label, tone, icon] = written;
    return { label, tone, icon, fromActivity: false };
  }
  const answered = job.stage === "submitted" || job.stage === "confirmed" ? OUTCOMES[job.outcome ?? "pending"] : undefined;
  const look = isQueued(job) ? QUEUED : (answered ?? STAGES[job.stage]);
  if (look === undefined) throw new Error(`unknown stage: ${job.stage}`);
  const [label, tone, icon] = look;
  return job.activity === null || job.activity === ""
    ? { label, tone, icon, fromActivity: false }
    : { label: job.activity, tone, icon, fromActivity: true };
}

// A job being sent right now, which is what shows the live border and the working mascot.
export function isSubmitting(job: { readonly stage: string; readonly paused: boolean }): boolean {
  return job.stage === "submitting" && !job.paused;
}

// Saved, skipped and failed jobs are set aside: Home leaves them out, and the board shows them behind its switch.
export function isListed(job: { readonly stage: string }): boolean {
  return job.stage !== "saved" && job.stage !== "skipped" && job.stage !== "failed";
}
