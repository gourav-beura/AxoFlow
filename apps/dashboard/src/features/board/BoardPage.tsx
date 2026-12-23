import { useSearchParams } from "react-router";
import { getJobs, type Failure } from "../../api/client.ts";
import { SAMPLE_DATA } from "../../api/config.ts";
import { loadDashboard } from "../../api/load.ts";
import type { Job } from "../../api/types.ts";
import {
  applicationHref,
  includeHidden,
} from "../../components/hiddenFilter.ts";
import { JobCard } from "../../components/JobCard.tsx";
import {
  FailureMessage,
  FORBIDDEN_MESSAGE,
  LoadingLine,
  RefreshLine,
} from "../../components/LoadStatus.tsx";
import { useLiveResource } from "../../components/useLiveResource.ts";
import { columnForJob, columnsToShow, onDefaultBoard } from "./columns.ts";

export function BoardPage() {
  if (SAMPLE_DATA)
    return <BoardView jobs={loadDashboard().jobs} refreshedAt={undefined} />;
  return <LiveBoard />;
}

function LiveBoard() {
  const { state, retry } = useLiveResource<
    { readonly jobs: readonly Job[] },
    Failure
  >({
    cacheKey: "board",
    load: (signal) => getJobs({ signal }),
    failed: "failed",
  });
  if (state.status === "loading") {
    return (
      <div className="pad">
        <LoadingLine text="Loading jobs" />
      </div>
    );
  }
  if (state.status === "failed") {
    const message =
      state.failure === "forbidden" ? FORBIDDEN_MESSAGE : "Couldn't load jobs.";
    return (
      <div className="pad">
        <FailureMessage message={message} onRetry={retry} />
      </div>
    );
  }
  return (
    <BoardView
      jobs={state.value.jobs}
      refreshedAt={state.refreshFailed ? state.loadedAt : undefined}
    />
  );
}

export function BoardView({
  jobs,
  refreshedAt,
}: {
  readonly jobs: readonly Job[];
  readonly refreshedAt: number | undefined;
}) {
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
        {refreshedAt !== undefined ? (
          <RefreshLine loadedAt={refreshedAt} />
        ) : null}
      </div>
      <div id="cols">
        {columns.map((column) => {
          const cards = visible.filter((job) => columnForJob(job) === column);
          return (
            <section
              key={column}
              className="col"
              aria-label={column}
              data-column={column}
            >
              <div className="colh">
                <span>{column}</span>
                <span>{cards.length}</span>
              </div>
              <div className="cl">
                {cards.length === 0 ? (
                  <div className="empty">No jobs</div>
                ) : null}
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
