import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { NavigationType, useLocation, useNavigationType, useSearchParams } from "react-router";
import type { Job, Pull } from "../../api/types.ts";
import { Axolotl } from "../../components/Axolotl.tsx";
import { matchesSearch } from "../../components/hiddenFilter.ts";
import {
  homeFilters,
  homeQuery,
  isFiltered,
  matchesHome,
  newestFirst,
  STEP,
  type HomeFilters,
} from "../../components/homeFilter.ts";
import { isListed } from "../../components/jobStatus.ts";
import { focusLeft, focusPageHeading } from "../../components/LoadStatus.tsx";
import { FOUND_SOURCE, PullStatus } from "../../components/PullStatus.tsx";
import { Counter } from "../../components/react-bits/Counter.tsx";
import { SpotlightCard } from "../../components/react-bits/SpotlightCard.tsx";
import { Filters, SearchField } from "./Filters.tsx";
import { JobGrid } from "./JobGrid.tsx";
import { JobTable } from "./JobTable.tsx";

// Where Home was scrolled when a job was last opened from it. In memory only.
let left: { readonly query: string; readonly top: number } | undefined;

const content = (): HTMLElement | null => document.getElementById("content");

// Puts the scroll back after the browser's Back or the job page's "Home" link, and starts the next page at its top.
function useKeptPlace(query: string): (event: MouseEvent) => void {
  const type = useNavigationType();
  const sent = useLocation().state as { restore?: boolean } | null;
  const [back] = useState(() => type === NavigationType.Pop || sent?.restore === true);
  const [opened] = useState(query);
  useLayoutEffect(() => {
    const scroller = content();
    if (scroller !== null) scroller.scrollTop = back && left?.query === opened ? left.top : 0;
    return () => {
      if (scroller !== null) scroller.scrollTop = 0;
    };
  }, [back, opened]);
  return (event) => {
    if (event.target instanceof Element && event.target.closest("a[data-job]") !== null) {
      left = { query, top: content()?.scrollTop ?? 0 };
    }
  };
}

// Keeps the focus on a job's link through a refresh. A job that left the list gives it to the page heading.
function useKeptFocus() {
  const list = useRef<HTMLDivElement>(null);
  const focused = useRef<string | undefined>(undefined);
  // Runs after each render. Only a focus lost to the page body is put back.
  useEffect(() => {
    const id = focused.current;
    if (id === undefined) return;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    // With no job left to list, the list itself is gone too.
    const link = list.current?.querySelector<HTMLElement>(`a[data-job="${id}"]`) ?? null;
    if (link === null) {
      focused.current = undefined;
      focusPageHeading();
      return;
    }
    link.focus({ preventScroll: true });
  });
  return {
    list,
    onFocus: (event: { readonly target: EventTarget }) => {
      if (!(event.target instanceof Element)) return;
      const id = event.target.closest("a[data-job]")?.getAttribute("data-job");
      if (id !== null && id !== undefined) focused.current = id;
    },
    onBlur: (event: { readonly target: EventTarget; readonly relatedTarget: EventTarget | null }) => {
      if (focusLeft(event)) focused.current = undefined;
    },
  };
}

function Count({ matching, total, filtered }: { readonly matching: number; readonly total: number; readonly filtered: boolean }) {
  const noun = total === 1 ? "job" : "jobs";
  const spoken = filtered ? `${String(matching)} of ${String(total)} ${noun}, newest first` : `${String(total)} ${noun}, newest first`;
  return (
    <p className="small">
      {/* The digits roll for the eye. A screen reader gets the new sentence once, from the line beside them. */}
      <span aria-hidden="true">
        <Counter value={matching} />
        {filtered ? <> of <Counter value={total} /></> : null} {noun}, newest first
      </span>
      <span className="sr" aria-live="polite" aria-atomic="true">{spoken}</span>
    </p>
  );
}

export function HomeView({ jobs, pull }: { readonly jobs: readonly Job[]; readonly pull?: Pull | undefined }) {
  const [params, setParams] = useSearchParams();
  const search = params.toString();
  // Held here as well as in the address: the address follows a moment later, and a field bound to it would lose the caret.
  const [state, setState] = useState(() => ({ search, filters: homeFilters(search) }));
  if (state.search !== search) setState({ search, filters: homeFilters(search) });
  const filters = state.filters;
  // The jobs that "Show more" has just added. Held by ID, so a refresh that moves the others does not fade them in.
  const [added, setAdded] = useState<readonly string[]>([]);

  const change = (next: Partial<HomeFilters>, addedIds: readonly string[] = []): void => {
    // A new search or filter starts again at the first jobs; a change of view keeps the number shown.
    const filtersChanged = !("view" in next) && !("shown" in next);
    const merged = { ...filters, ...next, ...(filtersChanged ? { shown: STEP } : {}) };
    setAdded(addedIds);
    setState({ search: state.search, filters: merged });
    setParams(homeQuery(merged), { replace: true });
  };

  const listed = newestFirst(jobs.filter(isListed));
  const matching = listed.filter((job) => matchesSearch(job, filters.text) && matchesHome(job, filters));
  const shown = matching.slice(0, filters.shown);
  const rest = matching.length - shown.length;
  const notShown = pull?.notShown ?? 0;
  const sources = [...new Set([...listed.map((job) => job.platform), ...(filters.source === "" ? [] : [filters.source])])]
    .sort((a, b) => a.localeCompare(b));

  const keepPlace = useKeptPlace(homeQuery(filters));
  const { list, onFocus, onBlur } = useKeptFocus();
  const searchField = useRef<HTMLInputElement>(null);
  // The first added job takes the focus, once.
  const toFocus = useRef<string | undefined>(undefined);
  useEffect(() => {
    const id = toFocus.current;
    if (id === undefined) return;
    toFocus.current = undefined;
    list.current?.querySelector<HTMLElement>(`a[data-job="${id}"]`)?.focus({ preventScroll: true });
  });

  const status = pull === undefined ? null : <PullStatus pull={pull} matches={jobs.some((job) => job.source === FOUND_SOURCE)} />;

  return (
    <div className="pad stack home" onClickCapture={keepPlace}>
      {listed.length === 0 ? (
        <>
          {status}
          <SpotlightCard className="card cardp home-empty">
            <Axolotl size={72} />
            <b>No jobs here yet</b>
          </SpotlightCard>
        </>
      ) : (
        <>
          <SearchField ref={searchField} value={filters.text} onChange={(text) => { change({ text }); }} />
          <Filters filters={filters} sources={sources} onChange={change} />
          <Count matching={matching.length} total={listed.length} filtered={isFiltered(filters)} />
          {status}
          <div ref={list} onFocus={onFocus} onBlur={onBlur}>
            {matching.length === 0 ? (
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
              <JobTable jobs={shown} filters={filters} added={added} />
            ) : (
              <JobGrid jobs={shown} filters={filters} added={added} />
            )}
          </div>
          {rest > 0 ? (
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
          ) : notShown > 0 ? (
            <p className="small">
              {notShown.toLocaleString()} more {notShown === 1 ? "job matches" : "jobs match"}. Search and filters cover
              the {listed.length} loaded jobs only.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
