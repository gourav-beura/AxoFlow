// What Filling now says about each fill, from the list the API answered (docs/adr/0062-live-filling.md).
import type { FillRow } from "../../api/types.ts";
import { needsYou, ordinal } from "../../components/fills.ts";
import { STEPS } from "../../components/fillSteps.ts";

// With more rows than this, the rest wait behind "Show all".
export const SHOWN_ROWS = 6;

// Those that need you come first. The others keep the API's order, the newest press first.
export const needsFirst = (rows: readonly FillRow[]): readonly FillRow[] => [
  ...rows.filter(needsYou),
  ...rows.filter((row) => !needsYou(row)),
];

// The step of an open fill that is not typing: it has words, where typing counts fields.
export const stepText = (row: FillRow): string | undefined =>
  (row.state === "filling" || row.state === "opening") && row.step !== null && row.step !== "filling"
    ? STEPS[row.step]
    : undefined;

// The state in words, for every state but typing, which counts.
export function rowText(row: FillRow): string {
  if (row.question) return "Did you submit it?";
  if (row.state === "taken_over") return row.connected ? "You’re in control" : "Held for you";
  if (row.state === "waiting") {
    return row.position === null ? "Waiting" : `Waiting, ${ordinal(row.position)} in line`;
  }
  if (row.state === "opening") return stepText(row) ?? "Opening the form";
  if (row.state === "pausing") return "Pausing";
  if (row.state === "paused") return "Paused";
  if (row.state === "needs_you") return "Needs you";
  if (row.state === "done") {
    if (row.verdict === "complete") return "The form is complete";
    if (row.verdict === "approved") return "Filled and approved";
    return row.verdict === "needs_you" ? "Needs you" : "Filled";
  }
  if (row.state === "ended") return "Stopped filling";
  return stepText(row) ?? "Filling";
}
