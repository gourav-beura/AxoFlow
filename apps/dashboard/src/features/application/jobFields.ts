import type { Job, Posting } from "../../api/types.ts";
import type { Field } from "../../components/FieldList.tsx";

export function text(value: string | number | boolean | null): string {
  if (value === null) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

// A time in the reader's local format.
export function when(value: string): string {
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function payRange(salary: Posting["salary"]): string | null {
  if (salary === null || (salary.min === null && salary.max === null)) return null;
  const amounts = [salary.min, salary.max].filter((amount) => amount !== null).map((amount) => amount.toLocaleString());
  return `${amounts.join("–")} ${salary.currency}`;
}

const sentence = (value: string): string => value.charAt(0).toUpperCase() + value.slice(1);

// The rows of the Details card. A row with no value is left out.
export function jobFields(job: Job, salary: Posting["salary"] = null): readonly Field[] {
  const rows: readonly (readonly [string, string | null])[] = [
    ["Platform", job.platform],
    ["Source", job.source],
    ["Location", job.location],
    ["Remote", job.remote === null ? null : text(job.remote)],
    ["Pay range", payRange(salary)],
    ["Found", when(job.foundAt)],
    ["Updated", when(job.updatedAt)],
    ["Applied", job.submittedAt === null ? null : when(job.submittedAt)],
    ["Outcome", job.outcome === null ? null : sentence(job.outcome)],
    ["Reason", job.reason],
    ["Brief version", job.briefVersion === null ? null : String(job.briefVersion)],
  ];
  return rows.flatMap(([label, value]) => (value === null ? [] : [{ label, value }]));
}
