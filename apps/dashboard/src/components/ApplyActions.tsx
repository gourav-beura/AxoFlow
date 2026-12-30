import { Link } from "react-router";
import type { ApplyQueue, QueueJob } from "./applyQueue.ts";
import { StatusChip } from "./Chip.tsx";
import { inApplyQueue, jobStatus, waitsForReview } from "./jobStatus.ts";

// The end of a card's footer, and the job page's line above its tabs: Apply for a job that can be added, Take back for one you added, Review when its letter waits
// for you, and the status chip for any other. On a Home card the status sits in the header, Review and Take back are quiet, and Apply is the only primary. With no
// `queue`, which is a sample build, there is no button. The button stays the same element from Apply to Take back, so it keeps the focus.
export function ApplyActions<J extends QueueJob>({
  job,
  name,
  title,
  queue,
  to,
  place = "page",
}: {
  readonly job: J;
  readonly name: string;
  readonly title: string;
  readonly queue: ApplyQueue<J> | undefined;
  // The job's page.
  readonly to: string;
  readonly place?: "page" | "card";
}) {
  const card = place === "card";
  if (waitsForReview(job)) {
    return (
      <span className="jc-acts">
        {card ? null : <StatusChip status={jobStatus(job)} />}
        <Link className={card ? "btn sec" : "btn pri apply"} to={to} aria-label={`Review ${title} at ${name}`}>
          Review
        </Link>
      </span>
    );
  }
  const queued = inApplyQueue(job);
  // A form you took over and have not answered for is neither filled again nor taken back.
  if (job.takeOver === "open" || job.takeOver === "asked") {
    return (
      <span className="jc-acts">
        {card ? null : <StatusChip status={jobStatus(job)} />}
        <Link className="small textlink" to={to}>{job.takeOver === "asked" ? "Did you submit it?" : "You took over the form"}</Link>
      </span>
    );
  }
  // Once you say you submitted it, Apply and Take back stay off, whatever the queue still says.
  if (job.takeOver === "submitted") {
    return card ? null : <StatusChip status={jobStatus(job)} />;
  }
  if (!queued && (job.applyQueue !== "can_add" || queue === undefined)) {
    return card ? null : <StatusChip status={jobStatus(job)} />;
  }
  const sending = queue?.busy.get(job.id);
  const move = sending ?? (queued ? "take-back" : "queue");
  const idle = move === "queue" ? "Apply" : "Take back";
  const busy = move === "queue" ? "Adding" : "Taking back";
  const label = sending === undefined ? idle : busy;
  return (
    <span className="jc-acts">
      {!card && queued ? <StatusChip status={jobStatus(job)} /> : null}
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
