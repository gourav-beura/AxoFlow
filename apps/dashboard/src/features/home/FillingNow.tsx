// Home's list of the forms being filled, the switch for the sound and the notification, and the line beside Apply that
// says what a press does. The live page passes them in, so a sample build holds none of them.
import { useEffect, useState, useSyncExternalStore } from "react";
import { Link } from "react-router";
import { controlFill, getFill } from "../../api/client.ts";
import type { FillRow, Job } from "../../api/types.ts";
import { isOpenFill, kickFills } from "../../components/fills.ts";
import { alertsChoice, chooseAlerts, subscribeAlerts, type AlertsChoice } from "../../components/fillsAlerts.ts";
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

export function FillingList({
  rows,
  search,
  choice,
  onChoose,
  onStop,
}: {
  readonly rows: readonly FillRow[];
  // Home's query, kept in each link for the way back.
  readonly search: string;
  readonly choice: AlertsChoice;
  readonly onChoose: (on: boolean) => void;
  readonly onStop: (jobId: string) => void;
}) {
  const [all, setAll] = useState(false);
  if (rows.length === 0) return null;
  const sorted = needsFirst(rows);
  const shown = all ? sorted : sorted.slice(0, SHOWN_ROWS);
  const filters = homeFilters(search);
  return (
    <section className="card filling" aria-labelledby="filling-head">
      <div className="chead">
        <h2 className="h" id="filling-head">Filling now</h2>
        <label className="sp switch small">
          <input
            type="checkbox"
            role="switch"
            checked={choice !== "off"}
            onChange={(event) => { onChoose(event.target.checked); }}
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
          const name = [row.company, row.title].filter((part) => part !== null).join(", ") || "A job";
          return (
            <li key={row.jobId} data-state={row.state}>
              <Link className="lnk" to={`${homeJobHref(row.jobId, filters)}&tab=live`}>{name}</Link>
              <span className="small fstate"><State row={row} /></span>
              {isOpenFill(row.state) ? (
                <button
                  type="button"
                  className="btn sec"
                  aria-label={`Stop filling ${name}`}
                  onClick={() => { onStop(row.jobId); }}
                >
                  Stop
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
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
  const rows = useFillRows();
  const choice = useSyncExternalStore(subscribeAlerts, alertsChoice, () => "off" as const);
  return (
    <FillingList
      rows={rows ?? []}
      search={search}
      choice={choice}
      onChoose={(on) => { void chooseAlerts(on); }}
      onStop={(jobId) => {
        // A 409 means that it has ended already. Either way the list is read again.
        void controlFill(jobId, "stop", { signal: new AbortController().signal }).then(kickFills);
      }}
    />
  );
}

// Shown only where the server would fill this account's forms: the offer of a job not applied to yet says so.
export function ApplyNote({ jobs }: { readonly jobs: readonly Job[] }) {
  const watched = useFillRows() !== undefined;
  const sample = jobs.find((job) => job.platform.toLowerCase() === "greenhouse" && job.applyQueue === "can_add")?.id;
  const [fills, setFills] = useState(false);
  useEffect(() => {
    if (!watched || fills || sample === undefined) return undefined;
    const abort = new AbortController();
    void getFill(sample, { signal: abort.signal }).then((outcome) => {
      if (abort.signal.aborted || !outcome.ok) return;
      setFills(outcome.value.offer === "not_applied" || outcome.value.offer === "can_start");
    });
    return () => { abort.abort(); };
  }, [watched, fills, sample]);
  if (!fills || sample === undefined) return null;
  return <p className="small apply-note">{APPLY_NOTE}</p>;
}
