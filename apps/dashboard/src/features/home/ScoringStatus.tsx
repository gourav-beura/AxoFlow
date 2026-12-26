// Home's line under the search line about match scores: why there are none, how far they are, and the button that
// scores the out-of-date ones again. It is not a live region, so the 30-second refresh does not interrupt.
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { refreshScores } from "../../api/client.ts";
import type { Scoring } from "../../api/types.ts";
import { focusLeft } from "../../components/LoadStatus.tsx";
import { Counter } from "../../components/react-bits/Counter.tsx";

const TIME: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };

const clock = (value: string | null): string => (value === null ? "later" : new Date(value).toLocaleTimeString(undefined, TIME));

const jobs = (count: number) => (
  <>
    <Counter value={count} /> {count === 1 ? "job" : "jobs"}
  </>
);

// The sentence for where scoring stands, or nothing when every job is scored.
function Standing({ scoring }: { readonly scoring: Scoring }) {
  const { state, sent, waiting, nextAt } = scoring;
  if (state === "off") return <p>Match scores are off on this server.</p>;
  if (state === "working") {
    return sent > 0 ? (
      <p>
        Scoring {jobs(sent)}, <Counter value={waiting} /> waiting. This can take a few hours.
      </p>
    ) : (
      <p>
        {jobs(waiting)} {waiting === 1 ? "waits" : "wait"} to be scored. This can take a few hours.
      </p>
    );
  }
  if (state === "limit_reached") {
    return (
      <p>
        Today&rsquo;s $1 limit for match scores is reached. {jobs(waiting)} {waiting === 1 ? "waits" : "wait"} until{" "}
        {clock(nextAt)}.
      </p>
    );
  }
  if (state === "unavailable") {
    return (
      <p>Match scores are paused because Claude didn&rsquo;t answer or refused the request. Next try: {clock(nextAt)}.</p>
    );
  }
  return null;
}

// What the update button is for. `stale` also counts jobs that failed and never had a score, so the sentence about
// changed inputs is used only when the list holds none.
function Older({ count, anyFailed }: { readonly count: number; readonly anyFailed: boolean }) {
  if (anyFailed) {
    return (
      <span>
        {jobs(count)} {count === 1 ? "has" : "have"} an older score or couldn&rsquo;t be scored.
      </span>
    );
  }
  return (
    <span>
      <Counter value={count} /> {count === 1 ? "score is" : "scores are"} from before your profile, answers or the posting
      changed.
    </span>
  );
}

type Props = { readonly scoring: Scoring; readonly anyFailed: boolean; readonly onUpdated: () => void };

export function ScoringStatus({ scoring, anyFailed, onUpdated }: Props) {
  const [send, setSend] = useState<"ready" | "sending" | "failed">("ready");
  // The line stays while it holds the focus, so the button can go without the focus falling to the page.
  const [held, setHeld] = useState(false);
  const line = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (held && document.activeElement === document.body) line.current?.focus({ preventScroll: true });
  });

  if (scoring.state === "needs_profile") {
    return (
      <div className="note board-note score-line">
        <div>Save your profile to get match scores.</div>
        <Link to="/profile" className="btn pri">Open profile</Link>
      </div>
    );
  }

  const older = scoring.state === "off" ? 0 : scoring.stale;
  if (scoring.state === "idle" && older === 0 && !held) return null;

  const update = async (): Promise<void> => {
    if (send === "sending") return;
    setSend("sending");
    const taken = await refreshScores({ signal: new AbortController().signal });
    setSend(taken ? "ready" : "failed");
    if (taken) onUpdated();
  };

  return (
    <div
      ref={line}
      tabIndex={-1}
      className="small pull-line score-line"
      onFocus={() => { setHeld(true); }}
      onBlur={(event) => {
        // A move from the line to its own button is not leaving it.
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        if (focusLeft(event)) setHeld(false);
      }}
    >
      <Standing scoring={scoring} />
      {older > 0 ? (
        <p className="score-older">
          <Older count={older} anyFailed={anyFailed} />
          <button
            type="button"
            className="btn sec"
            aria-disabled={send === "sending"}
            onClick={() => { void update(); }}
          >
            Update {older} {older === 1 ? "score" : "scores"}
          </button>
          {send === "failed" ? <span role="alert" className="bad">Couldn&rsquo;t update. Try again.</span> : null}
        </p>
      ) : scoring.state === "idle" ? (
        <p>Match scores are up to date.</p>
      ) : null}
    </div>
  );
}
