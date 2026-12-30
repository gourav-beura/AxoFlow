import { useMemo, type CSSProperties } from "react";
import { Link } from "react-router";
import type { Job } from "../../api/types.ts";
import { StatusChip } from "../../components/Chip.tsx";
import { CompanyMark } from "../../components/CompanyMark.tsx";
import { applicationHref } from "../../components/hiddenFilter.ts";
import { platformName } from "../../components/homeFilter.ts";
import { jobStatus } from "../../components/jobStatus.ts";

type DayGroup = {
  readonly key: string;
  readonly label: string;
  readonly isToday: boolean;
  readonly jobs: readonly { readonly job: Job; readonly timestamp: number; readonly timeLabel: string }[];
};

function localDayKey(date: Date): string {
  const year = String(date.getFullYear());
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatDayLabel(date: Date): string {
  return date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

function formatTimeLabel(date: Date): string {
  return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

function groupBySubmittedDay(jobs: readonly Job[]): { readonly days: readonly DayGroup[]; readonly undatedCount: number } {
  const todayKey = localDayKey(new Date());
  const buckets = new Map<
    string,
    { label: string; isToday: boolean; items: { job: Job; timestamp: number; timeLabel: string }[] }
  >();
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
      bucket = {
        label: formatDayLabel(parsed),
        isToday: key === todayKey,
        items: [],
      };
      buckets.set(key, bucket);
    }
    bucket.items.push({ job, timestamp, timeLabel: formatTimeLabel(parsed) });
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

export function JobsTimelineView({
  jobs,
  searching,
  search,
}: {
  readonly jobs: readonly Job[];
  readonly searching: boolean;
  readonly search: string;
}) {
  const { days, undatedCount } = useMemo(() => groupBySubmittedDay(jobs), [jobs]);

  if (days.length === 0) {
    const message =
      searching && jobs.length === 0
        ? "No jobs match your search."
        : undatedCount > 0
          ? `No submitted applications yet. ${String(undatedCount)} ${undatedCount === 1 ? "job has" : "jobs have"} no submitted date yet, so the timeline stays empty until an application is sent.`
          : "No submitted applications yet. Jobs appear on the timeline once they have a submitted date.";
    return (
      <div className="card cardp tl-empty">
        <p className="empty">{message}</p>
      </div>
    );
  }

  return (
    <>
      <div className="tlw">
        {days.map((day) => (
          <section
            key={day.key}
            className={day.isToday ? "tld today" : "tld"}
            aria-label={day.isToday ? `${day.label}, Today` : day.label}
          >
            <div className="tlh">
              <span>
                {day.label}
                {day.isToday ? " · Today" : ""}
              </span>
              <span>{day.jobs.length}</span>
            </div>
            <ul className="cl">
              {day.jobs.map(({ job, timeLabel }) => {
                const company = job.company ?? platformName(job.platform);
                const status = jobStatus(job);
                const style = { "--st": `var(--dot-${status.tone})` } as CSSProperties;
                return (
                  <li key={job.id}>
                    <Link to={applicationHref(job.id, search)} data-job={job.id} className="tc" style={style}>
                      <span className="kh">
                        <CompanyMark name={company} />
                        <span className="kn">
                          <b>{company}</b>
                          <span className="r">{job.title ?? "Untitled role"}</span>
                        </span>
                      </span>
                      <StatusChip status={status} />
                      <span className="small">{timeLabel}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
      {undatedCount > 0 ? (
        <p className="small tl-note">
          {undatedCount} {undatedCount === 1 ? "job" : "jobs"} without a submitted date{" "}
          {undatedCount === 1 ? "is" : "are"} not placed on the timeline.
        </p>
      ) : null}
    </>
  );
}
