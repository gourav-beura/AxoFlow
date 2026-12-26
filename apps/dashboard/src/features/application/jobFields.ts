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
  if (salary === null) return null;
  const { min, max, currency } = salary;
  // With one end missing the row says which end it has, so a floor or a ceiling is not read as the pay.
  if (min === null) return max === null ? null : `Up to ${max.toLocaleString()} ${currency}`;
  if (max === null) return `From ${min.toLocaleString()} ${currency}`;
  return `${min.toLocaleString()}–${max.toLocaleString()} ${currency}`;
}

const sentence = (value: string): string => value.charAt(0).toUpperCase() + value.slice(1);

// The rows of the Details card. A row with no value is left out.
export function jobFields(
  job: Job,
  salary: Posting["salary"] = null,
  postedAt: Posting["postedAt"] = null,
): readonly Field[] {
  const rows: readonly (readonly [string, string | null])[] = [
    ["Platform", job.platform],
    ["Source", job.source],
    ["Location", job.location],
    ["Remote", job.remote === null ? null : text(job.remote)],
    ["Pay range", payRange(salary)],
    ["Posted", postedAt === null ? null : when(postedAt)],
    ["Found", when(job.foundAt)],
    ["Updated", when(job.updatedAt)],
    ["Applied", job.submittedAt === null ? null : when(job.submittedAt)],
    ["Outcome", job.outcome === null ? null : sentence(job.outcome)],
    ["Reason", job.reason],
    ["Brief version", job.briefVersion === null ? null : String(job.briefVersion)],
  ];
  return rows.flatMap(([label, value]) => (value === null ? [] : [{ label, value }]));
}
