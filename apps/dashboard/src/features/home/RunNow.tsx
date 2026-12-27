// "Run now" on Home: starts the same search of the company boards that the daily times start (docs/adr/0063-run-now.md).
// The list says whether a search runs and when a press will be accepted; this sends the press and says what came of
// it. The button is `aria-disabled` rather than `disabled`, so it keeps the focus when it changes to "Searching…".
import { useEffect, useId, useRef, useState } from "react";
import { startSearch } from "../../api/client.ts";
import type { Pull } from "../../api/types.ts";
import { nextTime } from "../../components/PullStatus.tsx";

const MINUTE_MS = 60_000;

// Rounded up to the minute, so the time shown is never one at which the button is still off.
const wholeMinute = (value: string): string =>
  new Date(Math.ceil(Date.parse(value) / MINUTE_MS) * MINUTE_MS).toISOString();

type Press =
  | { readonly kind: "none" | "sending" }
  // Answered. `before` is the list the page showed when the answer came; a list read after it replaces that one.
  | { readonly kind: "started" | "failed"; readonly before: Pull };

const NONE: Press = { kind: "none" };

// A list read after the press settles it. An accepted press is no longer said once a later list is read, since that
// list shows the search. A failed press stays true until a list shows a search that runs, or one that finished since
// the press.
function settles(press: Press, pull: Pull): boolean {
  if (press.kind !== "started" && press.kind !== "failed") return false;
  if (pull === press.before) return false;
  return press.kind === "started" || pull.running !== null || pull.lastFinished?.at !== press.before.lastFinished?.at;
}

type Props = { readonly pull: Pull; readonly onStarted: () => void };

export function RunNow({ pull, onStarted }: Props) {
  const [stored, setStored] = useState<Press>(NONE);
  const hintId = useId();
  // The list the page shows now. A press that is answered takes it as the list it began with.
  const latest = useRef(pull);
  useEffect(() => {
    latest.current = pull;
  });
  // Forgotten during the render that shows the list that settles it, so no frame shows the old failure.
  const press = settles(stored, pull) ? NONE : stored;
  if (press !== stored) setStored(press);

  if (!pull.on || !pull.titlesSaved) return null;

  // From the press until the list that follows it, the button says Searching…, so it does not return to Run now.
  const searching =
    pull.running !== null || press.kind === "sending" || (press.kind === "started" && press.before === pull);
  const off = searching || pull.againAt !== null;

  const start = async (): Promise<void> => {
    setStored({ kind: "sending" });
    const taken = await startSearch({ signal: new AbortController().signal });
    const before = latest.current;
    setStored(taken ? { kind: "started", before } : { kind: "failed", before });
    onStarted();
  };

  // Why the button is off: the search's length while it runs, else the time it can be pressed again. A wait that ends
  // at the next scheduled search says that search's start, since the press is accepted only after it.
  const hint = searching
    ? "This takes about 20 minutes. You can leave this page."
    : pull.againAt === null
      ? null
      : pull.againAt === pull.nextAt
        ? `The next search starts at ${nextTime(wholeMinute(pull.againAt))}.`
        : `You can search again at ${nextTime(wholeMinute(pull.againAt))}.`;

  return (
    <div className="run-now">
      <button
        type="button"
        className="btn sec"
        aria-busy={searching}
        aria-disabled={off}
        aria-describedby={hint === null ? undefined : hintId}
        onClick={() => {
          if (!off) void start();
        }}
      >
        {searching ? "Searching…" : "Run now"}
      </button>
      {hint === null ? null : <span id={hintId} className="small">{hint}</span>}
      {press.kind === "failed" && !searching ? (
        <span role="alert" className="bad">Couldn&rsquo;t start the search. Try again.</span>
      ) : null}
      {/* Said once, after the press. A reload of the list says nothing here. */}
      <span className="sr" aria-live="polite">{press.kind === "started" ? "Searching for jobs." : ""}</span>
    </div>
  );
}
