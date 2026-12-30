import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { getJobs, type Failure } from "../../api/client.ts";
import { SAMPLE_DATA } from "../../api/config.ts";
import { loadDashboard } from "../../api/load.ts";
import type { Job, Pull } from "../../api/types.ts";
import {
  applicationHref,
  filterQuery,
  includeHidden,
  matchesSearch,
  searchText,
} from "../../components/hiddenFilter.ts";
import { JobCard } from "../../components/JobCard.tsx";
import { KeepFocus } from "../../components/KeepFocus.tsx";
import {
  FailureMessage,
  focusLeft,
  focusPageHeading,
  FORBIDDEN_MESSAGE,
  loadStatusText,
  usePageStatus,
} from "../../components/LoadStatus.tsx";
import { inApplyQueue, isSubmitting } from "../../components/jobStatus.ts";
import { useMood } from "../../components/MoodContext.tsx";
import { FOUND_SOURCE, PullStatus } from "../../components/PullStatus.tsx";
import { Counter } from "../../components/react-bits/Counter.tsx";
import type { LoadState } from "../../components/refresh.ts";
import { useLiveResource } from "../../components/useLiveResource.ts";
import { columnForJob, columnsToShow, onDefaultBoard } from "./columns.ts";
import { DEFAULT_SORT, JobsListView, type SortState } from "./JobsListView.tsx";
import { JobsTimelineView } from "./JobsTimelineView.tsx";
import { movedJobs } from "./movedJobs.ts";

// The sample site searches for nothing, so it has no search state.
type BoardData = { readonly jobs: readonly Job[]; readonly pull?: Pull };
type JobsView = "board" | "list" | "timeline";

function jobsViewFromSearch(search: string): JobsView {
  const value = new URLSearchParams(search).get("view");
  return value === "list" || value === "timeline" ? value : "board";
}

function jobsParams(hidden: boolean, text: string, view: JobsView): string {
  const query = new URLSearchParams();
  if (hidden) query.set("hidden", "1");
  if (text !== "") query.set("q", text);
  if (view !== "board") query.set("view", view);
  const encoded = query.toString();
  return encoded === "" ? "" : `?${encoded}`;
}

export function BoardPage() {
  return SAMPLE_DATA ? <SampleBoard /> : <LiveBoard />;
}

function SampleBoard() {
  const jobs = useMemo(() => loadDashboard().jobs, []);
  return <BoardView jobs={jobs} />;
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
  useMood(state.status === "loading" ? "recall" : undefined);
  return (
    <KeepFocus ready={state.status === "ready"}>
      {state.status === "ready" ? (
        <BoardView jobs={state.value.jobs} pull={state.value.pull} />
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
// the board puts the focus back on it when a refresh removed the one that had it. When the card left the board, the
// toolbar heading takes the focus.
function focusedCardOf(target: EventTarget): string | undefined {
  if (!(target instanceof Element)) return undefined;
  return target.closest("a.kc")?.getAttribute("href") ?? undefined;
}

const NONE: ReadonlySet<string> = new Set();
// As long as the flash in app.css.
const FLASH_MS = 1400;

// The cards a refresh has just moved to another column. Nothing has moved when the page opens, and a change of the search
// or the switch moves nothing.
function useMovedCards(jobs: readonly Job[], filter: string): ReadonlySet<string> {
  const [seen, setSeen] = useState({ jobs, filter, moved: NONE });
  if (seen.jobs !== jobs) setSeen({ jobs, filter, moved: movedJobs(seen.jobs, jobs) });
  else if (seen.filter !== filter) setSeen({ jobs, filter, moved: NONE });

  useEffect(() => {
    if (seen.moved.size === 0) return undefined;
    const timer = window.setTimeout(() => { setSeen((now) => ({ ...now, moved: NONE })); }, FLASH_MS);
    return () => { window.clearTimeout(timer); };
  }, [seen.moved]);

  return seen.moved;
}

export function BoardView({
  jobs,
  pull,
}: {
  readonly jobs: readonly Job[];
  readonly pull?: Pull | undefined;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const search = searchParams.toString();
  const view = jobsViewFromSearch(search);
  // Found jobs past the most the list holds. They count, and are not shown.
  const notShown = pull?.notShown ?? 0;
  // A queued job is no match of the latest search, and is not one of the found jobs the list limits.
  const found = jobs.filter((job) => job.source === FOUND_SOURCE && !inApplyQueue(job)).length;
  const showHidden = includeHidden(search);
  const query = searchText(search);
  const searching = query.trim() !== "";
  const columns = columnsToShow(showHidden);
  const visible = showHidden ? jobs : jobs.filter(onDefaultBoard);
  const matching = visible.filter((job) => matchesSearch(job, query));
  const needYou = jobs.filter((job) => columnForJob(job) === "Needs you").length;
  const moved = useMovedCards(jobs, filterQuery(showHidden, query));
  useMood(jobs.some(isSubmitting) ? "work" : undefined);
  const colsRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // The List's sort lives here, so switching to another view and back keeps it.
  const [sort, setSort] = useState<SortState>(DEFAULT_SORT);
  // A tab panel with nothing focusable inside is focusable itself, so keyboard users can reach it. This sets the
  // attribute on the panel directly, after each render, because it depends on what the panel holds.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (panel === null) return;
    const candidates = Array.from(panel.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, [tabindex]"));
    const contentFocusable = candidates.some(
      (element) =>
        element !== panel &&
        element !== colsRef.current &&
        !element.hasAttribute("disabled") &&
        element.getAttribute("tabindex") !== "-1",
    );
    // An empty board is already a tab stop itself (#cols), so the panel does not add a second one.
    const colsIsStop = colsRef.current?.getAttribute("tabindex") === "0";
    if (contentFocusable || colsIsStop) panel.removeAttribute("tabindex");
    else panel.setAttribute("tabindex", "0");
  });

  const focusedCard = useRef<string | undefined>(undefined);

  // Runs after each render. Only a focus lost to the page body is put back, so a click on empty space keeps it there.
  useEffect(() => {
    if (view !== "board") return;
    const cols = colsRef.current;
    const link = focusedCard.current;
    if (cols === null || link === undefined) return;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    const card = Array.from(cols.querySelectorAll<HTMLElement>("a.kc")).find(
      (element) => element.getAttribute("href") === link,
    );
    if (card === undefined) {
      focusedCard.current = undefined;
      focusPageHeading();
      return;
    }
    card.focus({ preventScroll: true });
  });

  const boardEmpty = matching.length === 0;

  return (
    <div id="bview">
      <div className="strip">
        <span>
          <b><Counter value={jobs.length + notShown} /></b> {jobs.length + notShown === 1 ? "job" : "jobs"}
        </span>
        <span className="sep">·</span>
        <span>
          <b><Counter value={needYou} /></b> need you
        </span>
        {searching ? <span className="sep">·</span> : null}
        <span className="dim" aria-live="polite" aria-atomic="true">
          {!searching
            ? ""
            : notShown > 0
              ? `Showing ${String(matching.length)} of ${String(jobs.length)} loaded jobs. The search covers loaded jobs only.`
              : `Showing ${String(matching.length)} of ${String(jobs.length)} jobs`}
        </span>
        <label className="row sp">
          <button
            type="button"
            className="sw"
            role="switch"
            aria-checked={showHidden}
            aria-label="Show saved, skipped, and failed"
            onClick={() => {
              setSearchParams(jobsParams(!showHidden, query, view), { replace: true });
            }}
          />
          <span className="small">Saved, skipped, and failed</span>
        </label>
      </div>
      {pull === undefined ? null : <PullStatus pull={pull} matches={found > 0} />}
      <div
        role="tabpanel"
        id={`jobs-panel-${view}`}
        aria-labelledby={`jobs-tab-${view}`}
        className="bpanel"
        ref={panelRef}
      >
        {view !== "board" && notShown > 0 ? (
          <p className="small colnote board-notshown">
            {notShown.toLocaleString()} more matching {notShown === 1 ? "job was" : "jobs were"} not loaded. Narrow
            your titles or locations.
          </p>
        ) : null}
        {view === "list" ? (
          <JobsListView
            jobs={matching}
            totalJobs={jobs.length}
            searching={searching}
            showHidden={showHidden}
            search={search}
            sort={sort}
            onSort={setSort}
          />
        ) : view === "timeline" ? (
          <JobsTimelineView
            jobs={matching}
            totalJobs={jobs.length}
            searching={searching}
            showHidden={showHidden}
            search={search}
          />
        ) : (
          <div
            id="cols"
            ref={colsRef}
            tabIndex={boardEmpty ? 0 : undefined}
            role={boardEmpty ? "region" : undefined}
            aria-label={boardEmpty ? "Jobs board" : undefined}
            onFocus={(event) => {
              const link = focusedCardOf(event.target);
              if (link !== undefined) focusedCard.current = link;
            }}
            onBlur={(event) => {
              if (focusLeft(event)) focusedCard.current = undefined;
            }}
          >
            {columns.map((column) => {
              // The total is the column's, whatever the search hides.
              const hidden = column === "Found" ? notShown : 0;
              const total = visible.filter((job) => columnForJob(job) === column).length + hidden;
              const cards = matching.filter((job) => columnForJob(job) === column);
              return (
                <section
                  key={column}
                  className="col"
                  aria-label={column}
                  data-column={column}
                >
                  <div className="colh">
                    <span>{column}</span>
                    <span>{total}</span>
                  </div>
                  <div className="cl">
                    {cards.length === 0 ? (
                      <div className="empty">Nothing here</div>
                    ) : null}
                    {cards.map((job) => (
                      <JobCard
                        key={job.id}
                        to={applicationHref(job.id, search)}
                        company={job.company}
                        title={job.title}
                        platform={job.platform}
                        stage={job.stage}
                        outcome={job.outcome}
                        activity={job.activity}
                        moved={moved.has(job.id)}
                        paused={job.paused}
                        guided={job.guided}
                        applyQueue={job.applyQueue}
                        writing={job.writing}
                        found={
                          column === "Found"
                            ? { location: job.location, remote: job.remote === true, foundAt: job.foundAt }
                            : undefined
                        }
                      />
                    ))}
                    {hidden > 0 ? (
                      <p className="small colnote">
                        Showing the {found} newest. {hidden.toLocaleString()} more {hidden === 1 ? "matches" : "match"}.
                        Narrow your titles or locations to see fewer.
                      </p>
                    ) : null}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
