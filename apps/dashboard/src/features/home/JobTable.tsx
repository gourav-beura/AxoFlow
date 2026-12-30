import type { MouseEvent } from "react";
import { Link } from "react-router";
import type { Job } from "../../api/types.ts";
import { ApplyActions } from "../../components/ApplyActions.tsx";
import type { ApplyQueue } from "../../components/applyQueue.ts";
import { StatusChip } from "../../components/Chip.tsx";
import { CompanyMark } from "../../components/CompanyMark.tsx";
import { homeJobHref, type HomeFilters } from "../../components/homeFilter.ts";
import { inApplyQueue, jobStatus } from "../../components/jobStatus.ts";
import { ScoreRing } from "../../components/ScoreRing.tsx";
import { jobText } from "./jobText.ts";
import { ineligibleReason, isSelectable } from "./selection.ts";

const HEADINGS = ["Position", "Source", "Match", "Location", "Status", "Found"];

// A press anywhere in a row is a press on its one link, except on its checkbox or row action controls. Nothing is laid
// over the page for this: Safari before 2026 ignores "position" on a table row, so an overlay stretched from the link
// would cover every row and control.
function openFromRow(event: MouseEvent<HTMLTableRowElement>): void {
  if (!(event.target instanceof Element) || event.target.closest("a, button, input, label") !== null) return;
  const link = event.currentTarget.querySelector("a[data-job]");
  if (link === null) return;
  const href = link.getAttribute("href");
  if (href !== null && (event.metaKey || event.ctrlKey || event.shiftKey)) window.open(href, "_blank", "noopener");
  else if (link instanceof HTMLElement) link.click();
}

// The prototype's table. A whole row opens its job; checkboxes and row actions stay independent controls.
export function JobTable({
  jobs,
  filters,
  added,
  queue,
  selected,
  onToggle,
}: {
  readonly jobs: readonly Job[];
  readonly filters: HomeFilters;
  readonly added: readonly string[];
  readonly queue: ApplyQueue<Job> | undefined;
  readonly selected: ReadonlySet<string>;
  readonly onToggle: (id: string) => void;
}) {
  const live = queue !== undefined;
  return (
    <div className="card tw">
      <table className="tbl">
        <thead>
          <tr>
            {live ? <th scope="col" className="pickcol"><span className="sr tbl-vh">Select</span></th> : null}
            {HEADINGS.map((heading) => (
              <th key={heading} scope="col" className={heading === "Status" ? "tbl-status" : heading === "Location" ? "tbl-loc" : undefined}>{heading}</th>
            ))}
            {live ? <th scope="col" className="actcol"><span className="tbl-vh-text">Actions</span></th> : null}
          </tr>
        </thead>
        <tbody>
          {jobs.map((job) => {
            const text = jobText(job, filters.location);
            const found = text.found === "today" ? "Today" : text.found;
            const selectable = isSelectable(job, queue);
            const picked = selectable && selected.has(job.id);
            const classes = ["trow", added.includes(job.id) ? "added" : "", picked ? "picked" : ""].filter(Boolean).join(" ");
            return (
              <tr key={job.id} className={classes} onClick={openFromRow}>
                {live ? (
                  <td className="pickcell">
                    {selectable ? (
                      <label className="pick">
                        <input
                          type="checkbox"
                          data-select={job.id}
                          checked={picked}
                          aria-label={`Select ${text.title} at ${text.name}`}
                          onChange={() => { onToggle(job.id); }}
                        />
                      </label>
                    ) : null}
                  </td>
                ) : null}
                <td className="tbl-pos">
                  <Link to={homeJobHref(job.id, filters)} data-job={job.id} className="lnk">
                    <CompanyMark name={text.name} />
                    <span className="kn">
                      <b>{text.name}</b>
                      <span className="r">{text.title}</span>
                    </span>
                  </Link>
                </td>
                <td className="tbl-src">{text.platform}</td>
                <td className="tbl-match">{job.score === null ? <span className="small when">Not scored</span> : <ScoreRing score={job.score} />}</td>
                <td className="small tbl-loc">
                  {text.place} {text.remote ? <span className="chip gray">Remote</span> : null}
                </td>
                <td className="tbl-status">
                  <StatusChip status={jobStatus(job)} />
                  {inApplyQueue(job) ? <span className="small tbl-note">Not applied yet</span> : null}
                  {ineligibleReason(job, queue) === "" || inApplyQueue(job) ? null : <span className="small tbl-note sel-why">{ineligibleReason(job, queue)}</span>}
                </td>
                <td className="small when tbl-found">{found}</td>
                {live ? (
                  <td className="tbl-acts">
                    <ApplyActions
                      job={job}
                      name={text.name}
                      title={text.title}
                      queue={queue}
                      to={homeJobHref(job.id, filters)}
                      place="card"
                    />
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
