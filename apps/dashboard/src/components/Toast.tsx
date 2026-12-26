// The prototype's toast, for a failure that stays until it is dismissed or replaced.
export function Toast({
  text,
  onDismiss,
  job,
}: {
  readonly text: string;
  readonly onDismiss: () => void;
  // The job the message is about. Home gives its link the focus when the button goes.
  readonly job: string;
}) {
  return (
    <div className="toastbox">
      <div className="toast" role="alert">
        <span>{text}</span>
        <button type="button" data-job={job} onClick={onDismiss}>Dismiss</button>
      </div>
    </div>
  );
}
