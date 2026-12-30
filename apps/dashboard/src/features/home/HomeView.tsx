import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { NavigationType, useLocation, useNavigationType, useSearchParams } from "react-router";
import type { Job, Pull } from "../../api/types.ts";
import { Axolotl } from "../../components/Axolotl.tsx";
import { matchesSearch } from "../../components/hiddenFilter.ts";
import {
  bestFirst,
  homeFilters,
  homeQuery,
  isFiltered,
  matchesHome,
  newestFirst,
  STEP,
  type HomeFilters,
} from "../../components/homeFilter.ts";
import { inApplyQueue, isListed, isQueued } from "../../components/jobStatus.ts";
import { focusLeft, focusPageHeading } from "../../components/LoadStatus.tsx";
import { FOUND_SOURCE, PullStatus } from "../../components/PullStatus.tsx";
import { Counter } from "../../components/react-bits/Counter.tsx";
import { SpotlightCard } from "../../components/react-bits/SpotlightCard.tsx";
import { Toast } from "../../components/Toast.tsx";
import type { ApplyQueue } from "../../components/applyQueue.ts";
import { BatchConfirmDialog } from "./BatchConfirmDialog.tsx";
import { Filters, SearchField } from "./Filters.tsx";
import { JobGrid } from "./JobGrid.tsx";
import { JobTable } from "./JobTable.tsx";
import { BATCH_CAP, isSelectable, orderedSelection } from "./selection.ts";
import { SelectionAnnouncer, SelectionBar } from "./SelectionBar.tsx";

// Where Home was last left. In memory only.
let left: { readonly query: string; readonly top: number } | undefined;

const content = (): HTMLElement | null => document.getElementById("content");

// Keeps the place Home is left at, however it is left. The browser's Back or the job page's "Home" link puts the
// scroll back there, and the next page starts at its top.
function useKeptPlace(query: string): void {
  const type = useNavigationType();
  const sent = useLocation().state as { restore?: boolean } | null;
  const [back] = useState(() => type === NavigationType.Pop || sent?.restore === true);
  const [opened] = useState(query);
  const current = useRef(query);
  useLayoutEffect(() => { current.current = query; }, [query]);
  // A layout effect is undone while the page is still in the document, so its scroll position can still be read.
  useLayoutEffect(() => {
    const scroller = content();
    if (scroller !== null) scroller.scrollTop = back && left?.query === opened ? left.top : 0;
    return () => {
      if (scroller === null) return;
      left = { query: current.current, top: scroller.scrollTop };
      scroller.scrollTop = 0;
    };
  }, [back, opened]);
}

// One rule for a focus on Home that a render removes, whatever had it (a job's link or one of its buttons): a job's link that is listed again takes it
// back, and otherwise the page heading does. It does not leave the focus on the page body.
function useKeptFocus() {
  const home = useRef<HTMLDivElement>(null);
  const inside = useRef(false);
  const job = useRef<string | undefined>(undefined);
  // Runs after each render. A removed element leaves the focus on the body with no event.
  useEffect(() => {
    if (!inside.current) return;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    const link = job.current === undefined ? null : home.current?.querySelector<HTMLElement>(`a[data-job="${job.current}"]`);
    if (link === null || link === undefined) {
      inside.current = false;
      focusPageHeading();
      return;
    }
    link.focus({ preventScroll: true });
  });
  return {
    home,
    onFocus: (event: { readonly target: EventTarget }) => {
      if (!(event.target instanceof Element)) return;
      inside.current = true;
      job.current = event.target.closest("[data-job]")?.getAttribute("data-job") ?? undefined;
    },
    onBlur: (event: { readonly target: EventTarget; readonly relatedTarget: EventTarget | null }) => {
      if (focusLeft(event)) inside.current = false;
    },
  };
}

function Count({
  matching,
  total,
  filtered,
  sort,
}: {
  readonly matching: number;
  readonly total: number;
  readonly filtered: boolean;
  readonly sort: HomeFilters["sort"];
}) {
  const noun = total === 1 ? "job" : "jobs";
  const order = sort === "new" ? "newest first" : "best match first";
  const spoken = filtered ? `${String(matching)} of ${String(total)} ${noun}, ${order}` : `${String(total)} ${noun}, ${order}`;
  return (
    <p className="small">
      {/* The digits roll for the eye. A screen reader gets the new sentence once, from the line beside them. */}
      <span aria-hidden="true">
        <Counter value={matching} />
        {filtered ? <> of <Counter value={total} /></> : null} {noun}, {order}
      </span>
      <span className="sr" aria-live="polite" aria-atomic="true">{spoken}</span>
    </p>
  );
}

export function HomeView({
  jobs,
  pull,
  runNow,
  scoringLine,
  queue,
  filling,
  applyNote,
}: {
  readonly jobs: readonly Job[];
  readonly pull?: Pull | undefined;
  // Passed in by the live page, so a sample build holds no code that sends.
  readonly runNow?: ReactNode;
  readonly scoringLine?: ReactNode;
  // Apply and Take back, passed in by the live page for the same reason.
  readonly queue?: ApplyQueue<Job> | undefined;
  // Filling now, and the line beside Apply that says what a press does. From the live page only.
  readonly filling?: ReactNode;
  readonly applyNote?: ReactNode;
}) {
  const [params, setParams] = useSearchParams();
  const search = params.toString();
  // Held here as well as in the address: the address follows a moment later, and a field bound to it would lose the caret.
  const [state, setState] = useState(() => ({ search, filters: homeFilters(search) }));
  if (state.search !== search) setState({ search, filters: homeFilters(search) });
  const filters = state.filters;
  // The jobs that "Show more" has just added. Held by ID, so a refresh that moves the others does not fade them in.
  const [added, setAdded] = useState<readonly string[]>([]);
  // Selected eligible job IDs, in memory only (not written to URL or browser storage).
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [confirming, setConfirming] = useState(false);
  const applySelectedButton = useRef<HTMLButtonElement>(null);
  // Where focus goes after a full success or Clear selection: the first job shown, never the heading.
  const focusFirstJob = useRef(false);
  const [batchSummary, setBatchSummary] = useState("");

  const change = (next: Partial<HomeFilters>, addedIds: readonly string[] = []): void => {
    // A new search or filter starts again at the first jobs; a change of view keeps the number shown.
    const filtersChanged = !("view" in next) && !("shown" in next) && !("sort" in next);
    const merged = { ...filters, ...next, ...(filtersChanged ? { shown: STEP } : {}) };
    setAdded(addedIds);
    setState({ search: state.search, filters: merged });
    setParams(homeQuery(merged), { replace: true });
  };

  const queued = jobs.filter(isQueued).length;
  const found = jobs.filter(isListed);
  // "Best match" orders the loaded jobs from the API's own order; "Newest" groups them by the day they were found.
  const listed = filters.sort === "new" ? newestFirst(found) : bestFirst(found);
  const matching = listed.filter((job) => matchesSearch(job, filters.text) && matchesHome(job, filters));
  const shown = matching.slice(0, filters.shown);
  const rest = matching.length - shown.length;
  const notShown = pull?.notShown ?? 0;
  const sources = [...new Set([...listed.map((job) => job.platform), ...(filters.source === "" ? [] : [filters.source])])]
    .sort((a, b) => a.localeCompare(b));

  const eligibleIds = new Set(listed.filter((job) => isSelectable(job, queue)).map((job) => job.id));
  const eligibleKey = [...eligibleIds].join("\u0000");
  // A selected job that stops being eligible leaves the selection for good, so it does not come back selected.
  const [eligibleSeen, setEligibleSeen] = useState(eligibleKey);
  if (eligibleSeen !== eligibleKey) {
    setEligibleSeen(eligibleKey);
    const kept = selectedIds.filter((id) => eligibleIds.has(id));
    if (kept.length !== selectedIds.length) setSelectedIds(kept);
  }
  const selected = new Set(selectedIds.filter((id) => eligibleIds.has(id)));
  const selectedJobs = orderedSelection(selected, matching, listed);
  const matchingIds = new Set(matching.map((job) => job.id));
  const hiddenIds = new Set(selectedJobs.filter((job) => !matchingIds.has(job.id)).map((job) => job.id));
  const hiddenSelected = hiddenIds.size;

  const toggleSelect = (id: string): void => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const clearSelection = (): void => {
    setSelectedIds([]);
    setConfirming(false);
    focusFirstJob.current = true;
  };

  const startBatch = (): void => {
    if (queue === undefined || selectedJobs.length === 0 || selectedJobs.length > BATCH_CAP || queue.batching) return;
    if (selectedJobs.length === 1) {
      const only = selectedJobs[0];
      if (only !== undefined) queue.press(only, "queue");
      return;
    }
    setConfirming(true);
  };

  const runConfirmedBatch = (): void => {
    setConfirming(false);
    if (queue === undefined || selectedJobs.length === 0 || selectedJobs.length > BATCH_CAP || queue.batching) return;
    const total = selectedJobs.length;
    setBatchSummary("");
    queue.pressBatch(selectedJobs, (succeededIds) => {
      const done = new Set(succeededIds);
      setSelectedIds((prev) => prev.filter((id) => !done.has(id)));
      if (succeededIds.length === total) {
        setBatchSummary(`${String(total)} jobs queued. Nothing is sent.`);
        focusFirstJob.current = true;
      }
    });
  };

  useKeptPlace(homeQuery(filters));
  const searchField = useRef<HTMLInputElement>(null);
  // The first added job takes the focus, once. This runs before the rule below, which then finds the focus in place.
  const toFocus = useRef<string | undefined>(undefined);
  useEffect(() => {
    const id = toFocus.current;
    if (id === undefined) return;
    toFocus.current = undefined;
    document.querySelector<HTMLElement>(`a[data-job="${id}"]`)?.focus({ preventScroll: true });
  });
  const { home, onFocus, onBlur } = useKeptFocus();
  useEffect(() => {
    if (!focusFirstJob.current) return;
    focusFirstJob.current = false;
    const active = document.activeElement;
    if (active !== null && active !== document.body && home.current?.contains(active) && !active.closest(".selbar")) return;
    const first = home.current?.querySelector<HTMLElement>("a[data-job]");
    (first ?? searchField.current)?.focus({ preventScroll: true });
  });
  // The confirm closes by itself when fewer than two selected jobs are left.
  if (confirming && selectedJobs.length < 2) setConfirming(false);

  const status = pull === undefined ? null : <PullStatus pull={pull} matches={jobs.some((job) => job.source === FOUND_SOURCE && !inApplyQueue(job))} />;

  const some = listed.length > 0;
  // Each part keeps its place among the others when the last job goes or the first arrives, so the search status is
  // not remounted and its link keeps the focus.
  return (
    <div ref={home} className="pad stack home" onFocus={onFocus} onBlur={onBlur}>
      {some ? <SearchField ref={searchField} value={filters.text} onChange={(text) => { change({ text }); }} /> : null}
      {some ? <Filters filters={filters} sources={sources} onChange={change} /> : null}
      {some ? <Count matching={matching.length} total={listed.length} filtered={isFiltered(filters)} sort={filters.sort} /> : null}
      {status}
      {runNow}
      {scoringLine}
      {queued > 0 ? (
        <p className="small queue-line">
          <Counter value={queued} /> {queued === 1 ? "job" : "jobs"} queued. AxoFlow can&apos;t submit applications
          yet, so nothing is sent.
        </p>
      ) : null}
      {filling}
      {some ? applyNote : null}
      {queue === undefined ? null : <SelectionAnnouncer selectedCount={selectedJobs.length} hiddenCount={hiddenSelected} />}
      {queue === undefined ? null : (
        <SelectionBar
          selectedCount={selectedJobs.length}
          hiddenCount={hiddenSelected}
          batching={queue.batching}
          progress={queue.progress}
          applyButtonRef={applySelectedButton}
          onClear={clearSelection}
          onApply={startBatch}
        />
      )}
      {batchSummary === "" || queue?.batching === true ? null : (
        <p className="small batch-summary" data-batch-summary role="status">{batchSummary}</p>
      )}
      {!some ? (
        <SpotlightCard className="card cardp home-empty">
          <Axolotl size={72} />
          <b>No jobs here yet</b>
        </SpotlightCard>
      ) : matching.length === 0 ? (
        <SpotlightCard className="card cardp home-empty">
          <Axolotl size={72} />
          <b>No jobs match these filters</b>
          <button
            type="button"
            className="btn sec"
            onClick={() => {
              searchField.current?.focus();
              change({ text: "", source: "", location: "", remoteOnly: false });
            }}
          >
            Clear filters
          </button>
        </SpotlightCard>
      ) : filters.view === "list" ? (
        <JobTable
          jobs={shown}
          filters={filters}
          added={added}
          queue={queue}
          selected={selected}
          onToggle={toggleSelect}
        />
      ) : (
        <JobGrid
          jobs={shown}
          filters={filters}
          added={added}
          queue={queue}
          selected={selected}
          onToggle={toggleSelect}
        />
      )}
      {some && rest > 0 ? (
        <div>
          <button
            type="button"
            className="btn sec"
            onClick={() => {
              const next = matching.slice(filters.shown, filters.shown + STEP).map((job) => job.id);
              toFocus.current = next[0];
              change({ shown: filters.shown + STEP }, next);
            }}
          >
            Show more ({rest} left)
          </button>
        </div>
      ) : some && notShown > 0 ? (
        <p className="small">
          {notShown.toLocaleString()} more {notShown === 1 ? "job that matches your answers is" : "jobs that match your answers are"}{" "}
          not loaded. Search, filters and sorting cover the {listed.length} loaded jobs only.
        </p>
      ) : null}
      {confirming && selectedJobs.length > 1 ? (
        <BatchConfirmDialog
          jobs={selectedJobs}
          hiddenIds={hiddenIds}
          onCancel={() => {
            setConfirming(false);
            applySelectedButton.current?.focus({ preventScroll: true });
          }}
          onConfirm={runConfirmedBatch}
        />
      ) : null}
      {queue === undefined ? null : (
        <p className="sr" data-said aria-live="polite">
          {queue.said.text === "" ? null : <span key={queue.said.turn}>{queue.said.text}</span>}
        </p>
      )}
      {queue === undefined ? null : (
        <Toast
          messages={queue.failures}
          onDismiss={(job, keyboard) => {
            // Focused here, without `preventScroll`, so the card comes into view. Otherwise the rule above gives it the
            // focus and the page does not move.
            if (keyboard) home.current?.querySelector<HTMLElement>(`a[data-job="${job}"]`)?.focus();
            queue.dismiss();
          }}
        />
      )}
    </div>
  );
}
