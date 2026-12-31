// "Did you submit it?" (docs/adr/0065-take-over.md). A job is recorded as submitted only on your word, so saying that it
// did not go through takes a second press.
import { useState } from "react";
import { answerSubmit, type HandsFailure } from "../../api/client.ts";
import type { Job } from "../../api/types.ts";
import { kickFills } from "../../components/fills.ts";

const FAILED: { readonly [failure in HandsFailure]: string } = {
  moved: "Control moved to another device. Answer there, or submit it myself here first.",
  changed: "This job has moved on. The page shows where it is now.",
  lapsed: "Couldn’t save your answer. Try again.",
  invalid: "Couldn’t save your answer. Try again.",
  failed: "Couldn’t save your answer. Try again.",
};

export function SubmitQuestion({
  jobId,
  control,
  onAnswered,
  onNotYet,
}: {
  readonly jobId: string;
  // The control ID, on the device that has the form.
  readonly control?: string | undefined;
  readonly onAnswered: (job: Job) => void;
  readonly onNotYet: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<HandsFailure>();

  async function answer(said: "submitted" | "not_submitted"): Promise<void> {
    if (sending) return;
    setSending(true);
    setFailed(undefined);
    const body = control === undefined ? { answer: said } : { answer: said, control };
    const outcome = await answerSubmit(jobId, body, { signal: new AbortController().signal });
    setSending(false);
    if (!outcome.ok) {
      setFailed(outcome.failure);
      return;
    }
    onAnswered(outcome.value);
    kickFills();
  }

  return (
    <section className="card cardp stack ask" aria-label="Did you submit it?">
      <h2 className="h">Did you submit it?</h2>
      <p className="small">Don&rsquo;t press Submit again unless the employer&rsquo;s page says it failed.</p>
      {confirming ? (
        <>
          <p className="small">
            Say this only if the employer&rsquo;s page did not accept your application. Answering this wrongly can lead to
            applying twice.
          </p>
          <div className="row wrap">
            <button type="button" className="btn pri" aria-disabled={sending} onClick={() => { void answer("not_submitted"); }}>
              It didn&rsquo;t go through
            </button>
            <button type="button" className="btn sec" onClick={() => { setConfirming(false); }}>Back</button>
          </div>
        </>
      ) : (
        <div className="row wrap">
          <button type="button" className="btn pri" aria-disabled={sending} onClick={() => { void answer("submitted"); }}>
            Yes, I submitted it
          </button>
          <button type="button" className="btn sec" onClick={onNotYet}>Not yet</button>
          <button type="button" className="btn ghost" onClick={() => { setConfirming(true); }}>It didn&rsquo;t go through</button>
        </div>
      )}
      {failed === undefined ? null : <p role="alert" className="small">{FAILED[failed]}</p>}
    </section>
  );
}
