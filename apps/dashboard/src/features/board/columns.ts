// Board columns follow ARCHITECTURE.md. The API sends stage and outcome, never a column.
export const BOARD_COLUMNS = ["Found", "Preparing", "Needs you", "Ready", "Applied", "Replies"] as const;
export const FILTER_COLUMNS = ["Saved", "Skipped", "Failed"] as const;

export type BoardColumn = (typeof BOARD_COLUMNS)[number];
export type FilterColumn = (typeof FILTER_COLUMNS)[number];
export type Column = BoardColumn | FilterColumn;

export type StageAndOutcome = {
  stage: string;
  outcome: string | null;
};

export function onDefaultBoard(job: { stage: string }): boolean {
  return job.stage !== "saved" && job.stage !== "skipped" && job.stage !== "failed";
}

export function columnForJob(job: StageAndOutcome): Column {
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

export function columnsToShow(includeHidden: boolean): readonly Column[] {
  return includeHidden ? [...BOARD_COLUMNS, ...FILTER_COLUMNS] : BOARD_COLUMNS;
}
