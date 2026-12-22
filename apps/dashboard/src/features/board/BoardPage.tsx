import { useSearchParams } from "react-router";
import { loadDashboard } from "../../api/load.ts";
import { applicationHref, includeHidden } from "../../components/hiddenFilter.ts";
import { JobCard } from "../../components/JobCard.tsx";
import { columnForJob, columnsToShow, onDefaultBoard } from "./columns.ts";

export function BoardPage() {
  const { jobs } = loadDashboard();
  const [searchParams, setSearchParams] = useSearchParams();
  const showHidden = includeHidden(searchParams.toString());
  const columns = columnsToShow(showHidden);
  const visible = showHidden ? jobs : jobs.filter(onDefaultBoard);

  return (
    <div id="bview">
      <div className="strip">
        <span>
          <b>{visible.length}</b> {visible.length === 1 ? "job" : "jobs"}
        </span>
        <label className="row">
          <button
            type="button"
            className="sw"
            role="switch"
            aria-checked={showHidden}
            aria-label="Show saved, skipped, and failed"
            onClick={() => {
              if (showHidden) setSearchParams({}, { replace: true });
              else setSearchParams({ hidden: "1" }, { replace: true });
            }}
          />
          <span className="small">Saved, skipped, and failed</span>
        </label>
      </div>
      <div id="cols">
        {columns.map((column) => {
          const cards = visible.filter((job) => columnForJob(job) === column);
          return (
            <section key={column} className="col" aria-label={column} data-column={column}>
              <div className="colh">
                <span>{column}</span>
                <span>{cards.length}</span>
              </div>
              <div className="cl">
                {cards.length === 0 ? <div className="empty">No jobs</div> : null}
                {cards.map((job) => (
                  <JobCard
                    key={job.id}
                    to={applicationHref(job.id, searchParams.toString())}
                    company={job.company}
                    title={job.title}
                    platform={job.platform}
                    activity={job.activity}
                    paused={job.paused}
                    guided={job.guided}
                  />
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
