import { columnForJob, type StageAndOutcome } from "./columns.ts";

type Placed = StageAndOutcome & { readonly id: string };

// The jobs that were in another column before. A job that is new has moved from nowhere.
export function movedJobs(before: readonly Placed[], after: readonly Placed[]): ReadonlySet<string> {
  const columns = new Map(before.map((job) => [job.id, columnForJob(job)]));
  return new Set(
    after
      .filter((job) => {
        const column = columns.get(job.id);
        return column !== undefined && column !== columnForJob(job);
      })
      .map((job) => job.id),
  );
}
