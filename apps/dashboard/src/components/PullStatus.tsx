// Where the search of the company boards stands, on Home and the board: one quiet line, or one note when something
// is needed from you. It is not a live region, so the 30-second refresh does not interrupt a screen reader.
import { useState } from "react";
import { Link } from "react-router";
import { focusLeft } from "./LoadStatus.tsx";
import { Counter } from "./react-bits/Counter.tsx";

// The fields of the list's "pull" that the line shows.
export type SearchState = {
  readonly on: boolean;
  readonly titlesSaved: boolean;
  readonly searched: boolean;
  readonly running: { readonly boardsRead: number; readonly boards: number } | null;
  readonly lastFinished: {
    readonly at: string;
    readonly boardsRead: number;
    readonly boards: number;
    // Null when that search did not begin with the account's answers now.
    readonly newJobs: number | null;
  } | null;
  readonly nextAt: string;
  readonly leftOutByLocation: number;
};

// The source of a job that the search found for this account. The API names it for every such job, also when the
// posting behind it was first added by hand, so a page can count the found jobs by it.
export const FOUND_SOURCE = "company board";

const TIME: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };
const DATE_TIME: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", ...TIME };

const dateTime = (value: string): string => new Date(value).toLocaleString(undefined, DATE_TIME);

// The next search's time, with its date when that is another day.
export function nextTime(value: string): string {
  const at = new Date(value);
  return at.toDateString() === new Date().toDateString()
    ? at.toLocaleTimeString(undefined, TIME)
    : at.toLocaleString(undefined, DATE_TIME);
}

const count = (value: number): string => value.toLocaleString();

// The Counter writes no thousands separator, so a larger number is plain text.
const boardsRead = (value: number) => (value < 1000 ? <Counter value={value} /> : count(value));

// Opens the profile at the application answers. The profile page reads this from the address's state, and then puts
// the focus on the section's button.
function AnswersLink({ label, className }: { readonly label: string; readonly className?: string }) {
  return (
    <Link to="/profile" state={{ answers: true }} className={className}>
      {label}
    </Link>
  );
}

// `matches`: whether the list holds a job the search found.
export function PullStatus({ pull, matches }: { readonly pull: SearchState; readonly matches: boolean }) {
  // The line with the link stays while the link has the focus, so a refresh that needs it no more does not drop the
  // focus to the page.
  const [linkFocused, setLinkFocused] = useState(false);
  if (!pull.on) return <p className="small pull-line">Automatic job search is off on this server.</p>;
  if (!pull.titlesSaved) {
    return (
      <div className="note board-note">
        <div>
          No job titles saved. Add the titles you want, and AxoFlow looks for matching jobs three times a day.
        </div>
        <AnswersLink label="Add job titles" className="btn pri" />
      </div>
    );
  }
  const { running, lastFinished, leftOutByLocation } = pull;
  // No search has used the answers this account has now on every board, so nothing is said about what they match.
  const unsearched = !pull.searched && (running !== null || lastFinished !== null);
  // A search that added jobs for this account says so, and the jobs are not listed as no match.
  const none = !unsearched && running === null && lastFinished !== null && !matches && (lastFinished.newJobs ?? 0) === 0;
  return (
    <div className="small pull-line">
      {running !== null ? (
        <p>
          Looking for jobs: {boardsRead(running.boardsRead)} of {count(running.boards)} company boards read.
        </p>
      ) : lastFinished !== null ? (
        <p>
          Last search finished {dateTime(lastFinished.at)}. {count(lastFinished.boardsRead)} of{" "}
          {count(lastFinished.boards)} company boards read. Next: {nextTime(pull.nextAt)}.
        </p>
      ) : (
        <p>The first search starts in about a minute.</p>
      )}
      {running === null && lastFinished !== null && lastFinished.newJobs !== null ? (
        <p>
          {lastFinished.newJobs === 0
            ? "No new jobs matched."
            : `${count(lastFinished.newJobs)} new ${lastFinished.newJobs === 1 ? "job" : "jobs"} matched.`}
        </p>
      ) : null}
      {unsearched ? (
        <p>
          It began before your answers were last saved, so it has not searched every board with them. The next search will.
        </p>
      ) : null}
      {none || leftOutByLocation > 0 || linkFocused ? (
        <p
          onFocus={() => { setLinkFocused(true); }}
          onBlur={(event) => { if (focusLeft(event)) setLinkFocused(false); }}
        >
          {none ? "No open jobs match your answers. " : null}
          {leftOutByLocation > 0
            ? `${count(leftOutByLocation)} ${leftOutByLocation === 1 ? "job with your titles was" : "jobs with your titles were"} left out by location. `
            : null}
          <AnswersLink label="Edit answers" />
        </p>
      ) : null}
    </div>
  );
}
