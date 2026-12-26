import { Link } from "react-router";
import type { Job } from "../../api/types.ts";
import { Chip } from "../../components/Chip.tsx";
import { CompanyMark, tint } from "../../components/CompanyMark.tsx";
import { homeJobHref, type HomeFilters } from "../../components/homeFilter.ts";
import { cardReason } from "../../components/matchText.ts";
import { ScoreRing } from "../../components/ScoreRing.tsx";
import { ApplyActions } from "./ApplyActions.tsx";
import type { ApplyQueue } from "./applyQueue.ts";
import { jobText } from "./jobText.ts";

// The prototype's cards. The coloured top is one link to the job, and "Read description" is text inside it. The footer
// beside it holds the company and the actions.
export function JobGrid({
  jobs,
  filters,
  added,
  queue,
}: {
  readonly jobs: readonly Job[];
  readonly filters: HomeFilters;
  readonly added: readonly string[];
  // Passed in by the live page only, so a sample build has no button and sends nothing.
  readonly queue: ApplyQueue | undefined;
}) {
  return (
    <div className="jg">
      {jobs.map((job) => {
        const text = jobText(job, filters.location);
        const reason = job.match === null ? "" : cardReason(job.match);
        return (
          <article key={job.id} className={added.includes(job.id) ? "card jc added" : "card jc"}>
            <Link to={homeJobHref(job.id, filters)} data-job={job.id} className={`jc-top a${String(tint(text.name))}`}>
              <span className="sr">{text.name}. </span>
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
            </Link>
            <div className="jc-f">
              <CompanyMark name={text.name} />
              <b className="jc-co">{text.name}</b>
              <ApplyActions
                job={job}
                name={text.name}
                title={text.title}
                queue={queue}
                to={homeJobHref(job.id, filters)}
              />
              {job.applyQueue === "queued_unlisted" ? (
                <p className="small jc-unlisted">
                  Your last search didn&apos;t list it. The posting may have closed, or your answers changed.
                </p>
              ) : null}
            </div>
          </article>
        );
      })}
    </div>
  );
}
