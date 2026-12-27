// Home's list of the forms being filled, the switch for the sound and the notification, and the line beside Apply that
// says what a press does. The live page passes them in, so a sample build holds none of them.
import { useEffect, useState, useSyncExternalStore } from "react";
import { Link } from "react-router";
import { controlFill, getFill } from "../../api/client.ts";
import type { FillRow, Job } from "../../api/types.ts";
import { isOpenFill, kickFills } from "../../components/fills.ts";
import { alertsChoice, chooseAlerts, subscribeAlerts, type AlertsChoice } from "../../components/fillsAlerts.ts";
import { useKeptPress } from "../../components/fillsFocus.ts";
import { useFillRows } from "../../components/fillsHooks.ts";
import { homeFilters, homeJobHref } from "../../components/homeFilter.ts";
import { Counter } from "../../components/react-bits/Counter.tsx";
import { needsFirst, rowText, SHOWN_ROWS } from "./fillingRows.ts";

export const APPLY_NOTE =
  "Writes your letter and types your name, email, phone and links into the employer's form. Nothing is submitted. " +
  "The employer's page may see what is typed.";

function State({ row }: { readonly row: FillRow }) {
  if (row.state !== "filling") return <>{rowText(row)}</>;
  return (
    <>
      Filling <Counter value={row.filled} /> of {row.total}
    </>
  );
}

// One fill of one job: a new fill of the same job is another.
const fillKey = (row: FillRow): string => `${row.jobId}@${row.startedAt}`;
const nameOf = (row: FillRow): string => [row.company, row.title].filter((part) => part !== null).join(", ") || "A job";
// How long after a failed read the line beside Apply is asked for again.
const ASK_AGAIN_MS = 5_000;

export function FillingList({
  rows,
  search,
  choice,
  stopping,
  failed,
  onChoose,
  onStop,
}: {
  readonly rows: readonly FillRow[];
  // Home's query, kept in each link for the way back.
  readonly search: string;
  readonly choice: AlertsChoice;
  // The fills whose Stop has been pressed, by `fillKey`, and the name of one whose Stop failed.
  readonly stopping: ReadonlySet<string>;
  readonly failed?: string | undefined;
  readonly onChoose: (on: boolean) => void;
  readonly onStop: (row: FillRow) => void;
}) {
  const [all, setAll] = useState(false);
  // A row's Stop leaves focus on its row, and "Show all" on the first row it brought.
  const { ref: keptRef, onFocus, onBlur } = useKeptPress<HTMLElement>((list, gone) => {
    const id = gone.getAttribute("data-stop");
    const links = [...list.querySelectorAll("a")];
    return id === null ? links[SHOWN_ROWS] : links.find((link) => link.getAttribute("data-fill") === id);
  });
  if (rows.length === 0) return null;
  const sorted = needsFirst(rows);
  const shown = all ? sorted : sorted.slice(0, SHOWN_ROWS);
  const filters = homeFilters(search);
  return (
    <section
      className="card filling"
      aria-labelledby="filling-head"
      ref={keptRef}
      onFocus={onFocus}
      onBlur={onBlur}
    >
      <div className="chead">
        <h2 className="h" id="filling-head">Filling now</h2>
        <label className="sp switch small">
          <button
            type="button"
            className="sw"
            role="switch"
            aria-checked={choice !== "off"}
            onClick={() => { onChoose(choice === "off"); }}
          />
          Tell me with a sound and a notification
        </label>
      </div>
      {choice === "refused" ? (
        <p className="small refused">
          This browser refuses notifications from AxoFlow. You still get the sound and the page title.
        </p>
      ) : null}
      <ul>
        {shown.map((row) => {
          const name = nameOf(row);
          const pressed = stopping.has(fillKey(row));
          return (
            <li key={row.jobId} data-state={row.state}>
              <Link className="lnk" data-fill={row.jobId} to={`${homeJobHref(row.jobId, filters)}&tab=live`}>{name}</Link>
              <span className="small fstate"><State row={row} /></span>
              {isOpenFill(row.state) ? (
                <button
                  type="button"
                  className="btn sec"
                  data-stop={row.jobId}
                  aria-label={pressed ? `Stopping ${name}` : `Stop filling ${name}`}
                  aria-disabled={pressed}
                  onClick={() => { if (!pressed) onStop(row); }}
                >
                  {pressed ? "Stopping" : "Stop"}
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {failed === undefined ? null : (
        <p role="alert" className="small refused">Couldn&rsquo;t stop {failed}. It may still be filling. Try again.</p>
      )}
      {sorted.length > SHOWN_ROWS && !all ? (
        <div className="cardp">
          <button type="button" className="btn ghost" onClick={() => { setAll(true); }}>
            Show all {sorted.length}
          </button>
        </div>
      ) : null}
    </section>
  );
}

export function FillingNow({ search }: { readonly search: string }) {
  const rows = useFillRows() as readonly FillRow[] | undefined;
  const choice = useSyncExternalStore(subscribeAlerts, alertsChoice, () => "off" as const);
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState<string>();

  async function stop(row: FillRow): Promise<void> {
    const key = fillKey(row);
    setStopping((held) => new Set(held).add(key));
    setFailed(undefined);
    const outcome = await controlFill(row.jobId, "stop", { signal: new AbortController().signal });
    // 409 means that it has ended already. Either way the list is read again, and the row then says so.
    if (!outcome.ok) {
      setStopping((held) => new Set([...held].filter((other) => other !== key)));
      if (outcome.failure !== "changed") setFailed(nameOf(row));
    }
    kickFills();
  }

  return (
    <FillingList
      rows={rows ?? []}
      search={search}
      choice={choice}
      stopping={stopping}
      failed={failed}
      onChoose={(on) => { void chooseAlerts(on); }}
      onStop={(row) => { void stop(row); }}
    />
  );
}

// Shown only where the server would fill this account's forms: the offer of a job not applied to yet says so. A read
// that failed is tried again, and a job that cannot be filled is passed over for the next one.
export function ApplyNote({ jobs }: { readonly jobs: readonly Job[] }) {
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
    void getFill(sample, { signal: abort.signal }).then((outcome) => {
      if (abort.signal.aborted) return;
      if (!outcome.ok) again = window.setTimeout(() => { setAsked((count) => count + 1); }, ASK_AGAIN_MS);
      else if (outcome.value.offer === "not_supported") setPassed((ids) => [...ids, sample]);
      else setFills(outcome.value.offer === "not_applied" || outcome.value.offer === "can_start");
    });
    return () => {
      abort.abort();
      window.clearTimeout(again);
    };
  }, [watched, fills, sample, asked]);
  // With no job left that could be added, a press of Apply would type nothing.
  if (!fills || sample === undefined) return null;
  return <p className="small apply-note">{APPLY_NOTE}</p>;
}
