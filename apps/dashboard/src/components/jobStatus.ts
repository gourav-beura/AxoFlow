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

export function jobStatus(job: {
  readonly stage: string;
  readonly outcome: string | null;
  readonly activity: string | null;
  readonly applyQueue?: string | undefined;
}): JobStatus {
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
