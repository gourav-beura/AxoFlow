import { Link } from "react-router";
import type { Job } from "../../api/types.ts";
import { Chip, StatusChip } from "../../components/Chip.tsx";
import { CompanyMark, tint } from "../../components/CompanyMark.tsx";
import { homeJobHref, type HomeFilters } from "../../components/homeFilter.ts";
import { jobStatus } from "../../components/jobStatus.ts";
import { cardReason } from "../../components/matchText.ts";
import { ScoreRing } from "../../components/ScoreRing.tsx";
import { jobText } from "./jobText.ts";

// The prototype's cards. Each is one link with one keyboard stop; "Read description" is text inside it.
export function JobGrid({
  jobs,
  filters,
  added,
}: {
  readonly jobs: readonly Job[];
  readonly filters: HomeFilters;
  readonly added: readonly string[];
}) {
  return (
    <div className="jg">
      {jobs.map((job) => {
        const text = jobText(job, filters.location);
        const reason = job.match === null ? "" : cardReason(job.match);
        return (
          <Link
            key={job.id}
            to={homeJobHref(job.id, filters)}
            data-job={job.id}
            className={added.includes(job.id) ? "card jc added" : "card jc"}
          >
            <span className={`jc-top a${String(tint(text.name))}`}>
              <span className="jc-h">
                <span className="jc-where">
                  <span className="jc-place">
                    <b>{text.place}</b>
                    {text.remote ? <Chip label="Remote" tone="gray" /> : null}
                  </span>
                  <span className="small">Found {text.found} · {text.platform}</span>
                </span>
                {job.score === null ? <span className="small jc-unscored">Not scored</span> : <ScoreRing score={job.score} card />}
              </span>
              <h2>{text.title}</h2>
              {reason === "" ? null : <span className="small jc-why">{reason}</span>}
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
