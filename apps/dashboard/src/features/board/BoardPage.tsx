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
import { KeepFocus } from "../../components/KeepFocus.tsx";
import {
  FailureMessage,
  FORBIDDEN_MESSAGE,
  loadStatusText,
  usePageStatus,
} from "../../components/LoadStatus.tsx";
import type { LoadState } from "../../components/refresh.ts";
import { useLiveResource } from "../../components/useLiveResource.ts";
import { columnForJob, columnsToShow, onDefaultBoard } from "./columns.ts";

type BoardData = { readonly jobs: readonly Job[] };

export function BoardPage() {
  if (SAMPLE_DATA) return <BoardView jobs={loadDashboard().jobs} />;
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

// The board's loading, failed and loaded states. Loading and the refresh line are reported to the shell's status line.
export function BoardStateView({
  state,
  retry,
}: {
  readonly state: LoadState<BoardData, Failure>;
  readonly retry: () => void;
}) {
  usePageStatus(loadStatusText(state));
  return (
    <KeepFocus ready={state.status === "ready"}>
      {state.status === "ready" ? (
        <BoardView jobs={state.value.jobs} />
      ) : (
        <div className="pad stack">
          {state.status === "failed" ? (
            <FailureMessage
              message={state.failure === "forbidden" ? FORBIDDEN_MESSAGE : "Couldn't load jobs."}
              onRetry={retry}
            />
          ) : null}
        </div>
      )}
    </KeepFocus>
  );
}

// The link of the card that has the focus. A card that moves to another column is a new element with the same link, so
// the board puts the focus back on it when a refresh removed the one that had it.
function focusedCardOf(target: EventTarget): string | undefined {
  if (!(target instanceof Element)) return undefined;
  return target.closest("a.kc")?.getAttribute("href") ?? undefined;
}

export function BoardView({
  jobs,
}: {
  readonly jobs: readonly Job[];
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const showHidden = includeHidden(searchParams.toString());
  const columns = columnsToShow(showHidden);
  const visible = showHidden ? jobs : jobs.filter(onDefaultBoard);
  const colsRef = useRef<HTMLDivElement>(null);
  const focusedCard = useRef<string | undefined>(undefined);

  // Runs after each render. Only a focus lost to the page body is put back, so a click on empty space keeps it there.
  useEffect(() => {
    const cols = colsRef.current;
    const link = focusedCard.current;
    if (cols === null || link === undefined) return;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    const card = Array.from(cols.querySelectorAll<HTMLElement>("a.kc")).find(
      (element) => element.getAttribute("href") === link,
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
      </div>
      <div
        id="cols"
        ref={colsRef}
        onFocus={(event) => {
          const link = focusedCardOf(event.target);
          if (link !== undefined) focusedCard.current = link;
        }}
        onBlur={(event) => {
          // A focus that moved to another control, or to the page body from an element still in the page, is
          // left where it went. A focus lost because its card was removed has no relatedTarget and a detached target.
          if (event.relatedTarget !== null || event.target.isConnected) focusedCard.current = undefined;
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
