import { Link } from "react-router";
import type { Job } from "../../api/types.ts";
import { StatusChip } from "../../components/Chip.tsx";
import { CompanyMark } from "../../components/CompanyMark.tsx";
import { homeJobHref, type HomeFilters } from "../../components/homeFilter.ts";
import { jobStatus } from "../../components/jobStatus.ts";
import { jobText } from "./jobText.ts";

const HEADINGS = ["Position", "Source", "Location", "Status", "Found"];

// The prototype's table. A row's one link covers the whole row (.lnk::after).
export function JobTable({
  jobs,
  filters,
  added,
}: {
  readonly jobs: readonly Job[];
  readonly filters: HomeFilters;
  readonly added: number | undefined;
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
          {jobs.map((job, index) => {
            const text = jobText(job, filters.location);
            const found = text.found === "today" ? "Today" : text.found;
            return (
              <tr key={job.id} className={added !== undefined && index >= added ? "trow added" : "trow"}>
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
                <td className="small">
                  {text.place} {text.remote ? <span className="chip gray">Remote</span> : null}
                </td>
                <td><StatusChip status={jobStatus(job)} /></td>
                <td className="small when">{found}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
