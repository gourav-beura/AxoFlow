import { useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type Ref } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { SAMPLE_DATA } from "../../api/config.ts";
import { Chip, StatusChip } from "../../components/Chip.tsx";
import { includeHidden, jobsHref, searchText } from "../../components/hiddenFilter.ts";
import { homeHref, openedFromHome } from "../../components/homeFilter.ts";
import { Icon } from "../../components/Icon.tsx";
import type { JobReport } from "../../components/JobHeadingContext.tsx";
import { jobStatus } from "../../components/jobStatus.ts";
import { AccountMenu } from "./AccountMenu.tsx";
import { jobPath } from "./nav.ts";
import { ThemeSwitch } from "./ThemeSwitch.tsx";

// The width the stylesheet calls narrow.
const NARROW = "(max-width: 899px)";
const narrowQuery = (): MediaQueryList | undefined =>
  typeof globalThis.matchMedia === "function" ? globalThis.matchMedia(NARROW) : undefined;

function useNarrow(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const query = narrowQuery();
      query?.addEventListener("change", changed);
      return () => { query?.removeEventListener("change", changed); };
    },
    () => narrowQuery()?.matches ?? false,
    () => false,
  );
}

type JobsView = "board" | "list" | "timeline";

const JOBS_VIEWS: readonly (readonly [JobsView, string])[] = [
  ["board", "Board"],
  ["list", "List"],
  ["timeline", "Timeline"],
];

function jobsViewFromSearch(search: string): JobsView {
  const value = new URLSearchParams(search).get("view");
  return value === "list" || value === "timeline" ? value : "board";
}

// The Jobs address the back link returns to, keeping the view the job was opened from.
function jobsBackHref(search: string): string {
  const base = jobsHref(search);
  if (openedFromHome(search)) return base;
  const view = jobsViewFromSearch(search);
  if (view === "board") return base;
  const [path, query = ""] = base.split("?");
  const params = new URLSearchParams(query);
  params.set("view", view);
  return `${path ?? base}?${params.toString()}`;
}

// Set when the view switch unmounts while one of its tabs has the focus, as when the window crosses the narrow
// width and the switch moves to its other place. The switch that mounts next puts the focus back.
let switchHadFocus = false;

function jobsParams(hidden: boolean, text: string, view: JobsView): string {
  const query = new URLSearchParams();
  if (hidden) query.set("hidden", "1");
  if (text !== "") query.set("q", text);
  if (view !== "board") query.set("view", view);
  const encoded = query.toString();
  return encoded === "" ? "" : `?${encoded}`;
}

// Switches between Board, List and Timeline on /jobs while preserving active search and hidden-jobs filters.
function JobsViewSwitch() {
  const [params, setParams] = useSearchParams();
  const current = jobsViewFromSearch(params.toString());
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const currentRef = useRef(current);
  // aria-controls names the panel only while it is on the page (not while jobs load or fail to load). The attribute is
  // set on the tabs directly, after each render, because the panel belongs to the page below.
  useLayoutEffect(() => {
    currentRef.current = current;
  });

  useLayoutEffect(() => {
    const exists = document.getElementById(`jobs-panel-${current}`) !== null;
    JOBS_VIEWS.forEach(([key], index) => {
      const tab = tabRefs.current[index];
      if (tab === null || tab === undefined) return;
      if (key === current && exists) tab.setAttribute("aria-controls", `jobs-panel-${key}`);
      else tab.removeAttribute("aria-controls");
    });
  });

  // A layout effect, so the cleanup runs while the old tabs are still in the page and can see which one has the
  // focus. A passive cleanup runs after they are removed, when the focus has already fallen back to the page.
  useLayoutEffect(() => {
    if (switchHadFocus) {
      switchHadFocus = false;
      const index = JOBS_VIEWS.findIndex(([key]) => key === currentRef.current);
      tabRefs.current[index]?.focus();
    }
    const tabs = tabRefs.current;
    return () => {
      const active = document.activeElement;
      if (active !== null && tabs.some((tab) => tab === active)) switchHadFocus = true;
    };
    // Runs once per mount: the switch is mounted again when it moves across the narrow width.
  }, []);

  function selectView(next: JobsView, moveFocus: boolean): void {
    const search = params.toString();
    setParams(jobsParams(includeHidden(search), searchText(search), next), { replace: true });
    if (moveFocus) {
      const index = JOBS_VIEWS.findIndex(([key]) => key === next);
      tabRefs.current[index]?.focus();
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number): void {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const count = JOBS_VIEWS.length;
    let nextIndex: number | undefined;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") nextIndex = (index + 1) % count;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") nextIndex = (index - 1 + count) % count;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = count - 1;
    if (nextIndex === undefined) return;
    const entry = JOBS_VIEWS[nextIndex];
    if (entry === undefined) return;
    event.preventDefault();
    selectView(entry[0], true);
  }

  return (
    <div className="seg" role="tablist" aria-label="Jobs view">
      {JOBS_VIEWS.map(([key, label], index) => {
        const active = current === key;
        return (
          <button
            key={key}
            ref={(element) => { tabRefs.current[index] = element; }}
            type="button"
            role="tab"
            id={`jobs-tab-${key}`}
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => { selectView(key, false); }}
            onKeyDown={(event) => { onKeyDown(event, index); }}
            data-label={label}
          >
            <span className="seg-label">{label}</span>
          </button>
        );
      })}
    </div>
  );
}

// Filters the jobs already loaded. The text is held here while it is typed, and written to the address.
function Search() {
  const [params, setParams] = useSearchParams();
  const [value, setValue] = useState(() => searchText(params.toString()));
  return (
    <label className="search">
      <Icon name="search" size={14} stroke={2} />
      <input
        type="search"
        placeholder="Search jobs"
        aria-label="Search jobs"
        value={value}
        onChange={(event) => {
          const search = params.toString();
          setValue(event.target.value);
          setParams(jobsParams(includeHidden(search), event.target.value, jobsViewFromSearch(search)), { replace: true });
        }}
      />
    </label>
  );
}

// The page's name, what belongs beside it on the board and on a job, and the theme and account buttons at the far right.
export function Toolbar({
  title,
  headingRef,
  job,
}: {
  readonly title: string;
  readonly headingRef: Ref<HTMLHeadingElement>;
  readonly job: JobReport | undefined;
}) {
  const { pathname, search } = useLocation();
  const onJob = jobPath(pathname);
  const onJobs = pathname === "/jobs" || pathname === "/jobs/";
  const fromHome = onJob && openedFromHome(search);
  const narrow = useNarrow();
  const viewSwitch = onJobs ? <JobsViewSwitch /> : null;
  const searchField = onJobs ? <Search /> : null;
  return (
    <header id="toolbar">
      {onJob ? (
        <Link
          to={fromHome ? homeHref(pathname, search) : jobsBackHref(search)}
          state={fromHome ? { restore: true } : undefined}
          className="btn ghost"
        >
          <Icon name="back" size={14} stroke={2} />
          {fromHome ? "Home" : "Jobs"}
        </Link>
      ) : null}
      <h1 id="view-heading" className="ttl" tabIndex={-1} ref={headingRef}>
        {title}
      </h1>
      {narrow ? null : viewSwitch}
      {narrow ? null : searchField}
      {job === undefined ? null : (
        <>
          <StatusChip status={jobStatus(job)} />
          {job.paused ? <Chip label="Paused" tone="orange" /> : null}
          {job.guided ? <Chip label="Guided" tone="gray" /> : null}
        </>
      )}
      <div className="grow">
        {SAMPLE_DATA ? <Chip label="Sample data" tone="orange" /> : null}
        {job?.postingUrl === undefined ? null : (
          <a className="btn sec" href={job.postingUrl} target="_blank" rel="noopener noreferrer">
            <Icon name="link" size={14} stroke={2} />
            Open posting
          </a>
        )}
        <ThemeSwitch />
        <AccountMenu />
      </div>
      {/* On their own line below, so last in the page too. */}
      {narrow ? viewSwitch : null}
      {narrow ? searchField : null}
    </header>
  );
}
