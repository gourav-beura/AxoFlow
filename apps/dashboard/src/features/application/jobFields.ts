import type { Job } from "../../api/load.ts";
import type { Field } from "../../components/FieldList.tsx";

export function text(value: string | number | boolean | null): string {
  if (value === null) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

export function jobFields(job: Job): readonly Field[] {
  return [
    { label: "Id", value: job.id },
    { label: "Company", value: text(job.company) },
    { label: "Title", value: text(job.title) },
    { label: "Platform", value: job.platform },
    { label: "Source", value: job.source },
    { label: "Location", value: text(job.location) },
    { label: "Remote", value: text(job.remote) },
    { label: "Score", value: text(job.score) },
    { label: "Stage", value: job.stage },
    { label: "Paused", value: text(job.paused) },
    { label: "Guided", value: text(job.guided) },
    { label: "Activity", value: text(job.activity) },
    { label: "Reason", value: text(job.reason) },
    { label: "Flags", value: job.flags.length === 0 ? "—" : job.flags.join(", ") },
    { label: "Outcome", value: text(job.outcome) },
    { label: "Found", value: job.foundAt },
    { label: "Updated", value: job.updatedAt },
    { label: "Submitted", value: text(job.submittedAt) },
  ];
}

export function heading(job: Job): string {
  const parts = [job.company, job.title].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(" · ") : job.platform;
}
