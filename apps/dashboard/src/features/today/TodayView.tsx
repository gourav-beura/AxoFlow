import { useMemo, useState, type CSSProperties } from "react";
import type { FillRow, Job, Pull, Scoring } from "../../api/types.ts";
import { Axolotl } from "../../components/Axolotl.tsx";
import { Chip } from "../../components/Chip.tsx";
import { BOARD_COLUMNS, columnForJob } from "../../components/jobColumn.ts";
import { PreviewMark } from "../../components/PreviewFrame.tsx";
import { nextTime } from "../../components/PullStatus.tsx";
import {
  PREVIEW_APPLIED_TODAY,
  PREVIEW_BOTS,
  PREVIEW_CAP,
  PREVIEW_DIGEST,
  PREVIEW_REPLIES,
  PREVIEW_WEEK,
} from "./previewToday.ts";
import "./today.css";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

function localDay(value: string): string {
  return new Date(value).toDateString();
}

function scoringLine(scoring: Scoring): string {
  if (scoring.state === "off") return "Match scores are off.";
  if (scoring.state === "needs_profile") return "Match scores wait for a saved profile.";
  if (scoring.state === "working") {
    return `Scoring ${String(scoring.sent)} ${scoring.sent === 1 ? "job" : "jobs"}, ${String(scoring.waiting)} waiting.`;
  }
  if (scoring.state === "limit_reached") return "Today's match-score limit is reached.";
  if (scoring.state === "unavailable") return "Match scores are unavailable.";
  return "Match scores are idle.";
}

function pullLine(pull: Pull): string {
  if (!pull.on) return "The company board search is off.";
  if (pull.running !== null) {
    return `Search running: ${String(pull.running.boardsRead)} of ${String(pull.running.boards)} boards read.`;
  }
  if (pull.lastFinished !== null) {
    return `Last search finished. Next search at ${nextTime(pull.nextAt)}.`;
  }
  return `Next search at ${nextTime(pull.nextAt)}.`;
}

export function TodayView({
  jobs,
  pull,
  scoring,
  fills,
}: {
  readonly jobs: readonly Job[];
  readonly pull: Pull;
  readonly scoring: Scoring;
  readonly fills: readonly FillRow[];
}) {
  const [readId, setReadId] = useState(PREVIEW_REPLIES[0]?.id);
  const today = new Date().toDateString();
  const appliedToday = jobs.filter((job) => job.submittedAt !== null && localDay(job.submittedAt) === today).length;
  const filling = fills.filter((row) => row.state === "waiting" || row.state === "opening" || row.state === "filling" || row.state === "pausing" || row.state === "paused").length;
  const counts = useMemo(() => {
    const next = new Map<string, number>(BOARD_COLUMNS.map((column) => [column, 0]));
    for (const job of jobs) {
      const column = columnForJob(job);
      next.set(column, (next.get(column) ?? 0) + 1);
    }
    next.set("Found", (next.get("Found") ?? 0) + pull.notShown);
    return next;
  }, [jobs, pull.notShown]);
  const maxCount = Math.max(1, ...BOARD_COLUMNS.map((column) => counts.get(column) ?? 0));
  const weekMax = Math.max(1, ...PREVIEW_WEEK);
  const capPct = Math.min(100, Math.round((PREVIEW_APPLIED_TODAY / PREVIEW_CAP) * 100));
  const reply = PREVIEW_REPLIES.find((item) => item.id === readId) ?? PREVIEW_REPLIES[0];
  const dateText = new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  const ringStyle = { "--p": String(capPct) } as CSSProperties;

  return (
    <div className="stack today-page">
      <p className="today-date small">{dateText}</p>
      {jobs.length === 0 ? (
        <section className="card cardp">
          <p>No jobs yet.</p>
        </section>
      ) : null}
      <section className="stack">
        <h2 className="h">Your jobs</h2>
        <div className="today-kpis">
          <div className="card cardp today-kpi">
            <div className="small">Applied today</div>
            <div className="today-n">{appliedToday}</div>
            <div className="small">From submitted jobs</div>
          </div>
          <div className="card cardp today-kpi">
            <div className="small">Need you</div>
            <div className="today-n">{counts.get("Needs you") ?? 0}</div>
            <div className="small">On the Jobs board</div>
          </div>
          <div className="card cardp today-kpi">
            <div className="small">Filling now</div>
            <div className="today-n">{filling}</div>
            <div className="small">Forms in progress</div>
          </div>
        </div>
        <p className="small">{pullLine(pull)}</p>
        <p className="small">{scoringLine(scoring)}</p>
        {pull.notShown > 0 ? (
          <p className="small">
            {pull.notShown.toLocaleString()} more found {pull.notShown === 1 ? "job is" : "jobs are"} not in the list.
            The Found count includes them.
          </p>
        ) : null}
      </section>
      <section className="card cardp stack">
        <h2 className="h">Pipeline right now</h2>
        <div className="today-fun" data-pipeline="">
          {BOARD_COLUMNS.map((column) => {
            const n = counts.get(column) ?? 0;
            return (
              <div key={column} className="today-fun-row" style={{ display: "contents" }}>
                <span className="today-fun-label">{column}</span>
                <div className="today-fun-bar" role="img" aria-label={`${column}: ${String(n)}`}>
                  <i style={{ width: `${String(Math.max(2, (n / maxCount) * 100))}%` }} />
                </div>
                <b className="today-fun-n">{n}</b>
              </div>
            );
          })}
        </div>
      </section>
      <section className="card cardp stack">
        <PreviewMark>Preview, sample data. These replies, bots, week bars and the cap ring are invented.</PreviewMark>
        <h2 className="h">Daily digest</h2>
        <p>{PREVIEW_DIGEST}</p>
      </section>
      <section className="card cardp stack">
        <PreviewMark>Preview, sample data</PreviewMark>
        <h2 className="h">Your bots</h2>
        <div className="today-bots">
          {PREVIEW_BOTS.map((bot) => (
            <div className="today-bot" key={bot.name}>
              <Axolotl size={72} />
              <b>{bot.name}</b>
              <span className="small">{bot.detail}</span>
            </div>
          ))}
        </div>
      </section>
      <div className="today-two">
        <div className="today-col stack">
          <section className="card cardp stack">
            <PreviewMark>Preview, sample data</PreviewMark>
            <h2 className="h">Applications</h2>
            <div className="today-goal">
              <div>
                <span className="today-ring" style={ringStyle} role="img" aria-label={`${String(PREVIEW_APPLIED_TODAY)} of ${String(PREVIEW_CAP)} preview applied today`}>
                  <span>
                    <b>{PREVIEW_APPLIED_TODAY}</b>
                    <small>of {PREVIEW_CAP}</small>
                  </span>
                </span>
                <div className="small">Preview cap</div>
              </div>
              <div className="today-goalb">
                <ul className="today-bars" aria-label="Preview applications per day">
                  {PREVIEW_WEEK.map((n, i) => (
                    <li className="today-bc" key={DAYS[i] ?? String(i)} aria-label={`${DAYS[i] ?? ""} ${String(n)}`}>
                      <span className="small">{n}</span>
                      <div className="today-bt">
                        <i style={{ height: `${String(Math.max(8, (n / weekMax) * 100))}%` }} />
                      </div>
                      <span className="small">{DAYS[i] ?? ""}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </section>
        </div>
        <div className="today-col stack">
          <section className="card">
            <div className="row" style={{ padding: "12px 14px", borderBottom: "1px solid var(--line)" }}>
              <b>Replies</b>
              <PreviewMark>Preview, sample data</PreviewMark>
            </div>
            <div className="today-replies">
              {PREVIEW_REPLIES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={item.id === reply?.id ? "on" : undefined}
                  aria-pressed={item.id === reply?.id}
                  onClick={() => {
                    setReadId(item.id);
                  }}
                >
                  <span className="today-who">
                    <b>{item.company}</b>
                    <span className="small">{item.subject}</span>
                  </span>
                  <span className="small">{item.time}</span>
                  {item.unread ? <Chip label="Unread" tone="blue" /> : null}
                </button>
              ))}
            </div>
          </section>
          {reply === undefined ? null : (
            <section className="card cardp stack">
              <PreviewMark>Preview, sample data</PreviewMark>
              <b>{reply.subject}</b>
              <p>{reply.body}</p>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
