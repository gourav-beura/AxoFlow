// The job page's letter, from being written to approved (docs/adr/0061-writer-and-reviewer.md), in the mockup's draft
// and brief cards. What the letter says is shown as plain text.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import type { Brief, Job, JobWriting, Letter } from "../../api/types.ts";
import { Chip } from "../../components/Chip.tsx";
import { Icon } from "../../components/Icon.tsx";
import { isBeingWritten, jobStatus } from "../../components/jobStatus.ts";
import { ShinyText } from "../../components/react-bits/ShinyText.tsx";
import { AskAgainButton, CommentField, LetterActions, TakeBackButton, WriteAgainButton, WriteButton } from "./LetterActions.tsx";
import type { LetterPresses, Press } from "./letterPresses.ts";
import { when } from "./jobFields.ts";

const TOAST_MS = 3_800;
const FLASH_MS = 1_400;
const COPIED_MS = 2_000;
export const SIGN_OFF = "Best regards,";

const PRESSED: { readonly [press in Press]: string } = {
  approve: "Approved. Nothing has been sent.",
  "ask-again": "Sent back. The Writer is writing it again.",
  "write-again": "Sent back. The Writer is writing it again.",
  write: "AxoFlow is writing a letter. Nothing is sent.",
  "take-back": "Taken back. No letter is being written.",
};

function paragraphs(letter: Letter): readonly string[] {
  const made: string[] = [];
  for (const sentence of letter.sentences) {
    const last = made.at(-1);
    if (last === undefined || sentence.startsParagraph) made.push(sentence.text);
    else made[made.length - 1] = `${last} ${sentence.text}`;
  }
  return made;
}

// The letter as it is copied.
export function letterText(letter: Letter): string {
  const signed = letter.name === null ? SIGN_OFF : `${SIGN_OFF}\n${letter.name}`;
  return [letter.greeting, ...paragraphs(letter), signed].join("\n\n");
}

function CopyButton({ letter }: { readonly letter: Letter }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state !== "copied") return undefined;
    const timer = window.setTimeout(() => { setState("idle"); }, COPIED_MS);
    return () => { window.clearTimeout(timer); };
  }, [state]);
  return (
    <>
      <button
        type="button"
        className="btn sec"
        onClick={() => {
          // Outside a secure page there is no clipboard, which is the same failure.
          void (async () => {
            try {
              await navigator.clipboard.writeText(letterText(letter));
              setState("copied");
            } catch {
              setState("failed");
            }
          })();
        }}
      >
        <Icon name={state === "copied" ? "check" : "copy"} size={14} stroke={2} />
        {state === "copied" ? "Copied" : "Copy"}
      </button>
      {/* The button says Copied to the eye, and this says it to a screen reader. */}
      <span className={state === "failed" ? "small" : "sr"} role="status">
        {state === "failed" ? "Couldn't copy. Select the letter and copy it yourself." : ""}
        {state === "copied" ? "Letter copied." : ""}
      </span>
    </>
  );
}

function LetterCard({ letter, brief }: { readonly letter: Letter; readonly brief: Brief }) {
  return (
    <section className="card">
      <div className="chead">
        <h2 className="h">Letter</h2>
        <span className="sp row wrap">
          {brief.factCheck?.passed === true ? <Chip label="Fact check: pass" tone="green" icon="check" /> : null}
          {brief.review?.verdict === "PASS" ? <Chip label="Reviewer: pass" tone="green" icon="check" /> : null}
        </span>
      </div>
      <div className="letter">
        <p>{letter.greeting}</p>
        {paragraphs(letter).map((paragraph, index) => (
          // A letter's paragraphs never move.
          <p key={index}>{paragraph}</p>
        ))}
        <p>
          {SIGN_OFF}
          {letter.name === null ? null : (
            <>
              <br />
              {letter.name}
            </>
          )}
        </p>
      </div>
      <div className="row wrap letter-foot">
        <CopyButton letter={letter} />
        <span className="small sp">Written {when(letter.writtenAt)}</span>
      </div>
    </section>
  );
}

function Claims({ letter }: { readonly letter: Letter }) {
  const claims = letter.sentences.flatMap((sentence) => sentence.evidence);
  const found = claims.filter((claim) => claim.place !== null).length;
  const one = claims.length === 1 ? "claim" : "claims";
  const label =
    claims.length === 0
      ? "Fact check: no claims about you"
      : `Fact check: ${String(claims.length)} ${one}, ${String(found)} found in your profile`;
  const all = found === claims.length;
  return (
    <section className="card cardp stack">
      <div className="row">
        <Chip label={label} tone={all ? "green" : "orange"} icon={all ? "check" : "alert"} />
      </div>
      {claims.length === 0 ? null : (
        <ul className="claims">
          {claims.map((claim, index) => (
            <li key={index}>
              <Icon name={claim.place === null ? "alert" : "check"} size={14} stroke={2.4} />
              <span>
                {claim.phrase}
                <span className="small"> · {claim.place ?? "Not in your profile"}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function findingsOf(brief: Brief | null): readonly string[] {
  if (brief === null) return [];
  return [...(brief.factCheck?.unsupportedClaims ?? []), ...(brief.review?.findings ?? [])];
}

function Findings({ findings }: { readonly findings: readonly string[] }) {
  if (findings.length === 0) return null;
  return (
    <ul className="finding-chips" aria-label="Findings">
      {findings.map((finding, index) => (
        <li key={index}>
          <Chip label={finding} tone="orange" icon="alert" />
        </li>
      ))}
    </ul>
  );
}

function blockedLine(writing: JobWriting): string {
  switch (writing.blocked) {
    case "no_key":
      return "This server has no Claude key, so no letter is written.";
    case "no_profile":
      return "Save your profile so the Writer can write the letter.";
    case "no_description":
      return "This posting has no description, so no letter can be written.";
    case "limit_reached":
      return `Today's writing limit is reached. Writing goes on after midnight (${writing.timeZone}).`;
    case "unavailable":
      return writing.nextAt === null
        ? "Claude can't be reached. Writing goes on later."
        : `Claude can't be reached. Writing goes on ${when(writing.nextAt)}.`;
    default:
      return "";
  }
}

const WORKING = {
  writing: {
    chip: "Writing",
    line: "Writing the letter",
    shiny: true,
    next: "Then the fact check and the Reviewer read it. You approve it last.",
  },
  fact_check: {
    chip: "Checking",
    line: "Fact check",
    shiny: false,
    next: "Each claim is checked against your profile. Then the Reviewer reads it.",
  },
  reviewing: {
    chip: "Checking",
    line: "Reviewer is checking",
    shiny: true,
    next: "If it passes, the letter waits for you here.",
  },
} as const;

type Working = keyof typeof WORKING;

// The card that a press changed flashes, as the mockup's does.
const flashed = (name: string, flash: boolean): string => (flash ? `${name} flash` : name);

function WorkingCard({
  writing,
  brief,
  presses,
  flash,
  takeBackAbove,
}: {
  readonly takeBackAbove: boolean;
  readonly writing: JobWriting & { readonly state: Working };
  readonly brief: Brief | null;
  readonly presses: LetterPresses;
  readonly flash: boolean;
}) {
  const look = WORKING[writing.state];
  const again = writing.state === "writing" && writing.round > 1;
  const blocked = blockedLine(writing);
  return (
    <>
      <section className={flashed("card cardp stack", flash)}>
        <h2 className="h" tabIndex={-1} data-letter-head>Letter</h2>
        <div className="row wrap">
          {blocked !== "" ? (
            <Chip label="Waiting" tone="gray" icon="clock" />
          ) : again ? (
            <Chip label={`Back with findings, round ${String(writing.round)}`} tone="orange" icon="alert" />
          ) : (
            <Chip label={look.chip} tone="blue" icon="dot" />
          )}
          {blocked !== "" ? null : (
            <span className="working">{look.shiny ? <ShinyText text={look.line} /> : look.line}</span>
          )}
        </div>
        {blocked !== "" ? (
          <div className="note">
            <Icon name="alert" size={18} stroke={2} />
            <div className="grow-text">{blocked}</div>
            {writing.blocked === "no_profile" ? <Link to="/profile" className="btn sec">Open profile</Link> : null}
          </div>
        ) : (
          <p className="small">{look.next}</p>
        )}
        {again ? <Findings findings={findingsOf(brief)} /> : null}
      </section>
      {takeBackAbove ? null : (
        <div className="row wrap">
          <TakeBackButton presses={presses} />
        </div>
      )}
    </>
  );
}

// Announces each new status and each press once, shows the press as a toast, flashes what changed, and keeps focus on
// the page when the focused control goes away.
function usePressFeedback(job: Job, presses: LetterPresses) {
  const status = job.writing === null ? "" : jobStatus(job).label;
  const [said, setSaid] = useState("");
  const [toast, setToast] = useState("");
  const [flash, setFlash] = useState(false);
  const lastStatus = useRef(status);
  const lastTurn = useRef(presses.done?.turn ?? 0);
  const root = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(false);
  // The control that had the focus last, to tell when a reload removed it.
  const focused = useRef<Element | null>(null);
  const failed = presses.failure !== undefined;

  useEffect(() => {
    const turn = presses.done?.turn ?? 0;
    if (presses.done !== undefined && turn !== lastTurn.current) {
      lastTurn.current = turn;
      lastStatus.current = status;
      moveFocus.current = true;
      const text = PRESSED[presses.done.press];
      setSaid(text);
      setToast(text);
      setFlash(true);
    } else if (status !== lastStatus.current) {
      lastStatus.current = status;
      setSaid(status);
    }
  }, [presses.done, status]);

  // A later press that failed takes the place of the message about the one that worked, and it does not come back.
  if (failed && toast !== "") setToast("");

  useEffect(() => {
    if (toast === "") return undefined;
    const timer = window.setTimeout(() => { setToast(""); }, TOAST_MS);
    return () => { window.clearTimeout(timer); };
  }, [toast, presses.done?.turn]);

  useEffect(() => {
    if (!flash) return undefined;
    const timer = window.setTimeout(() => { setFlash(false); }, FLASH_MS);
    return () => { window.clearTimeout(timer); };
  }, [flash, presses.done?.turn]);

  useLayoutEffect(() => {
    const removed = focused.current !== null && !focused.current.isConnected;
    if (!(moveFocus.current || removed) || document.activeElement !== document.body) return;
    const head = root.current?.querySelector<HTMLElement>("[data-letter-head]");
    if (head === null || head === undefined) return;
    moveFocus.current = false;
    focused.current = head;
    head.focus({ preventScroll: true });
  });

  const remember = (element: Element): void => { focused.current = element; };

  return { said, toast, flash, root, remember };
}

function StateCards({
  job,
  brief,
  presses,
  comment,
  onComment,
  flash,
  takeBackAbove,
}: {
  readonly takeBackAbove: boolean;
  readonly job: Job;
  readonly brief: Brief | null;
  readonly presses: LetterPresses;
  readonly comment: string;
  readonly onComment: (comment: string) => void;
  readonly flash: boolean;
}) {
  const writing = job.writing;
  const letter = brief?.letter;
  // Only a job that was taken back is shown with no writing. Apply is offered only for one its board still lists.
  if (writing === null) {
    return (
      <section className={flashed("card cardp stack", flash)}>
        <h2 className="h" tabIndex={-1} data-letter-head>Taken back</h2>
        <p>No letter is being written.{job.applyQueue === "can_add" ? " Apply, above, queues the job again." : null}</p>
      </section>
    );
  }
  if (isWorking(writing)) {
    return <WorkingCard writing={writing} brief={brief} presses={presses} flash={flash} takeBackAbove={takeBackAbove} />;
  }
  if (writing.state === "queued_before") {
    return (
      <section className="card cardp stack">
        <h2 className="h" tabIndex={-1} data-letter-head>Queued before letters were written</h2>
        <p>AxoFlow writes one only when you ask. Nothing is sent.</p>
        <div className="row wrap">
          <WriteButton presses={presses} />
          {takeBackAbove ? null : <TakeBackButton presses={presses} />}
        </div>
      </section>
    );
  }
  const changed =
    letter === undefined
      ? []
      : [
          ...(letter.profileChanged ? ["Written before your profile changed"] : []),
          ...(letter.postingChanged ? ["Written before the posting changed"] : []),
        ];
  return (
    <>
      {writing.state === "approved" ? (
        <p className={flashed("note ok", flash)}>
          <Icon name="check" size={18} stroke={2.4} />
          <span tabIndex={-1} data-letter-head>Approved. Nothing has been sent.</span>
        </p>
      ) : null}
      {writing.state === "needs_you" ? (
        // The mockup's question card: what is wrong, then the field and the main button.
        <section className="card cardp stack">
          <h2 className="row" tabIndex={-1} data-letter-head>
            <Chip label="Needs you" tone="orange" icon="alert" />
          </h2>
          {writing.problem !== null ? <p>{writing.problem}</p> : null}
          <Findings findings={findingsOf(brief)} />
          <div className="row wrap">
            <CommentField comment={comment} onComment={onComment} placeholder="Add a comment for the Writer" />
            <AskAgainButton presses={presses} comment={comment} kind="pri" />
            <TakeBackButton presses={presses} />
          </div>
        </section>
      ) : null}
      {writing.state === "waiting_approval" ? (
        <h2 className="sr" tabIndex={-1} data-letter-head>The letter waits for your approval</h2>
      ) : null}
      {changed.length > 0 ? (
        <div className="note">
          <Icon name="alert" size={18} stroke={2} />
          <div className="grow-text">{changed.join(". ")}.</div>
          <WriteAgainButton presses={presses} />
        </div>
      ) : null}
      {letter !== undefined && brief !== null ? (
        <>
          <LetterCard letter={letter} brief={brief} />
          <Claims letter={letter} />
        </>
      ) : null}
      {writing.state === "needs_you" ? null : (
        <LetterActions
          presses={presses}
          version={writing.state === "waiting_approval" && letter !== undefined ? brief?.version : undefined}
          comment={comment}
          onComment={onComment}
          takeBackAbove={takeBackAbove}
        />
      )}
    </>
  );
}

function isWorking(writing: JobWriting): writing is JobWriting & { readonly state: Working } {
  return writing.state in WORKING;
}

export function LetterSection({
  job,
  brief,
  presses,
  takeBackAbove,
}: {
  readonly job: Job;
  readonly brief: Brief | null;
  readonly presses: LetterPresses;
  // The page has Take back above its tabs, so the letter shows none: one job has one Take back at a time.
  readonly takeBackAbove: boolean;
}) {
  const [comment, setComment] = useState("");
  const { said, toast, flash, root, remember } = usePressFeedback(job, presses);
  // A comment that was sent is used up; one that failed, or that another button did not send, stays.
  const done = presses.done;
  const [cleared, setCleared] = useState(done?.turn ?? 0);
  if (done !== undefined && done.turn !== cleared) {
    setCleared(done.turn);
    if (done.press === "ask-again") setComment("");
  }
  return (
    <div ref={root} className="stack" onFocus={(event) => { remember(event.target); }}>
      <div className="stack letter-part" aria-busy={isBeingWritten(job)}>
        <StateCards job={job} brief={brief} presses={presses} comment={comment} onComment={setComment} flash={flash} takeBackAbove={takeBackAbove} />
      </div>
      {/* Outside the busy part, or a screen reader may hold the words back until the work ends. */}
      <p className="sr" aria-live="polite">{said}</p>
      {presses.failure !== undefined ? (
        <div className="toastbox">
          <div className="toast" role="alert">
            <span className="toast-text">{presses.failure}</span>
            <button type="button" onClick={presses.dismiss}>Dismiss</button>
          </div>
        </div>
      ) : toast !== "" ? (
        <div className="toastbox">
          {/* The words are already in the live region above. */}
          <div className="toast" aria-hidden="true">
            <span className="toast-text">{toast}</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
