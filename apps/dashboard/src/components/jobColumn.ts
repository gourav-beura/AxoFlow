// Board columns follow ARCHITECTURE.md. The API sends stage and outcome, never a column.
export const BOARD_COLUMNS = ["Found", "Preparing", "Needs you", "Ready", "Applied", "Replies"] as const;

export type BoardColumn = (typeof BOARD_COLUMNS)[number];

export type StageAndOutcome = {
  stage: string;
  outcome: string | null;
};

export function columnForJob(job: StageAndOutcome): BoardColumn | "Saved" | "Skipped" | "Failed" {
  switch (job.stage) {
    case "found":
      return "Found";
    case "shortlisted":
    case "drafted":
      return "Preparing";
    case "awaiting_approval":
    case "needs_you":
    case "with_you":
      return "Needs you";
    case "ready":
    case "submitting":
    case "waiting_code":
    case "filled":
      return "Ready";
    case "submitted":
    case "confirmed":
      return job.outcome === "pending" ? "Applied" : "Replies";
    case "saved":
      return "Saved";
    case "skipped":
      return "Skipped";
    case "failed":
      return "Failed";
    default:
      throw new Error(`unknown stage: ${job.stage}`);
  }
}

export function waitingOnBoard(job: StageAndOutcome): boolean {
  return columnForJob(job) === "Needs you";
}
