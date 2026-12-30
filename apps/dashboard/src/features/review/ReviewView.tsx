import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { Axolotl } from "../../components/Axolotl.tsx";
import { Chip } from "../../components/Chip.tsx";
import { CompanyMark } from "../../components/CompanyMark.tsx";
import { PreviewMark } from "../../components/PreviewFrame.tsx";
import { ScoreRing } from "../../components/ScoreRing.tsx";
import type { PreviewJob } from "./previewJobs.ts";
import "./review.css";

const BATCH_SIZES = [10, 15, 20] as const;

export function ReviewView({
  waitingCount,
  jobs,
}: {
  readonly waitingCount: number;
  readonly jobs: readonly PreviewJob[];
}) {
  const [batchSize, setBatchSize] = useState<(typeof BATCH_SIZES)[number]>(15);
  const [held, setHeld] = useState<ReadonlySet<string>>(new Set());
  const [approved, setApproved] = useState(false);
  const [openId, setOpenId] = useState<string | undefined>(undefined);
  const briefRef = useRef<HTMLElement>(null);

  const clean = useMemo(() => jobs.filter((job) => job.flags.length === 0), [jobs]);
  const flagged = useMemo(() => jobs.filter((job) => job.flags.length > 0), [jobs]);
  const batch = clean.slice(0, batchSize);
  const selected = batch.filter((job) => !held.has(job.id)).length;
  const open = jobs.find((job) => job.id === openId);

  useEffect(() => {
    if (openId === undefined) return;
    briefRef.current?.scrollIntoView({ block: "nearest" });
    briefRef.current?.focus();
  }, [openId]);

  return (
    <div className="stack review-page">
      <p className="review-wait">
        {`${String(waitingCount)} of your jobs are waiting. Open them on the `}
        <Link to="/jobs">Jobs board</Link>
      </p>
      <PreviewMark>The lists below are preview jobs, not your real applications.</PreviewMark>
      {batch.length === 0 ? (
        <section className="card cardp review-empty">
          <Axolotl size={96} />
          <b>No clean applications are waiting</b>
          <span className="small">New ones appear here as they are prepared.</span>
        </section>
      ) : (
        <section className="card">
          <div className="review-h">
            <div>
              <b>Batch 1 of {Math.max(1, Math.ceil(clean.length / batchSize))}</b>
              <div className="small">
                {clean.length} clean preview application{clean.length === 1 ? "" : "s"} waiting. Untick any you want to
                hold back.
              </div>
            </div>
            <span className="sp row wrap">
              <span className="small">Batch size</span>
              <span className="seg" role="group" aria-label="Batch size">
                {BATCH_SIZES.map((size) => (
                  <button
                    key={size}
                    type="button"
                    aria-pressed={batchSize === size}
                    onClick={() => {
                      setBatchSize(size);
                    }}
                  >
                    {size}
                  </button>
                ))}
              </span>
            </span>
          </div>
          <div>
            {batch.map((job) => (
              <div className="review-r" key={job.id}>
                <label className="review-tick">
                  <input
                    type="checkbox"
                    checked={!held.has(job.id)}
                    aria-label={`Include ${job.company}`}
                    onChange={() => {
                      setHeld((now) => {
                        const next = new Set(now);
                        if (next.has(job.id)) next.delete(job.id);
                        else next.add(job.id);
                        return next;
                      });
                      setApproved(false);
                    }}
                  />
                </label>
                <CompanyMark name={job.company} />
                <span className="review-who">
                  <b>{job.company}</b>
                  <span className="small">
                    {job.title} · {job.platform}
                  </span>
                </span>
                <ScoreRing score={job.score} />
                <button
                  type="button"
                  className="btn ghost"
                  aria-label={`View brief for ${job.company}`}
                  onClick={() => {
                    setOpenId(job.id);
                  }}
                >
                  View brief
                </button>
              </div>
            ))}
          </div>
          <div className="review-f">
            <button
              type="button"
              className="btn pri"
              disabled={selected === 0}
              onClick={() => {
                setApproved(true);
              }}
            >
              Approve {selected} application{selected === 1 ? "" : "s"}
            </button>
            <span className="small">This page does not approve a letter. The job page still does.</span>
          </div>
        </section>
      )}
      {approved ? (
        <p className="note review-note" role="status">
          Preview only. No letter was approved.
        </p>
      ) : null}
      {flagged.length > 0 ? (
        <section className="card">
          <div className="review-h">
            <div>
              <b>Look at these one by one</b>
              <div className="small">They are never part of a batch, and they wait for you in automatic mode too.</div>
            </div>
          </div>
          <div>
            {flagged.map((job) => (
              <div className="review-r" key={job.id}>
                <CompanyMark name={job.company} />
                <span className="review-who">
                  <b>{job.company}</b>
                  <span className="small">
                    {job.title} · {job.platform}
                  </span>
                </span>
                <span className="review-why">
                  {job.flags.map((flag) => (
                    <Chip key={flag} label={flag} tone="orange" icon="alert" />
                  ))}
                </span>
                <button
                  type="button"
                  className="btn sec"
                  aria-label={`Review ${job.company}`}
                  onClick={() => {
                    setOpenId(job.id);
                  }}
                >
                  Review
                </button>
              </div>
            ))}
          </div>
        </section>
      ) : null}
      {open === undefined ? null : (
        <section className="card cardp stack" ref={briefRef} tabIndex={-1}>
          <b>
            {open.company} · {open.title}
          </b>
          <p className="small">Preview brief. Open a real job from the Jobs board to read and approve its letter.</p>
        </section>
      )}
      <div className="note">
        <div>
          Mode is not set on this page. <Link to="/controls">Change mode</Link>
        </div>
      </div>
    </div>
  );
}
