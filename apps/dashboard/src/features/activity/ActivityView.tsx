import { useMemo, useState, type CSSProperties } from "react";
import { Chip } from "../../components/Chip.tsx";
import { Counter } from "../../components/react-bits/Counter.tsx";
import { SpotlightCard } from "../../components/react-bits/SpotlightCard.tsx";
import {
  ACTIVITY_METRICS,
  ACTIVITY_OUTCOMES,
  ACTIVITY_SOURCES,
  type ActivityDay,
  type ActivityMetric,
  type ActivityOutcome,
  type ActivityOutcomeId,
  type ActivitySource,
} from "./previewActivity.ts";
import "./activity.css";

const DAY = 86_400_000;
const DATE = { timeZone: "UTC" } as const;
const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"] as const;

function formatDay(t: number, options: Intl.DateTimeFormatOptions): string {
  return new Date(t).toLocaleDateString("en-US", { ...DATE, ...options });
}

function dayLine(day: ActivityDay): string {
  const replies = day.replies === 1 ? "reply" : "replies";
  return `${String(day.found)} found · ${String(day.kept)} kept · ${String(day.applied)} applied · ${String(day.replies)} ${replies}`;
}

function sum(days: readonly ActivityDay[], key: keyof ActivityDay): number {
  return days.reduce((total, day) => total + day[key], 0);
}

function rate(part: number, whole: number): string {
  if (whole === 0) return "–";
  const value = (part / whole) * 100;
  return `${value.toFixed(value < 10 ? 1 : 0)}%`;
}

function rateValue(part: number, whole: number): number | undefined {
  if (whole === 0) return undefined;
  return Math.round((part / whole) * 100);
}

function Calendar({
  days,
  metric,
  selected,
  onSelect,
}: {
  readonly days: readonly ActivityDay[];
  readonly metric: ActivityMetric;
  readonly selected: number;
  readonly onSelect: (t: number) => void;
}) {
  const first = days[0];
  if (first === undefined) return null;
  const max = Math.max(1, ...days.map((day) => day[metric]));
  const lead = (new Date(first.t).getUTCDay() + 6) % 7;
  const weeks = Math.ceil((lead + days.length) / 7);
  const start = first.t - lead * DAY;
  const monthLabels = Array.from({ length: weeks }, (_, week) => {
    const t = start + week * 7 * DAY + 6 * DAY;
    const month = new Date(t).getUTCMonth();
    const previous = week === 0 ? -1 : new Date(start + (week - 1) * 7 * DAY + 6 * DAY).getUTCMonth();
    return month !== previous && week < weeks - 1 ? formatDay(t, { month: "short" }) : "";
  });
  return (
    <>
      <div className="activity-calw">
        <div className="activity-cald" aria-hidden="true">
          <span>Mon</span>
          <span></span>
          <span>Wed</span>
          <span></span>
          <span>Fri</span>
          <span></span>
          <span></span>
        </div>
        <div className="activity-calx">
          <div className="activity-calm" aria-hidden="true">
            {monthLabels.map((label, week) => (
              <span key={week}>{label}</span>
            ))}
          </div>
          <div className="activity-cal">
            {Array.from({ length: lead }, (_, index) => (
              <i key={`lead-${String(index)}`} />
            ))}
            {days.map((day) => {
              const level = day[metric] ? Math.ceil((day[metric] / max) * 4) : 0;
              const label = `${formatDay(day.t, { weekday: "short", month: "short", day: "numeric" })}: ${dayLine(day)}`;
              return (
                <button
                  key={day.t}
                  type="button"
                  className={`activity-cc l${String(level)}`}
                  aria-pressed={selected === day.t}
                  aria-label={label}
                  title={label}
                  onClick={() => {
                    onSelect(day.t);
                  }}
                />
              );
            })}
          </div>
        </div>
      </div>
      <div className="row wrap small activity-legend">
        <span>Less</span>
        {[0, 1, 2, 3, 4].map((level) => (
          <i key={level} className={`activity-cc l${String(level)}`} />
        ))}
        <span>More</span>
        <span className="sp">
          Busiest day: {max} {ACTIVITY_METRICS.find((item) => item[0] === metric)?.[1].toLowerCase()}
        </span>
      </div>
    </>
  );
}

export function ActivityView({ source }: { readonly source: ActivitySource }) {
  const last = source.days[source.days.length - 1];
  const [metric, setMetric] = useState<ActivityMetric>("applied");
  const [barDays, setBarDays] = useState<7 | 30>(7);
  const [range, setRange] = useState<30 | 90 | 355>(30);
  const [selected, setSelected] = useState(last?.t ?? 0);
  const [outcomes, setOutcomes] = useState<readonly ActivityOutcome[]>(source.outcomes);

  const year = source.days;
  const ranged = year.slice(-range);
  const chosen = year.find((day) => day.t === selected) ?? last;
  const totals = useMemo(
    () => ({
      found: sum(ranged, "found"),
      kept: sum(ranged, "kept"),
      applied: sum(ranged, "applied"),
      replies: sum(ranged, "replies"),
      interviews: sum(ranged, "interviews"),
    }),
    [ranged],
  );
  const active = ranged.filter((day) => day.applied > 0).length;
  let streak = 0;
  for (let index = ranged.length - 1; index >= 0 && (ranged[index]?.applied ?? 0) > 0; index -= 1) streak += 1;
  const bars = year.slice(-barDays);
  const barMax = Math.max(source.goal, ...bars.map((day) => day.applied), 1);
  const monthDays = last === undefined ? [] : year.filter((day) => new Date(day.t).getUTCMonth() === new Date(last.t).getUTCMonth());
  const monthLead = monthDays[0] === undefined ? 0 : (new Date(monthDays[0].t).getUTCDay() + 6) % 7;
  let run = 0;
  let best = 0;
  year.forEach((day, index) => {
    if (day.applied >= source.goal) {
      run += 1;
      best = Math.max(best, run);
    } else if (index < year.length - 1) {
      run = 0;
    }
  });
  const current = run;
  const goalDays = monthDays.filter((day) => day.applied >= source.goal).length;
  const monthName = last === undefined ? "" : formatDay(last.t, { month: "long" });
  const weeks: ActivityDay[][] = [];
  for (let index = ranged.length; index > 0; index -= 7) weeks.push(ranged.slice(Math.max(0, index - 7), index));
  const funnel = [
    ["Found", totals.found, null],
    ["Passed screening", totals.kept, totals.found],
    ["Applied", totals.applied, totals.kept],
    ["Replied", totals.replies, totals.applied],
    ["Interview", totals.interviews, totals.replies],
  ] as const;
  const replyRate = rateValue(totals.replies, totals.applied);
  const interviewRate = rateValue(totals.interviews, totals.applied);

  if (year.length === 0) {
    return (
      <section className="card cardp">
        <p>No preview history yet.</p>
      </section>
    );
  }

  return (
    <div className="stack activity-page">
      <SpotlightCard className="card cardp stack">
        <div className="row wrap">
          <b>Activity calendar {last === undefined ? "" : formatDay(last.t, { year: "numeric" })}</b>
          <span className="sp seg" role="group" aria-label="Calendar shows">
            {ACTIVITY_METRICS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={metric === key}
                onClick={() => {
                  setMetric(key);
                }}
              >
                {label}
              </button>
            ))}
          </span>
        </div>
        <Calendar days={year} metric={metric} selected={selected} onSelect={setSelected} />
        {chosen === undefined ? null : (
          <div className="note activity-note" aria-live="polite">
            <div>
              <b>{formatDay(chosen.t, { weekday: "long", month: "long", day: "numeric" })}</b>
              <br />
              {dayLine(chosen)}
            </div>
          </div>
        )}
      </SpotlightCard>

      <div className="activity-agrid">
        <section className="card cardp stack">
          <div className="row wrap">
            <b>Applied per day</b>
            <span className="sp seg" role="group" aria-label="Days shown">
              {([7, 30] as const).map((count) => (
                <button
                  key={count}
                  type="button"
                  aria-pressed={barDays === count}
                  onClick={() => {
                    setBarDays(count);
                  }}
                >
                  {count} days
                </button>
              ))}
            </span>
          </div>
          <div className="activity-bars" style={{ "--goal": `${String((source.goal / barMax) * 100)}%` } as CSSProperties}>
            {bars.map((day, index) => {
              const label = `${formatDay(day.t, { month: "short", day: "numeric" })}: ${String(day.applied)} applied`;
              return (
                <button
                  key={day.t}
                  type="button"
                  aria-label={label}
                  title={label}
                  onClick={() => {
                    setSelected(day.t);
                  }}
                >
                  <i style={{ height: `${String((day.applied / barMax) * 100)}%` }} />
                  {barDays === 7 ? (
                    <span>
                      {formatDay(day.t, { weekday: "short" })} · {day.applied}
                    </span>
                  ) : index % 5 === 0 ? (
                    <span>{formatDay(day.t, { day: "numeric" })}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
          <div className="small">Dashed line: the goal of {source.goal}.</div>
        </section>

        <section className="card cardp stack">
          <div className="row">
            <b>Daily goal</b>
            <span className="sp small">
              {source.goal} applications · {monthName}
            </span>
          </div>
          <div className="activity-gstats">
            <div>
              <b>{current}</b>
              <span className="small">day streak</span>
            </div>
            <div>
              <b>{best}</b>
              <span className="small">best streak</span>
            </div>
            <div>
              <b>{goalDays}</b>
              <span className="small">goal days</span>
            </div>
          </div>
          <div className="activity-gcal">
            {WEEKDAYS.map((label, index) => (
              <span key={`${label}-${String(index)}`} className="activity-gw" aria-hidden="true">
                {label}
              </span>
            ))}
            {Array.from({ length: monthLead }, (_, index) => (
              <span key={`glead-${String(index)}`} />
            ))}
            {Array.from({ length: 31 }, (_, index) => {
              const day = monthDays[index];
              const n = index + 1;
              if (day === undefined) {
                return (
                  <span key={`off-${String(n)}`} className="activity-gd off">
                    <span>{n}</span>
                    <i style={{ "--p": "0" } as CSSProperties} />
                  </span>
                );
              }
              return (
                <button
                  key={day.t}
                  type="button"
                  className="activity-gd"
                  aria-pressed={selected === day.t}
                  aria-label={`${monthName} ${String(n)}: ${String(day.applied)} of ${String(source.goal)} applied`}
                  onClick={() => {
                    setSelected(day.t);
                  }}
                >
                  <span>{n}</span>
                  <i style={{ "--p": String(Math.min(100, Math.round((day.applied / source.goal) * 100))) } as CSSProperties} />
                </button>
              );
            })}
          </div>
        </section>
      </div>

      <div className="row wrap">
        <span className="seg" role="group" aria-label="Date range">
          {(
            [
              [30, "30 days"],
              [90, "90 days"],
              [355, "This year"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={range === value}
              onClick={() => {
                setRange(value);
              }}
            >
              {label}
            </button>
          ))}
        </span>
        <span className="sp small">Sample history</span>
      </div>

      <div className="activity-tiles">
        <div className="card cardp activity-tile">
          <div className="small">Applied</div>
          <b>
            <Counter value={totals.applied} />
          </b>
          <div className="small">
            {Math.round(totals.applied / Math.max(1, active))} a day on {active} active days
          </div>
        </div>
        <div className="card cardp activity-tile">
          <div className="small">Reply rate</div>
          <b>{replyRate === undefined ? "–" : <><Counter value={replyRate} />%</>}</b>
          <div className="small">{totals.replies} replies</div>
        </div>
        <div className="card cardp activity-tile">
          <div className="small">Interview rate</div>
          <b>{interviewRate === undefined ? "–" : <><Counter value={interviewRate} />%</>}</b>
          <div className="small">{totals.interviews} interviews</div>
        </div>
        <div className="card cardp activity-tile">
          <div className="small">Current streak</div>
          <b>
            {streak} {streak === 1 ? "day" : "days"}
          </b>
          <div className="small">in a row with an application</div>
        </div>
      </div>

      <section className="card cardp stack">
        <b>From found to interview</b>
        <div className="activity-fun">
          {funnel.map(([label, value, previous]) => (
            <div key={label} className="activity-fun-row">
              <span className="activity-fun-label">{label}</span>
              <span className="activity-fun-bar" role="img" aria-label={`${label}: ${String(value)}`}>
                <i style={{ width: `${String(Math.max(0.6, totals.found === 0 ? 0 : (value / totals.found) * 100))}%` }} />
              </span>
              <b className="activity-fun-n">{value.toLocaleString("en-US")}</b>
              <span className="small activity-fun-of">{previous === null ? "" : `${rate(value, previous)} of previous`}</span>
            </div>
          ))}
        </div>
        <div className="small">Replies arrive days later, so the most recent applications pull these rates down.</div>
      </section>

      <section className="card">
        <div className="row wrap activity-outh">
          <b>Outcomes</b>
          <span className="sp row wrap">
            {ACTIVITY_OUTCOMES.map(([value, label]) => (
              <Chip
                key={label}
                label={`${label} ${String(outcomes.filter((item) => item.outcome === value).length)}`}
                tone={value === "rejected" ? "red" : value === "interview" || value === "offer" ? "green" : value === "callback" ? "blue" : "gray"}
              />
            ))}
          </span>
        </div>
        <div className="activity-outl">
          {outcomes.map((item) => (
            <div key={item.id} className="activity-outr">
              <div>
                <b>{item.company}</b>
                <span className="small">
                  {item.role} · {item.when}
                </span>
              </div>
              <select
                className="activity-fsel"
                aria-label={`Outcome for ${item.company}`}
                value={item.outcome}
                onChange={(event) => {
                  const next = event.target.value as ActivityOutcomeId;
                  setOutcomes((currentOutcomes) =>
                    currentOutcomes.map((row) => (row.id === item.id ? { ...row, outcome: next } : row)),
                  );
                }}
              >
                {ACTIVITY_OUTCOMES.map(([value, label]) => (
                  <option key={label} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </div>
        <p className="small cardp">This page does not record an outcome. The invented rows stay in page memory.</p>
      </section>

      <h2 className="h">By source</h2>
      <div className="card tw activity-tw">
        <table className="tbl">
          <thead>
            <tr>
              <th scope="col">Source</th>
              <th scope="col">Found</th>
              <th scope="col">Applied</th>
              <th scope="col">Replies</th>
              <th scope="col">Reply rate</th>
            </tr>
          </thead>
          <tbody>
            {ACTIVITY_SOURCES.map(([name, foundShare, replyShare]) => {
              const applied = Math.round(totals.applied * foundShare);
              const replies = Math.round(totals.replies * foundShare * replyShare);
              return (
                <tr key={name}>
                  <td>{name}</td>
                  <td>{Math.round(totals.found * foundShare).toLocaleString("en-US")}</td>
                  <td>{applied.toLocaleString("en-US")}</td>
                  <td>{replies}</td>
                  <td>{rate(replies, applied)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <h2 className="h">By week</h2>
      <div className="card tw activity-tw">
        <table className="tbl">
          <thead>
            <tr>
              <th scope="col">Week of</th>
              <th scope="col">Found</th>
              <th scope="col">Kept</th>
              <th scope="col">Applied</th>
              <th scope="col">Replies</th>
              <th scope="col">Interviews</th>
            </tr>
          </thead>
          <tbody>
            {weeks.map((week) => {
              const start = week[0];
              if (start === undefined) return null;
              return (
                <tr key={start.t}>
                  <td>{formatDay(start.t, { month: "short", day: "numeric" })}</td>
                  <td>{sum(week, "found")}</td>
                  <td>{sum(week, "kept")}</td>
                  <td>{sum(week, "applied")}</td>
                  <td>{sum(week, "replies")}</td>
                  <td>{sum(week, "interviews")}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
