import type { MouseEvent } from "react";
import { Link } from "react-router";
import type { Job } from "../../api/types.ts";
import { StatusChip } from "../../components/Chip.tsx";
import { CompanyMark } from "../../components/CompanyMark.tsx";
import { homeJobHref, type HomeFilters } from "../../components/homeFilter.ts";
import { inApplyQueue, jobStatus } from "../../components/jobStatus.ts";
import { ScoreRing } from "../../components/ScoreRing.tsx";
import { jobText } from "./jobText.ts";

const HEADINGS = ["Position", "Source", "Match", "Location", "Status", "Found"];

// A press anywhere in a row is a press on its one link. Nothing is laid over the page for this: Safari before 2026
// ignores "position" on a table row, so an overlay stretched from the link would cover every row and control.
function openFromRow(event: MouseEvent<HTMLTableRowElement>): void {
  // The link handles its own presses, and the one made here.
  if (!(event.target instanceof Element) || event.target.closest("a") !== null) return;
  const link = event.currentTarget.querySelector("a");
  if (link === null) return;
  const href = link.getAttribute("href");
  if (href !== null && (event.metaKey || event.ctrlKey || event.shiftKey)) window.open(href, "_blank", "noopener");
  else link.click();
}

// The prototype's table. A whole row opens its job.
export function JobTable({
  jobs,
  filters,
  added,
}: {
  readonly jobs: readonly Job[];
  readonly filters: HomeFilters;
  readonly added: readonly string[];
}) {
  return (
    <div className="card tw">
      <table className="tbl">
        <thead>
          <tr>
            {HEADINGS.map((heading) => <th key={heading} scope="col">{heading}</th>)}
          </tr>
        </thead>
        <tbody>
          {jobs.map((job) => {
            const text = jobText(job, filters.location);
            const found = text.found === "today" ? "Today" : text.found;
            return (
              <tr key={job.id} className={added.includes(job.id) ? "trow added" : "trow"} onClick={openFromRow}>
                <td>
                  <Link to={homeJobHref(job.id, filters)} data-job={job.id} className="lnk">
                    <CompanyMark name={text.name} />
                    <span className="kn">
                      <b>{text.name}</b>
                      <span className="r">{text.title}</span>
                    </span>
                  </Link>
                </td>
                <td>{text.platform}</td>
                <td>{job.score === null ? <span className="small when">Not scored</span> : <ScoreRing score={job.score} />}</td>
                <td className="small">
                  {text.place} {text.remote ? <span className="chip gray">Remote</span> : null}
                </td>
                <td>
                  <StatusChip status={jobStatus(job)} />
                  {inApplyQueue(job) ? <span className="small tbl-note">Not applied yet</span> : null}
                </td>
                <td className="small when">{found}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
