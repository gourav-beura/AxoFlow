import { useMemo, useRef, type CSSProperties } from "react";
import { Link } from "react-router";
import type { Job } from "../../api/types.ts";
import { StatusChip } from "../../components/Chip.tsx";
import { CompanyMark } from "../../components/CompanyMark.tsx";
import { platformName } from "../../components/homeFilter.ts";
import { jobStatus } from "../../components/jobStatus.ts";
import { jobHrefInView, listEmptyMessage } from "./JobsListView.tsx";

type DayJob = { readonly job: Job; readonly timestamp: number; readonly timeLabel: string; readonly iso: string };

type DayGroup = {
  readonly key: string;
  readonly label: string;
  readonly isToday: boolean;
  readonly jobs: readonly DayJob[];
};

function localDayKey(date: Date): string {
  const year = String(date.getFullYear());
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatDayLabel(date: Date): string {
  const options: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" };
  if (date.getFullYear() !== new Date().getFullYear()) options.year = "numeric";
  return date.toLocaleDateString("en-US", options);
}

function formatTimeLabel(date: Date): string {
  return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

function groupBySubmittedDay(jobs: readonly Job[]): { readonly days: readonly DayGroup[]; readonly undatedCount: number } {
  const todayKey = localDayKey(new Date());
  const buckets = new Map<string, { label: string; isToday: boolean; items: DayJob[] }>();
  let undatedCount = 0;

  for (const job of jobs) {
    if (job.submittedAt === null || job.submittedAt.trim() === "") {
      undatedCount += 1;
      continue;
    }
    const parsed = new Date(job.submittedAt);
    const timestamp = parsed.getTime();
    if (Number.isNaN(timestamp)) {
      undatedCount += 1;
      continue;
    }
    const key = localDayKey(parsed);
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      bucket = { label: formatDayLabel(parsed), isToday: key === todayKey, items: [] };
      buckets.set(key, bucket);
    }
    bucket.items.push({ job, timestamp, timeLabel: formatTimeLabel(parsed), iso: job.submittedAt });
  }

  const days: DayGroup[] = Array.from(buckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, bucket]) => ({
      key,
      label: bucket.label,
      isToday: bucket.isToday,
      jobs: [...bucket.items].sort((a, b) => a.timestamp - b.timestamp || a.job.id.localeCompare(b.job.id)),
    }));

  return { days, undatedCount };
}

function undatedSentence(count: number): string {
  return `${String(count)} ${count === 1 ? "job has" : "jobs have"} no recorded submission date.`;
}

export function JobsTimelineView({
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
  const { days, undatedCount } = useMemo(() => groupBySubmittedDay(jobs), [jobs]);
  const latestHeading = useRef<HTMLHeadingElement>(null);

  if (days.length === 0) {
    let message: string;
    if (jobs.length === 0 && (searching || totalJobs > 0)) {
      // Nothing matches, or every job is hidden: say the same as the List.
      message = listEmptyMessage(searching, totalJobs, showHidden);
    } else if (undatedCount > 0) {
      message = `No submitted dates yet. ${undatedSentence(undatedCount)}`;
    } else {
      message = "No submitted dates yet. Jobs appear on the timeline once they have a submitted date.";
    }
    return (
      <div className="card cardp tl-empty">
        <p className="empty">{message}</p>
      </div>
    );
  }

  return (
    <div className="tlstack">
      <div className="tlbar">
        {undatedCount > 0 ? (
          <p className="small tl-note">
            {undatedCount} {undatedCount === 1 ? "job" : "jobs"} without a submitted date{" "}
            {undatedCount === 1 ? "is" : "are"} not placed on the timeline.
          </p>
        ) : (
          <span />
        )}
        {days.length > 1 ? (
          <button
            type="button"
            className="btn sec tl-latest"
            onClick={() => {
              const heading = latestHeading.current;
              if (heading === null) return;
              // Scroll only the timeline, to the start of the day, so the whole section and the focus ring are visible.
              const section = heading.closest("section");
              const container = heading.closest(".tlw");
              if (section !== null && container !== null) {
                const outer = container.getBoundingClientRect();
                const inner = section.getBoundingClientRect();
                container.scrollTop += inner.top - outer.top - container.clientTop;
                if (inner.left < outer.left) container.scrollLeft -= outer.left - inner.left;
                else if (inner.right > outer.right) container.scrollLeft += inner.right - outer.right;
              }
              heading.focus({ preventScroll: true });
            }}
          >
            Go to latest
          </button>
        ) : null}
      </div>
      <div className="tlw">
        {days.map((day, index) => (
          <section
            key={day.key}
            className={day.isToday ? "tld today" : "tld"}
            aria-label={day.isToday ? `${day.label}, Today` : day.label}
          >
            <div className="tlh">
              <h2 className="tlhd" tabIndex={-1} ref={index === days.length - 1 ? latestHeading : undefined}>
                {day.label}
                {day.isToday ? " · Today" : ""}
              </h2>
              <span>
                {day.jobs.length}
                <span className="sr"> {day.jobs.length === 1 ? "job" : "jobs"}</span>
              </span>
            </div>
            <ul className="cl" role="list">
              {day.jobs.map(({ job, timeLabel, iso }) => {
                const company = job.company ?? platformName(job.platform);
                const status = jobStatus(job);
                const style = { "--st": `var(--dot-${status.tone})` } as CSSProperties;
                return (
                  <li key={job.id}>
                    <Link to={jobHrefInView(job.id, search, "timeline")} data-job={job.id} className="tc" style={style}>
                      <span className="kh">
                        <CompanyMark name={company} />
                        <span className="kn">
                          <b>{company}</b>
                          <span className="r">{job.title ?? "Untitled role"}</span>
                        </span>
                      </span>
                      <StatusChip status={status} />
                      <time className="small" dateTime={iso}>
                        {status.label === "Submitted" ? null : <span className="sr">Submitted </span>}
                        {timeLabel}
                      </time>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
