import { useState, useSyncExternalStore, type Ref } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { SAMPLE_DATA } from "../../api/config.ts";
import { Chip, StatusChip } from "../../components/Chip.tsx";
import { filterQuery, includeHidden, jobsHref, searchText } from "../../components/hiddenFilter.ts";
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
          setValue(event.target.value);
          setParams(filterQuery(includeHidden(params.toString()), event.target.value), { replace: true });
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
  const fromHome = onJob && openedFromHome(search);
  const narrow = useNarrow();
  const searchField = pathname === "/jobs" || pathname === "/jobs/" ? <Search /> : null;
  return (
    <header id="toolbar">
      {onJob ? (
        <Link
          to={fromHome ? homeHref(pathname, search) : jobsHref(search)}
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
      {/* On its own line below, so last in the page too. */}
      {narrow ? searchField : null}
    </header>
  );
}
