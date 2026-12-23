import { useEffect, useRef } from "react";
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
  refreshText,
  StatusLine,
} from "../../components/LoadStatus.tsx";
import type { LoadState } from "../../components/refresh.ts";
import { useLiveResource } from "../../components/useLiveResource.ts";
import { columnForJob, columnsToShow, onDefaultBoard } from "./columns.ts";

type BoardData = { readonly jobs: readonly Job[] };

export function BoardPage() {
  if (SAMPLE_DATA)
    return <BoardView jobs={loadDashboard().jobs} refreshedAt={undefined} />;
  return <LiveBoard />;
}

function LiveBoard() {
  const { state, retry } = useLiveResource<BoardData, Failure>({
    cacheKey: "board",
    load: (signal) => getJobs({ signal }),
    failed: "failed",
  });
  return <BoardStateView state={state} retry={retry} />;
}

// The board's loading, failed and loaded states. The status line is in the same place for loading and failure, so
// the page keeps it and its text change is announced.
export function BoardStateView({
  state,
  retry,
}: {
  readonly state: LoadState<BoardData, Failure>;
  readonly retry: () => void;
}) {
  if (state.status === "ready") {
    return (
      <BoardView
        jobs={state.value.jobs}
        refreshedAt={state.refreshFailed ? state.loadedAt : undefined}
      />
    );
  }
  return (
    <div className="pad stack">
      <StatusLine text={state.status === "loading" ? "Loading jobs" : undefined} />
      {state.status === "failed" ? (
        <FailureMessage
          message={state.failure === "forbidden" ? FORBIDDEN_MESSAGE : "Couldn't load jobs."}
          onRetry={retry}
        />
      ) : null}
    </div>
  );
}

// The card's job, for the focus. A card that moves to another column is a new element, so the board puts the focus
// back on it when a refresh removed the one that had it.
function focusedJobOf(target: EventTarget): string | undefined {
  if (!(target instanceof Element)) return undefined;
  return target.closest<HTMLElement>("[data-job-id]")?.dataset.jobId;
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
  const colsRef = useRef<HTMLDivElement>(null);
  const focusedJob = useRef<string | undefined>(undefined);

  // Runs after each render. Only a focus lost to the page body is put back, so a click on empty space keeps it there.
  useEffect(() => {
    const cols = colsRef.current;
    const id = focusedJob.current;
    if (cols === null || id === undefined) return;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    const card = Array.from(cols.querySelectorAll<HTMLElement>("[data-job-id]")).find(
      (element) => element.dataset.jobId === id,
    );
    card?.focus({ preventScroll: true });
  });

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
        <StatusLine text={refreshedAt !== undefined ? refreshText(refreshedAt) : undefined} />
      </div>
      <div
        id="cols"
        ref={colsRef}
        onFocus={(event) => {
          const id = focusedJobOf(event.target);
          if (id !== undefined) focusedJob.current = id;
        }}
        onBlur={(event) => {
          // A focus that moved to another control, or to the page body from an element still in the page, is
          // left where it went. A focus lost because its card was removed has no relatedTarget and a detached target.
          if (event.relatedTarget !== null || event.target.isConnected) focusedJob.current = undefined;
        }}
      >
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
                    jobId={job.id}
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
