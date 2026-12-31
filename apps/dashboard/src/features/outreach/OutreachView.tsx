import { useEffect, useRef, useState } from "react";
import { Chip } from "../../components/Chip.tsx";
import { Icon } from "../../components/Icon.tsx";
import { PreviewMark } from "../../components/PreviewFrame.tsx";
import { ShinyText } from "../../components/react-bits/ShinyText.tsx";
import { SpotlightCard } from "../../components/react-bits/SpotlightCard.tsx";
import {
  draftCopyText,
  draftFromPaste,
  type OutreachDraft,
  type PreviewOutreachDraftRow,
  type PreviewOutreachJob,
} from "./previewOutreach.ts";
import "./outreach.css";

const WRITE_MS = 400;

function reducedMotion(): boolean {
  const matchMedia = globalThis.matchMedia;
  if (typeof matchMedia !== "function") return false;
  return matchMedia.call(globalThis, "(prefers-reduced-motion: reduce)").matches;
}

export function OutreachView({
  jobs,
  drafts,
}: {
  readonly jobs: readonly PreviewOutreachJob[];
  readonly drafts: readonly PreviewOutreachDraftRow[];
}) {
  const [paste, setPaste] = useState("");
  const [jobId, setJobId] = useState("");
  const [phase, setPhase] = useState<"idle" | "writing" | "ready">("idle");
  const [draft, setDraft] = useState<OutreachDraft | undefined>(undefined);
  const [rows, setRows] = useState(drafts);
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");
  const [said, setSaid] = useState("");
  const paneRef = useRef<HTMLDivElement>(null);
  const writeTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (writeTimer.current !== undefined) window.clearTimeout(writeTimer.current);
    };
  }, []);

  useEffect(() => {
    if (phase !== "ready") return;
    paneRef.current?.focus();
  }, [phase]);

  const chosen = jobs.find((job) => job.id === jobId);

  const showDraft = (next: OutreachDraft): void => {
    setDraft(next);
    setPhase("ready");
    setCopied("idle");
    setSaid("Preview draft ready. Nothing was sent.");
  };

  const onDraft = (): void => {
    if (paste.trim() === "") return;
    const next = draftFromPaste(paste, chosen);
    if (writeTimer.current !== undefined) window.clearTimeout(writeTimer.current);
    if (reducedMotion()) {
      showDraft(next);
      return;
    }
    setPhase("writing");
    setSaid("Writing a preview draft.");
    writeTimer.current = window.setTimeout(() => {
      writeTimer.current = undefined;
      showDraft(next);
    }, WRITE_MS);
  };

  const onCopy = (): void => {
    if (draft === undefined) return;
    void (async () => {
      try {
        await navigator.clipboard.writeText(draftCopyText(draft));
        setCopied("copied");
        setSaid("Preview draft copied. Nothing was sent.");
      } catch {
        setCopied("failed");
        setSaid("Couldn't copy. Select the draft and copy it yourself.");
      }
    })();
  };

  return (
    <div className="two outreach-page">
      <div className="stack">
        <section className="card cardp stack">
          <div className="h">Who is it for?</div>
          <label className="small" htmlFor="outreach-paste">
            Profile text
          </label>
          <textarea
            className="inp"
            id="outreach-paste"
            rows={8}
            value={paste}
            onChange={(event) => {
              setPaste(event.target.value);
            }}
          />
          <label className="small" htmlFor="outreach-job">
            Job to mention
          </label>
          <select
            className="inp"
            id="outreach-job"
            value={jobId}
            onChange={(event) => {
              setJobId(event.target.value);
            }}
          >
            <option value="">No job</option>
            {jobs.map((job) => (
              <option key={job.id} value={job.id}>
                {job.company} · {job.title}
              </option>
            ))}
          </select>
          <div className="note">
            <Icon name="lock" size={16} stroke={2} />
            <div className="small outreach-note">AxoFlow does not open LinkedIn. Paste the text of the profile, or any page about the person.</div>
          </div>
          <div>
            <button type="button" className="btn pri outreach-draft" disabled={paste.trim() === "" || phase === "writing"} onClick={onDraft}>
              Draft email
            </button>
          </div>
        </section>
        <section className="card list">
          <div className="outreach-list-h">
            <span className="h">Recent drafts</span>
          </div>
          {rows.length === 0 ? (
            <div>
              <span className="small">No recent drafts. A preview draft stays on this page.</span>
            </div>
          ) : (
            rows.map((row) => (
              <div key={row.id}>
                <span className="stack outreach-who">
                  <b>{row.who}</b>
                  <span className="small">
                    {row.company} · {row.time} · preview
                  </span>
                </span>
                {row.status === "Draft" ? (
                  <button
                    type="button"
                    className="btn sec"
                    onClick={() => {
                      setRows((now) =>
                        now.map((item) => (item.id === row.id ? { ...item, status: "Sent in preview" } : item)),
                      );
                      setSaid("Marked as sent in this preview. Nothing was sent.");
                    }}
                  >
                    I sent it
                  </button>
                ) : null}
                <Chip label={row.status === "Draft" ? "Draft" : "Sent by you in this preview"} tone={row.status === "Draft" ? "gray" : "blue"} />
              </div>
            ))
          )}
        </section>
      </div>
      <div>
        {phase === "idle" ? (
          <div tabIndex={-1} ref={paneRef}>
            <SpotlightCard className="card cardp stack">
              <div className="h">Draft</div>
              <div>Paste a profile and press Draft email. The draft appears here.</div>
              <div className="small">AxoFlow does not open LinkedIn. You paste the text of the profile.</div>
            </SpotlightCard>
          </div>
        ) : null}
        {phase === "writing" ? (
          <div tabIndex={-1} ref={paneRef}>
            <section className="card cardp stack">
              <div className="h">Draft</div>
              <div className="row">
                <Chip label="Writing" tone="blue" icon="dot" />
                <span className="small">
                  <ShinyText text="Writing a preview draft. Nothing is sent." />
                </span>
              </div>
            </section>
          </div>
        ) : null}
        {phase === "ready" && draft !== undefined ? (
          <div tabIndex={-1} ref={paneRef}>
          <section className="card outreach-draft-pane" aria-live="polite">
            <div className="outreach-f">
              <span className="outreach-k">To</span>
              <span>{draft.to}</span>
              <span className="sp">
                <Chip label="No address yet" tone="orange" icon="alert" />
              </span>
            </div>
            <div className="outreach-f">
              <span className="outreach-k">Subject</span>
              <b>{draft.subject}</b>
            </div>
            <pre className="outreach-body">{draft.body}</pre>
            <div className="outreach-claims">
              {draft.claims.map((claim) => (
                <div key={`${claim.source}:${claim.text}`}>
                  <Icon name="check" size={14} stroke={2.4} />
                  <span>
                    {claim.text}
                    <span className="small"> · {claim.source}</span>
                  </span>
                </div>
              ))}
            </div>
            <div className="row wrap outreach-actions">
              <button type="button" className="btn sec" onClick={onCopy}>
                <Icon name={copied === "copied" ? "check" : "copy"} size={14} stroke={2} />
                {copied === "copied" ? "Copied" : "Copy"}
              </button>
            </div>
            <PreviewMark>Preview only. Nothing is sent. Nothing is written to Outlook.</PreviewMark>
          </section>
          </div>
        ) : null}
        <p className="sr" aria-live="polite">
          {said}
        </p>
      </div>
    </div>
  );
}
