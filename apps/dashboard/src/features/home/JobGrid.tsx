import { Link } from "react-router";
import type { Job } from "../../api/types.ts";
import { Chip, StatusChip } from "../../components/Chip.tsx";
import { CompanyMark, tint } from "../../components/CompanyMark.tsx";
import { homeJobHref, type HomeFilters } from "../../components/homeFilter.ts";
import { jobStatus } from "../../components/jobStatus.ts";
import { jobText } from "./jobText.ts";

// The prototype's cards. Each is one link with one keyboard stop; "Read description" is text inside it.
export function JobGrid({
  jobs,
  filters,
  added,
}: {
  readonly jobs: readonly Job[];
  readonly filters: HomeFilters;
  readonly added: number | undefined;
}) {
  return (
    <div className="jg">
      {jobs.map((job, index) => {
        const text = jobText(job, filters.location);
        return (
          <Link
            key={job.id}
            to={homeJobHref(job.id, filters)}
            data-job={job.id}
            className={added !== undefined && index >= added ? "card jc added" : "card jc"}
          >
            <span className={`jc-top a${String(tint(text.name))}`}>
              <span className="jc-h">
                <span className="jc-where">
                  <b>{text.place}</b>
                  <span className="small">Found {text.found} · {text.platform}</span>
                </span>
                {text.remote ? <Chip label="Remote" tone="gray" /> : null}
              </span>
              <h2>{text.title}</h2>
              <span className="btn ghost jc-d">Read description</span>
            </span>
            <span className="jc-f">
              <CompanyMark name={text.name} />
              <b className="jc-co">{text.name}</b>
              <StatusChip status={jobStatus(job)} />
            </span>
          </Link>
        );
      })}
    </div>
  );
}
