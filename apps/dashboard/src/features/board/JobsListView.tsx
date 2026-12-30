import { useMemo, type FocusEvent, type MouseEvent } from "react";
import { Link } from "react-router";
import type { Job } from "../../api/types.ts";
import { Chip, StatusChip } from "../../components/Chip.tsx";
import { CompanyMark } from "../../components/CompanyMark.tsx";
import { applicationHref } from "../../components/hiddenFilter.ts";
import { platformName } from "../../components/homeFilter.ts";
import { isSubmitting, jobStatus } from "../../components/jobStatus.ts";
import { ScoreRing } from "../../components/ScoreRing.tsx";
import { BOARD_COLUMNS, columnForJob, FILTER_COLUMNS, type Column } from "./columns.ts";

export type SortKey = "company" | "role" | "location" | "status" | "match" | "source";
export type SortDir = "asc" | "desc";
export type SortState = { readonly key: SortKey; readonly dir: SortDir };

export const DEFAULT_SORT: SortState = { key: "status", dir: "asc" };

const COLUMN_ORDER: Readonly<Record<Column, number>> = Object.fromEntries(
  [...BOARD_COLUMNS, ...FILTER_COLUMNS].map((col, idx) => [col, idx]),
) as Record<Column, number>;

const SORTABLE_COLUMNS: readonly (readonly [SortKey, string])[] = [
  ["company", "Company"],
  ["role", "Role"],
  ["location", "Location"],
  ["status", "Status"],
  ["match", "Match"],
  ["source", "Source"],
];

// The job link keeps the List view, so going back from the job returns to the List.
export function jobHrefInView(id: string, search: string, view: "list" | "timeline"): string {
  const href = applicationHref(id, search);
  const [path, query = ""] = href.split("?");
  const params = new URLSearchParams(query);
  params.set("view", view);
  return `${path ?? href}?${params.toString()}`;
}

function companyLabel(job: Job): string {
  return job.company ?? platformName(job.platform);
}

function locationLabel(job: Job): string {
  if (job.location !== null && job.location.trim() !== "") return job.location;
  return job.remote === true ? "Remote" : "Not listed";
}

function formatShortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
  if (date.getFullYear() !== new Date().getFullYear()) options.year = "numeric";
  return date.toLocaleDateString("en-US", options);
}

function updateText(job: Job): string {
  if (isSubmitting(job)) return "Submitting";
  // The status chip already shows the activity for most jobs; the Update slot then keeps the actual date.
  if (job.activity !== null && job.activity !== "" && jobStatus(job).label !== job.activity) return job.activity;
  const formatted = formatShortDate(job.updatedAt);
  return formatted === "" ? "Updated" : `Updated ${formatted}`;
}

function compareJobs(a: Job, b: Job, sort: SortState): number {
  const dir = sort.dir === "asc" ? 1 : -1;
  let primary = 0;
  switch (sort.key) {
    case "company":
      primary = companyLabel(a).localeCompare(companyLabel(b));
      break;
    case "role":
      primary = (a.title ?? "").localeCompare(b.title ?? "");
      break;
    case "location":
      primary = locationLabel(a).localeCompare(locationLabel(b));
      break;
    case "status": {
      const colDiff = COLUMN_ORDER[columnForJob(a)] - COLUMN_ORDER[columnForJob(b)];
      primary = colDiff !== 0 ? colDiff : jobStatus(a).label.localeCompare(jobStatus(b).label);
      break;
    }
    case "match": {
      // Unscored jobs stay last whichever way Match is sorted.
      if (a.score === null || b.score === null) {
        if (a.score === null && b.score === null) primary = 0;
        else return a.score === null ? 1 : -1;
      } else {
        primary = a.score - b.score;
      }
      break;
    }
    case "source":
      primary = platformName(a.platform).localeCompare(platformName(b.platform));
      break;
  }
  if (primary !== 0) return primary * dir;
  const byCompany = companyLabel(a).localeCompare(companyLabel(b));
  return byCompany !== 0 ? byCompany : a.id.localeCompare(b.id);
}

// A press anywhere in a row opens its link, matching Home's JobTable.
function openFromRow(event: MouseEvent<HTMLTableRowElement>): void {
  if (!(event.target instanceof Element) || event.target.closest("a, button") !== null) return;
  const link = event.currentTarget.querySelector("a");
  if (link === null) return;
  const href = link.getAttribute("href");
  if (href !== null && (event.metaKey || event.ctrlKey || event.shiftKey)) window.open(href, "_blank", "noopener");
  else link.click();
}

// Keeps the focused control visible. The sticky header can cover a job link reached with Shift+Tab, so #content is
// scrolled up until the link is below the header. On a narrow screen the table also scrolls sideways inside its
// wrapper, so the wrapper is scrolled sideways until the focused control and its outline are fully inside it.
function revealFocused(event: FocusEvent<HTMLDivElement>): void {
  const wrap = event.currentTarget;
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const header = wrap.querySelector("th");
  const scroller = wrap.closest("#content");
  if (header !== null && scroller !== null && target.closest("tbody") !== null) {
    const covered = header.getBoundingClientRect().bottom + 4 - target.getBoundingClientRect().top;
    if (covered > 0) scroller.scrollTop -= covered;
  }
  if (wrap.scrollWidth <= wrap.clientWidth) return;
  const pad = 4;
  const outer = wrap.getBoundingClientRect();
  const inner = target.getBoundingClientRect();
  if (inner.left - pad < outer.left) wrap.scrollLeft -= outer.left - (inner.left - pad);
  else if (inner.right + pad > outer.right) wrap.scrollLeft += inner.right + pad - outer.right;
}

function SortChevron({ dir }: { readonly dir: SortDir }) {
  return (
    <svg
      className="ic"
      width={12}
      height={12}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {dir === "asc" ? <path d="M6 15l6-6 6 6" /> : <path d="M6 9l6 6 6-6" />}
    </svg>
  );
}

export function listEmptyMessage(searching: boolean, totalJobs: number, showHidden: boolean): string {
  if (searching) return "No jobs match your search.";
  if (totalJobs === 0) return "No jobs yet. Jobs will appear here once a search runs.";
  if (showHidden) return "No jobs to show.";
  return "No active jobs to show. Turn on Saved, skipped, and failed to see hidden jobs.";
}

export function JobsListView({
  jobs,
  totalJobs,
  searching,
  showHidden,
  search,
  sort,
  onSort,
}: {
  readonly jobs: readonly Job[];
  readonly totalJobs: number;
  readonly searching: boolean;
  readonly showHidden: boolean;
  readonly search: string;
  readonly sort: SortState;
  readonly onSort: (next: SortState) => void;
}) {
  const rows = useMemo(() => [...jobs].sort((a, b) => compareJobs(a, b, sort)), [jobs, sort]);

  function toggleSort(key: SortKey): void {
    if (sort.key === key) onSort({ key, dir: sort.dir === "asc" ? "desc" : "asc" });
    else onSort({ key, dir: key === "match" ? "desc" : "asc" });
  }

  return (
    <div className="card tw board-tw" onFocus={revealFocused}>
      <div className="jl-sort-label">Sort by</div>
      <table className="tbl board-tbl" aria-label="Jobs" role="table">
        <thead role="rowgroup">
          <tr role="row">
            {SORTABLE_COLUMNS.map(([key, label]) => {
              const active = sort.key === key;
              const ariaSort = active ? (sort.dir === "asc" ? "ascending" : "descending") : "none";
              return (
                <th key={key} scope="col" role="columnheader" aria-sort={ariaSort}>
                  <button type="button" className="thb" onClick={() => { toggleSort(key); }}>
                    {label}
                    {active ? <SortChevron dir={sort.dir} /> : null}
                  </button>
                </th>
              );
            })}
            <th scope="col" role="columnheader" className="jl-update-head"><span className="jl-update-label">Update</span></th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.length === 0 ? (
            <tr role="row">
              <td colSpan={7} role="cell" className="empty">
                {listEmptyMessage(searching, totalJobs, showHidden)}
              </td>
            </tr>
          ) : (
            rows.map((job) => {
              const company = companyLabel(job);
              const status = jobStatus(job);
              return (
                <tr key={job.id} role="row" className="trow" onClick={openFromRow}>
                  <td role="cell" className="jl-company">
                    <Link
                      to={jobHrefInView(job.id, search, "list")}
                      data-job={job.id}
                      className="lnk"
                      aria-describedby={`jobs-role-${job.id}`}
                    >
                      <CompanyMark name={company} />
                      <b>{company}</b>
                    </Link>
                  </td>
                  <td role="cell" className="jl-role" id={`jobs-role-${job.id}`}>{job.title ?? "Untitled role"}</td>
                  <td role="cell" className="small jl-loc">
                    {(() => {
                      const place = job.location !== null ? job.location.trim() : "";
                      const namedRemote = /(?:^|[^\p{L}\p{N}])remote(?:$|[^\p{L}\p{N}])/iu.test(place);
                      if (job.remote === true) {
                        if (place.toLowerCase() === "remote") return <span className="chip gray">Remote</span>;
                        if (namedRemote) return place;
                        return (
                          <>
                            {place !== "" ? <>{place} </> : null}
                            <span className="chip gray">Remote</span>
                          </>
                        );
                      }
                      return place !== "" ? place : "Not listed";
                    })()}
                  </td>
                  <td role="cell" className="jl-status">
                    <span className="row wrap">
                      <StatusChip status={status} />
                      {job.paused ? <Chip label="Paused" tone="orange" /> : null}
                    </span>
                  </td>
                  <td role="cell" className="jl-match">
                    {job.score === null ? (
                      <span className="small when">Not scored</span>
                    ) : (
                      <ScoreRing score={job.score} />
                    )}
                  </td>
                  <td role="cell" className="jl-source">
                    <span className="row wrap">
                      <span>{platformName(job.platform)}</span>
                      {job.guided ? <Chip label="Guided" tone="gray" /> : null}
                    </span>
                  </td>
                  <td role="cell" className="small jl-update">{updateText(job)}</td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
