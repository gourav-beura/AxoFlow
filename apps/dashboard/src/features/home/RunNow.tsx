// "Run now" on Home: starts the same search of the company boards that the daily times start (docs/adr/0063-run-now.md).
// The list says whether a search runs and when a press will be accepted; this sends the press and says what came of
// it. The button is `aria-disabled` rather than `disabled`, so it keeps the focus when it changes to "Searching…".
import { useId, useState } from "react";
import { startSearch } from "../../api/client.ts";
import type { Pull } from "../../api/types.ts";
import { nextTime } from "../../components/PullStatus.tsx";

const MINUTE_MS = 60_000;

// Rounded up to the minute, so the time shown is never one at which the button is still off.
const wholeMinute = (value: string): string =>
  new Date(Math.ceil(Date.parse(value) / MINUTE_MS) * MINUTE_MS).toISOString();

type Press =
  | { readonly kind: "none" | "sending" | "failed" }
  // Accepted. `before` is the list the page showed at the press; the list that comes after it replaces that one.
  | { readonly kind: "started"; readonly before: Pull };

type Props = { readonly pull: Pull; readonly onStarted: () => void };

export function RunNow({ pull, onStarted }: Props) {
  const [press, setPress] = useState<Press>({ kind: "none" });
  const hintId = useId();

  if (!pull.on || !pull.titlesSaved) return null;

  // From the press until the list that follows it, the button says Searching…, so it does not return to Run now.
  const searching =
    pull.running !== null || press.kind === "sending" || (press.kind === "started" && press.before === pull);
  const off = searching || pull.againAt !== null;

  const start = async (): Promise<void> => {
    setPress({ kind: "sending" });
    const taken = await startSearch({ signal: new AbortController().signal });
    setPress(taken ? { kind: "started", before: pull } : { kind: "failed" });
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
