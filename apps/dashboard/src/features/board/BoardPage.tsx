import { useState } from "react";
import { loadDashboard } from "../../api/load.ts";
import { JobCard } from "../../components/JobCard.tsx";
import { columnForJob, columnsToShow, onDefaultBoard } from "./columns.ts";

export function BoardPage() {
  const { jobs } = loadDashboard();
  const [showHidden, setShowHidden] = useState(false);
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
              setShowHidden((on) => !on);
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
                    to={`/jobs/${job.id}`}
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
