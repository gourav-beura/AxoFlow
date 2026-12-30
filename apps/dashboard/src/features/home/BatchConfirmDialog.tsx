import { useEffect, useId, useRef } from "react";
import type { Job } from "../../api/types.ts";
import { platformName } from "../../components/homeFilter.ts";

export function BatchConfirmDialog({
  jobs,
  onCancel,
  onConfirm,
}: {
  readonly jobs: readonly Job[];
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const confirmed = useRef(false);
  const titleId = useId();

  useEffect(() => {
    if (dialog.current?.open === false) dialog.current.showModal();
    cancelButton.current?.focus();
  }, []);

  const count = jobs.length;
  return (
    <dialog
      ref={dialog}
      className="card confirm-batch"
      aria-labelledby={titleId}
      onClose={() => {
        if (!confirmed.current) onCancel();
      }}
    >
      <div className="confirm-head">
        <h2 id={titleId} className="h">Apply to {count} jobs?</h2>
        <p className="small">
          AxoFlow will queue each job to write its cover letter and start filling any fillable Greenhouse form. Nothing is submitted.
        </p>
      </div>
      <ul className="confirm-list">
        {jobs.map((job) => (
          <li key={job.id}>
            <b>{job.company ?? platformName(job.platform)}</b>
            <span className="small">{job.title}</span>
          </li>
        ))}
      </ul>
      <div className="confirm-foot">
        <button
          ref={cancelButton}
          type="button"
          className="btn sec"
          onClick={() => { dialog.current?.close(); }}
        >
          Cancel
        </button>
        <button
          type="button"
          className="btn pri"
          onClick={() => {
            confirmed.current = true;
            dialog.current?.close();
            onConfirm();
          }}
        >
          Apply to {count} jobs
        </button>
      </div>
    </dialog>
  );
}
