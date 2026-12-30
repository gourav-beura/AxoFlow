import { useMemo, useState, type MouseEvent } from "react";
import { Link } from "react-router";
import type { Job } from "../../api/types.ts";
import { Chip, StatusChip } from "../../components/Chip.tsx";
import { CompanyMark } from "../../components/CompanyMark.tsx";
import { applicationHref } from "../../components/hiddenFilter.ts";
import { platformName } from "../../components/homeFilter.ts";
import { isSubmitting, jobStatus } from "../../components/jobStatus.ts";
import { ScoreRing } from "../../components/ScoreRing.tsx";
import { BOARD_COLUMNS, columnForJob, FILTER_COLUMNS, type Column } from "./columns.ts";

type SortKey = "company" | "role" | "location" | "status" | "match" | "source";
type SortDir = "asc" | "desc";
type SortState = { readonly key: SortKey; readonly dir: SortDir };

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
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function updateText(job: Job): string {
  if (isSubmitting(job)) return "Submitting";
  if (job.activity !== null && job.activity !== "") return job.activity;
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
      const sa = a.score ?? -1;
      const sb = b.score ?? -1;
      primary = sa - sb;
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

export function JobsListView({
  jobs,
  totalJobs,
  searching,
  showHidden,
  search,
}: {
  readonly jobs: readonly Job[];
  readonly totalJobs: number;
  readonly searching: boolean;
  readonly showHidden: boolean;
  readonly search: string;
}) {
  const [sort, setSort] = useState<SortState>({ key: "status", dir: "asc" });

  const rows = useMemo(() => [...jobs].sort((a, b) => compareJobs(a, b, sort)), [jobs, sort]);

  function toggleSort(key: SortKey): void {
    setSort((current) => {
      if (current.key === key) {
        return { key, dir: current.dir === "asc" ? "desc" : "asc" };
      }
      return { key, dir: key === "match" ? "desc" : "asc" };
    });
  }

  const emptyMessage = searching
    ? "No jobs match your search."
    : totalJobs === 0
      ? "No jobs yet. Jobs will appear here once a search runs."
      : showHidden
        ? "No jobs to show."
        : "No active jobs to show. Turn on Saved, skipped, and failed to see hidden jobs.";

  return (
    <div className="card tw board-tw">
      <table className="tbl board-tbl">
        <thead>
          <tr>
            {SORTABLE_COLUMNS.map(([key, label]) => {
              const active = sort.key === key;
              const ariaSort = active ? (sort.dir === "asc" ? "ascending" : "descending") : "none";
              return (
                <th key={key} scope="col" aria-sort={ariaSort}>
                  <button
                    type="button"
                    className="thb"
                    onClick={() => { toggleSort(key); }}
                  >
                    {label}
                    {active ? <SortChevron dir={sort.dir} /> : null}
                  </button>
                </th>
              );
            })}
            <th scope="col">Update</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={7} className="empty">
                {emptyMessage}
              </td>
            </tr>
          ) : (
            rows.map((job) => {
              const company = companyLabel(job);
              const status = jobStatus(job);
              return (
                <tr key={job.id} className="trow" onClick={openFromRow}>
                  <td>
                    <Link to={applicationHref(job.id, search)} data-job={job.id} className="lnk">
                      <CompanyMark name={company} />
                      <b>{company}</b>
                    </Link>
                  </td>
                  <td>{job.title ?? "Untitled role"}</td>
                  <td className="small">
                    {job.location !== null && job.location.trim() !== "" ? job.location : job.remote === true ? "" : "Not listed"}
                    {job.remote === true ? (
                      <>
                        {job.location !== null && job.location.trim() !== "" ? " " : null}
                        <span className="chip gray">Remote</span>
                      </>
                    ) : null}
                  </td>
                  <td>
                    <span className="row wrap">
                      <StatusChip status={status} />
                      {job.paused ? <Chip label="Paused" tone="orange" /> : null}
                    </span>
                  </td>
                  <td>
                    {job.score === null ? (
                      <span className="small when">Not scored</span>
                    ) : (
                      <ScoreRing score={job.score} />
                    )}
                  </td>
                  <td>
                    <span className="row wrap">
                      <span>{platformName(job.platform)}</span>
                      {job.guided ? <Chip label="Guided" tone="gray" /> : null}
                    </span>
                  </td>
                  <td className="small">{updateText(job)}</td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
