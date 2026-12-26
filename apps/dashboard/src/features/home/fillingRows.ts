// What Filling now says about each fill, from the list the API answered (docs/adr/0062-live-filling.md).
import type { FillRow } from "../../api/types.ts";
import { ordinal } from "../../components/fills.ts";

// With more rows than this, the rest wait behind "Show all".
export const SHOWN_ROWS = 6;

// Those that need you come first. The others keep the API's order, the newest press first.
export const needsFirst = (rows: readonly FillRow[]): readonly FillRow[] => [
  ...rows.filter((row) => row.state === "needs_you"),
  ...rows.filter((row) => row.state !== "needs_you"),
];

// The state in words, for every state but filling, which counts.
export function rowText(row: FillRow): string {
  if (row.state === "waiting") {
    return row.position === null ? "Waiting" : `Waiting, ${ordinal(row.position)} in line`;
  }
  if (row.state === "opening") return "Opening the form";
  if (row.state === "pausing") return "Pausing";
  if (row.state === "paused") return "Paused";
  if (row.state === "needs_you") return "Needs you";
  if (row.state === "done") return "Contact details in";
  if (row.state === "ended") return "Stopped filling";
  return "Filling";
}
