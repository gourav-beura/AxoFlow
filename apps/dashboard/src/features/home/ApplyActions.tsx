import { Link } from "react-router";
import type { Job } from "../../api/types.ts";
import { StatusChip } from "../../components/Chip.tsx";
import { inApplyQueue, jobStatus, waitsForReview } from "../../components/jobStatus.ts";
import type { ApplyQueue } from "./applyQueue.ts";

// The end of a card's footer: Apply for a job that can be added, the chip with Take back for one you added, the chip
// with Review when its letter waits for you, and the status chip for any other. With no `queue`, which is a sample build, there is no button. The button stays the same
// element from Apply to Take back, so it keeps the focus.
export function ApplyActions({
  job,
  name,
  title,
  queue,
  to,
}: {
  readonly job: Job;
  readonly name: string;
  readonly title: string;
  readonly queue: ApplyQueue | undefined;
  // The job's page.
  readonly to: string;
}) {
  if (waitsForReview(job)) {
    return (
      <span className="jc-acts">
        <StatusChip status={jobStatus(job)} />
        <Link className="btn pri apply" to={to} aria-label={`Review ${title} at ${name}`}>
          Review
        </Link>
      </span>
    );
  }
  const queued = inApplyQueue(job);
  if (!queued && (job.applyQueue !== "can_add" || queue === undefined)) return <StatusChip status={jobStatus(job)} />;
  const sending = queue?.busy.get(job.id);
  const move = sending ?? (queued ? "take-back" : "queue");
  const idle = move === "queue" ? "Apply" : "Take back";
  const busy = move === "queue" ? "Adding" : "Taking back";
  const label = sending === undefined ? idle : busy;
  return (
    <span className="jc-acts">
      {queued ? <StatusChip status={jobStatus(job)} /> : null}
      {queued ? <span className="small">Not applied yet</span> : null}
      {queue === undefined ? null : (
        <button
          type="button"
          className={move === "queue" ? "btn pri apply" : "btn sec takeback"}
          data-job={job.id}
          aria-label={move === "queue" ? `${label} to ${title} at ${name}` : `${label} ${title} at ${name}`}
          aria-disabled={sending !== undefined}
          onKeyDown={(event) => {
            // A key held down must not press Take back once Apply has turned into it.
            if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
          }}
          onClick={(event) => {
            // Nor may the second click of a double click.
            if (event.detail > 1) return;
            queue.press(job, move);
          }}
        >
          {label}
        </button>
      )}
    </span>
  );
}
