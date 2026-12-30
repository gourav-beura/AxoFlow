import { isListed } from "../../components/jobStatus.ts";
import {
  BOARD_COLUMNS,
  columnForJob,
  type BoardColumn,
  type StageAndOutcome,
} from "../../components/jobColumn.ts";

export { BOARD_COLUMNS, columnForJob };
export type { BoardColumn, StageAndOutcome };

// Board columns follow ARCHITECTURE.md. The API sends stage and outcome, never a column.
export const FILTER_COLUMNS = ["Saved", "Skipped", "Failed"] as const;

export type FilterColumn = (typeof FILTER_COLUMNS)[number];
export type Column = BoardColumn | FilterColumn;

export const onDefaultBoard: (job: { stage: string }) => boolean = isListed;

export function columnsToShow(includeHidden: boolean): readonly Column[] {
  return includeHidden ? [...BOARD_COLUMNS, ...FILTER_COLUMNS] : BOARD_COLUMNS;
}
