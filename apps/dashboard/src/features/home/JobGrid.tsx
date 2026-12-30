import { Link } from "react-router";
import type { Job } from "../../api/types.ts";
import { Chip, StatusChip } from "../../components/Chip.tsx";
import { CompanyMark } from "../../components/CompanyMark.tsx";
import { homeJobHref, type HomeFilters } from "../../components/homeFilter.ts";
import { inApplyQueue, isUnlisted, jobStatus, UNLISTED_WARNING, waitsForReview } from "../../components/jobStatus.ts";
import { cardReason } from "../../components/matchText.ts";
import { ScoreRing } from "../../components/ScoreRing.tsx";
import { ApplyActions } from "../../components/ApplyActions.tsx";
import type { ApplyQueue } from "../../components/applyQueue.ts";
import { jobText } from "./jobText.ts";
import { ineligibleReason, isSelectable } from "./selection.ts";

// A found job that can be added shows Apply, and no Found chip. Every other card names its status in the header.
function showHeaderStatus(job: Job, queue: ApplyQueue<Job> | undefined): boolean {
  return !(queue !== undefined && job.applyQueue === "can_add" && !waitsForReview(job) && !inApplyQueue(job));
}

// The prototype's v3 card: company and status on top, the body as the link, quiet actions and Apply in the footer.
export function JobGrid({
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
  // Passed in by the live page only, so a sample build has no button and sends nothing.
  readonly queue: ApplyQueue<Job> | undefined;
  readonly selected: ReadonlySet<string>;
  readonly onToggle: (id: string) => void;
}) {
  return (
    <div className="jg">
      {jobs.map((job) => {
        const text = jobText(job, filters.location);
        const reason = job.match === null ? "" : cardReason(job.match);
        const selectable = isSelectable(job, queue);
        const picked = selectable && selected.has(job.id);
        const classes = ["card", "jc", added.includes(job.id) ? "added" : "", picked ? "picked" : ""].filter(Boolean).join(" ");
        return (
          <article key={job.id} className={classes}>
            <div className="jc-h">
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
              ) : queue !== undefined ? (
                <span className="pick pick-ph" aria-hidden="true" />
              ) : null}
              <CompanyMark name={text.name} />
              <b className="jc-co" title={text.name}>{text.name}</b>
              {showHeaderStatus(job, queue) ? (
                <span className="jc-st">
                  <StatusChip status={jobStatus(job)} />
                </span>
              ) : null}
            </div>
            <Link to={homeJobHref(job.id, filters)} data-job={job.id} className="jc-b">
              <span className="sr">{text.name}. </span>
              <span className="jc-t">
                <h2 title={text.title}>{text.title}</h2>
                {job.score === null ? <span className="small jc-unscored">Not scored</span> : <ScoreRing score={job.score} card />}
              </span>
              <span className="jc-m">
                <span className="jc-place">
                  <b>{text.place}</b>
                  {text.remote ? <Chip label="Remote" tone="gray" /> : null}
                </span>
                <span className="small">Found {text.found} · {text.platform}</span>
              </span>
              {reason === "" ? null : <span className="small jc-why">{reason}</span>}
              <span className="jc-d">Read description</span>
            </Link>
            <div className="jc-f">
              <ApplyActions
                job={job}
                name={text.name}
                title={text.title}
                queue={queue}
                to={homeJobHref(job.id, filters)}
                place="card"
              />
              {isUnlisted(job) ? <p className="small jc-unlisted">{UNLISTED_WARNING}</p> : null}
              {ineligibleReason(job, queue) === "" ? null : <span className="small sel-why">{ineligibleReason(job, queue)}</span>}
            </div>
          </article>
        );
      })}
    </div>
  );
}
