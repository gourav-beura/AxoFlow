// The line beside Apply that says what a press does, on Home and on the job page (docs/adr/0064-fill-the-whole-form.md).
import { useEffect, useState } from "react";
import type { QueueJob } from "./applyQueue.ts";
import { useFillRows } from "./fillsHooks.ts";

export const APPLY_NOTE =
  "Writes your letter and fills the fields of the employer's form that your profile, saved answers, résumé and letter " +
  "can answer. The form's questions and the profile fields it may use go to Claude. The employer's page may see what " +
  "is typed, and receives your résumé file. AxoFlow submits nothing: you can take over the form and submit it yourself.";

// How long after a failed read the line is asked for again.
const ASK_AGAIN_MS = 5_000;

// Shown only where the server would fill this account's forms: the offer of a job not applied to yet says so. A read
// that failed is tried again, and a job that cannot be filled is passed over for the next one.
export function ApplyNote({ 
  jobs,
  ask,
}: {
  readonly jobs: readonly QueueJob[];
  // Reads one job's fill. The page passes it in, since only src/api may ask.
  readonly ask: (
    id: string,
    options: { readonly signal: AbortSignal },
  ) => Promise<{ readonly ok: true; readonly value: { readonly offer: string } } | { readonly ok: false }>;
}) {
  const watched = useFillRows() !== undefined;
  const [passed, setPassed] = useState<readonly string[]>([]);
  const sample = jobs.find(
    (job) => job.platform.toLowerCase() === "greenhouse" && job.applyQueue === "can_add" && !passed.includes(job.id),
  )?.id;
  const [fills, setFills] = useState(false);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (!watched || fills || sample === undefined) return undefined;
    const abort = new AbortController();
    let again: number | undefined;
    void ask(sample, { signal: abort.signal }).then((outcome) => {
      if (abort.signal.aborted) return;
      if (!outcome.ok) again = window.setTimeout(() => { setAsked((count) => count + 1); }, ASK_AGAIN_MS);
      else if (outcome.value.offer === "not_supported") setPassed((ids) => [...ids, sample]);
      else setFills(outcome.value.offer === "not_applied" || outcome.value.offer === "can_start");
    });
    return () => {
      abort.abort();
      window.clearTimeout(again);
    };
  }, [watched, fills, sample, asked, ask]);
  // With no job left that could be added, a press of Apply would type nothing.
  if (!fills || sample === undefined) return null;
  return <p className="small apply-note">{APPLY_NOTE}</p>;
}
