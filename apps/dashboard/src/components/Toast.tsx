// The prototype's toast, for failures that stay until they are dismissed or replaced.
export function Toast({
  messages,
  onDismiss,
}: {
  // Each with the job it is about.
  readonly messages: readonly { readonly jobId: string; readonly text: string }[];
  // `keyboard`: the button was pressed with a key, so the focus has to be somewhere you can see.
  readonly onDismiss: (job: string, keyboard: boolean) => void;
}) {
  const job = messages.at(-1)?.jobId;
  if (job === undefined) return null;
  return (
    <div className="toastbox">
      <div className="toast" role="alert">
        <span className="toast-text">
          {messages.map((message) => <span key={message.jobId}>{message.text}</span>)}
        </span>
        {/* A click that a key made has no count. */}
        <button type="button" data-job={job} onClick={(event) => { onDismiss(job, event.detail === 0); }}>Dismiss</button>
      </div>
    </div>
  );
}
