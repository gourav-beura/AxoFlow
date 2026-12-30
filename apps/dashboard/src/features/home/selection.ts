import type { Job } from "../../api/types.ts";
import type { ApplyQueue } from "../../components/applyQueue.ts";
import { inApplyQueue, waitsForReview } from "../../components/jobStatus.ts";

// Dashboard cap for one batch Apply press.
export const BATCH_CAP = 10;

// Eligible for Home selection: the exact set that offers Apply (never queued, waiting, taken over, or submitted).
export function isSelectable(job: Job, queue: ApplyQueue<Job> | undefined): boolean {
  return (
    queue !== undefined &&
    job.applyQueue === "can_add" &&
    !waitsForReview(job) &&
    !inApplyQueue(job) &&
    job.takeOver !== "open" &&
    job.takeOver !== "asked" &&
    job.takeOver !== "submitted"
  );
}

// Selected jobs in Home's display order: visible matching jobs first, then selected jobs hidden by filters.
export function orderedSelection(
  selected: ReadonlySet<string>,
  matching: readonly Job[],
  listed: readonly Job[],
): readonly Job[] {
  const seen = new Set<string>();
  const ordered: Job[] = [];
  for (const job of matching) {
    if (selected.has(job.id)) {
      seen.add(job.id);
      ordered.push(job);
    }
  }
  for (const job of listed) {
    if (selected.has(job.id) && !seen.has(job.id)) {
      ordered.push(job);
    }
  }
  return ordered;
}

// Why a listed job has no checkbox, in a few words. Empty when it is selectable or the page is a sample build.
export function ineligibleReason(job: Job, queue: ApplyQueue<Job> | undefined): string {
  if (queue === undefined || isSelectable(job, queue)) return "";
  if (job.takeOver === "submitted") return "Submitted";
  if (job.takeOver === "open" || job.takeOver === "asked") return "Taken over";
  if (inApplyQueue(job)) return "Queued";
  if (waitsForReview(job)) return "Waiting for review";
  if (job.applyQueue === "not_offered") return "Can't be added";
  return "";
}
