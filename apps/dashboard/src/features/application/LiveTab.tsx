// The Live tab: one job's fill, and the presses that act on it. AxoFlow submits nothing: once you take the form over,
// you press Submit in the employer's page yourself (docs/adr/0065-take-over.md).
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { answerDelegated, cancelAsk, confirmAsk, controlFill, fillAnswers, fillJob, fillMatches, getDelegatedSubmit, getFill, handBack, shareControl, startAsk, startFinish, type Failure } from "../../api/client.ts";
import type { AskConfirm, DelegatedSubmit, Fill, FillOffer, FillRow, FillSession, FormInput, Job } from "../../api/types.ts";
import { isRunning, kickFills } from "../../components/fills.ts";
import { useKeptPress } from "../../components/fillsFocus.ts";
import { useFillRows } from "../../components/fillsHooks.ts";
import { Icon } from "../../components/Icon.tsx";
import { ShinyText } from "../../components/react-bits/ShinyText.tsx";
import { StarBorder } from "../../components/react-bits/StarBorder.tsx";
import type { LoadState } from "../../components/refresh.ts";
import { useLiveResource } from "../../components/useLiveResource.ts";
import { dropDrafts, draftsOf, keepDrafts, keepRemaining } from "./answersDraft.ts";
import { LivePicture } from "./LivePicture.tsx";
import { MissingAnswers, type SearchLook } from "./MissingAnswers.tsx";
import { answersOf, canFill, cardsWanted, requiredFilled } from "./missingFill.ts";
import {
  doneText,
  endedText,
  failedFirst,
  fieldText,
  filledCount,
  HELD_NEEDS,
  leftCount,
  NEEDS,
  pressedText,
  primaryButton,
  refusesBrowsers,
  sourceText,
  stateText,
  type Press,
} from "./liveText.ts";
import { SubmitQuestion } from "./SubmitQuestion.tsx";
import { TakeOverView, useTakeOver } from "./TakeOver.tsx";

const RUNNING_MS = 1_000;
const HELD_MS = 2_000;
const RESTING_MS = 10_000;
// The steps that show a wait that is still going, and so shimmer. "Waiting for your cover letter" is not one.
const SHINY_STEPS: readonly string[] = ["reading", "writing", "filling", "checking"];

function paceOf({ session }: Fill): number {
  if (session === null || session.state === "done" || session.state === "ended") return RESTING_MS;
  return isRunning(session.state) ? RUNNING_MS : HELD_MS;
}

export type LiveFill = {
  readonly state: LoadState<Fill, Failure>;
  // The press that has no answer yet.
  readonly sending: Press | undefined;
  readonly failed: boolean;
  readonly press: (press: Press) => void;
  readonly retry: () => void;
  // Reads the fill again now.
  readonly reload: () => void;
  // Shows the fill that came with an answer until the next read.
  readonly show: (fill: Fill) => void;
};

// What a page with no Live tab holds, without asking the server.
const NOT_WATCHED: Fill = { offer: "not_applied", host: null, session: null };

// What a sample build has in place of a fill.
export function useNoFill(): LiveFill {
  return {
    state: { status: "loading" },
    sending: undefined,
    failed: false,
    press: () => undefined,
    retry: () => undefined,
    reload: () => undefined,
    show: () => undefined,
  };
}

// One job's fill, kept current while the page is visible. With no job, nothing is asked.
export function useLiveFill(jobId: string | undefined): LiveFill {
  const { state, retry, reload } = useLiveResource<Fill, Failure>({
    cacheKey: `fill:${jobId ?? ""}`,
    load: (signal) => jobId === undefined
      ? Promise.resolve({ ok: true, value: NOT_WATCHED })
      : getFill(jobId, { signal }),
    failed: "failed",
    pace: paceOf,
  });
  const polled = state.status === "ready" ? state.value : undefined;
  const latest = useRef(polled);
  useLayoutEffect(() => { latest.current = polled; }, [polled]);
  const [sending, setSending] = useState<Press>();
  const [failed, setFailed] = useState(false);
  // The answer to a press stands until the next read.
  const [answer, setAnswer] = useState<{ readonly fill: Fill; readonly seen: Fill | undefined }>();

  async function send(press: Press): Promise<void> {
    if (jobId === undefined) return;
    setSending(press);
    setFailed(false);
    const options = { signal: new AbortController().signal };
    const outcome = await (press === "fill" ? fillJob(jobId, options) : controlFill(jobId, press, options));
    if (outcome.ok) setAnswer({ fill: outcome.value, seen: latest.current });
    // 409: the fill has moved on, and the next read shows where it is.
    else if (outcome.failure !== "changed") setFailed(true);
    setSending(undefined);
    reload();
    kickFills();
  }

  return {
    state: state.status === "ready" && answer !== undefined && answer.seen === state.value
      ? { ...state, value: answer.fill }
      : state,
    sending,
    failed,
    press: (press) => {
      if (sending === undefined) void send(press);
    },
    retry,
    reload,
    show: (fill) => { setAnswer({ fill, seen: latest.current }); },
  };
}

const NO_FILL: { readonly [offer in FillOffer]: string } = {
  can_start: "Nothing is being filled for this job right now.",
  answer_first: "Answer whether you submitted it first.",
  full: "100 forms are already waiting. Try again when some have finished.",
  not_supported: "AxoFlow can fill Greenhouse forms only, for now.",
  not_listed: "The company's board no longer lists this job, so its form was not opened.",
  no_profile: "Save your profile first.",
  not_yours: "Filling isn't available on this server for your account.",
  not_set_up: "Filling isn't available on this server for your account.",
  not_applied: "Nothing is being filled for this job right now.",
};

function PostingLink({ url }: { readonly url: string }) {
  return (
    <a className="textlink" href={url} target="_blank" rel="noopener noreferrer">Open the posting</a>
  );
}

function PressButton({
  press,
  label,
  primary,
  live,
}: {
  readonly press: Press;
  readonly label: string;
  readonly primary: boolean;
  readonly live: LiveFill;
}) {
  return (
    <button
      type="button"
      className={primary ? "btn pri" : "btn sec"}
      aria-disabled={live.sending !== undefined}
      onClick={(event) => {
        // The second click of a double click must not press the button that took this one's place.
        if (!(event.detail > 1)) live.press(press);
      }}
    >
      {press === "pause" ? <Icon name="pause" /> : null}
      {press === "continue" ? <Icon name="play" /> : null}
      {label}
    </button>
  );
}

function NoFill({ offer, live, postingUrl }: { readonly offer: FillOffer; readonly live: LiveFill; readonly postingUrl: string }) {
  return (
    <section className="card cardp stack">
      <h2 className="h" tabIndex={-1} data-focus-home>Live view</h2>
      <p>{live.sending === undefined ? NO_FILL[offer] : "Starting"}</p>
      {offer === "can_start" ? (
        <div className="row"><PressButton press="fill" label="Fill the form" primary live={live} /></div>
      ) : null}
      {offer === "not_supported" ? <p className="small"><PostingLink url={postingUrl} /></p> : null}
      {offer === "no_profile" ? <p className="small"><Link className="textlink" to="/profile">Profile</Link></p> : null}
    </section>
  );
}

function Fields({ session }: { readonly session: FillSession }) {
  if (session.fields.length === 0) return null;
  const over = session.state === "done" || session.state === "ended";
  return (
    <section className="card">
      <div className="chead">
        <h2 className="h">Fields</h2>
        <span className="sp small">{filledCount(session.fields)}</span>
      </div>
      <ul className="livefields">
        {(over ? failedFirst(session.fields) : session.fields).map((field, index) => (
          // Two fields of a form can have one label.
          <li key={index} data-status={field.status} data-failed={field.reason === null ? undefined : true}>
            <span>{field.label}</span>
            <span className="small">{fieldText(field, over)}</span>
            {field.answer === null ? null : <p className="plain fanswer">{field.answer}</p>}
            {field.source === null ? null : <span className="small fsource">{sourceText(field)}</span>}
            {field.reason === null ? null : <p className="small freason">{field.reason}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}

const heldTime = (until: string): string =>
  new Date(until).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

type SessionProps = {
  readonly jobId: string;
  readonly fill: Fill;
  readonly session: FillSession;
  readonly live: LiveFill;
  readonly shown: boolean;
  readonly postingUrl: string;
  readonly onAnswered: (job: Job) => void;
};

function Session({ jobId, fill, session, live, shown, postingUrl, onAnswered }: SessionProps) {
  const position = (useFillRows() as readonly FillRow[] | undefined)?.find((row) => row.jobId === jobId)?.position ?? null;
  const hands = useTakeOver(jobId, live);
  const [shareControlId, setShareControlId] = useState<string>();
  const [shareInput, setShareInput] = useState<FormInput>({ boxes: [], menu: null, file: null });
  const [sharingNow, setSharingNow] = useState(false);
  const [shareNote, setShareNote] = useState<string>();
  const [closing, setClosing] = useState(false);
  const [drafts, setDrafts] = useState(() => draftsOf(jobId, session.id));
  const [fillingThese, setFillingThese] = useState(false);
  const [looking, setLooking] = useState(false);
  const [queries, setQueries] = useState<{ readonly [key: string]: string }>({});
  const [looks, setLooks] = useState<{ readonly [key: string]: SearchLook }>({});
  const [fillNote, setFillNote] = useState<string>();
  const [noteVersion, setNoteVersion] = useState<number>();
  const [askTake, setAskTake] = useState(false);
  const [submitSetting, setSubmitSetting] = useState<DelegatedSubmit>();
  const [askConfirm, setAskConfirm] = useState<AskConfirm>();
  const [askNote, setAskNote] = useState<string>();
  const [asking, setAsking] = useState(false);
  const cards = cardsWanted(session);
  const shownNote = fillNote === "This form has moved on." && noteVersion !== session.formVersion
    ? undefined
    : fillNote;
  const unsent = Object.values(drafts).some((draft) => draft !== "" && draft !== false
    && !(Array.isArray(draft) && draft.length === 0));
  // What had been sent when "Not yet" was pressed: the question comes back after a later send.
  const [notYet, setNotYet] = useState<string>();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const abort = new AbortController();
    void getDelegatedSubmit({ signal: abort.signal }).then((outcome) => {
      if (!abort.signal.aborted && outcome.ok) setSubmitSetting(outcome.value);
    });
    return () => { abort.abort(); };
  }, []);
  const { state, takeOver: taken } = session;
  const mine = state === "taken_over";
  const shared = session.share !== null;
  const busy = fillingThese || looking;
  const canShare = session.canShare && !mine && !shared && !busy;
  const over = state === "done" || state === "ended";
  const offered = (session.canTakeOver || shared) && !mine;
  // Fill again follows the offer, and after a take-over that closed with nothing sent or that you said did not go
  // through: a shortlisted job is queued again until it is re-released, and must still be offered (AC11, AC14).
  const again = session.delegated == null && !offered && (fill.offer === "can_start"
    || (over && taken !== null && fill.offer !== "answer_first"));
  const primary = primaryButton(session, again);
  const needs = state === "needs_you" && session.reason !== null ? NEEDS[session.reason] : undefined;
  const words = looking
    ? "Looking up matches"
    : fillingThese
    ? "Filling these"
    : hands.taking
    ? "Handing you the form"
    : mine
      ? "You’re in control. AxoFlow has stopped."
      : live.sending === undefined ? stateText(session, position) : pressedText(live.sending, session.reason);
  // The effect shows a wait that is still going: opening, reading, writing (a model), filling and checking. Waiting for the
  // cover letter is the person's wait, so it stays still.
  // With no step yet the page is still being opened.
  const moving = busy || hands.taking || sharingNow || (live.sending === undefined && (state === "opening" || state === "filling") &&
    (session.step === null || SHINY_STEPS.includes(session.step)));
  const sends = taken?.sends ?? "none";
  const control = hands.control;
  const notices = (
    <>
      {taken?.blocked === null || taken?.blocked === undefined ? null : (
        <div className="note warn">
          <Icon name="alert" size={18} stroke={2} />
          <div>
            AxoFlow blocked a request this form needs, to {taken.blocked}. The form may not work here.{" "}
            <PostingLink url={postingUrl} />
          </div>
        </div>
      )}
      {mine && taken?.idleSoon === true ? (
        <p role="alert" className="note warn">The form closes in 5 minutes unless you do something in it.</p>
      ) : null}
    </>
  );
  async function takeShare(click?: { x: number; y: number }): Promise<void> {
    if (!canShare || sharingNow) return;
    if (unsent) {
      dropDrafts(jobId, session.id);
      setDrafts({});
    }
    setSharingNow(true);
    setShareNote(undefined);
    const size = { width: 1280, height: 800 };
    const outcome = await shareControl(jobId, click === undefined ? size : { ...size, click }, { signal: new AbortController().signal });
    setSharingNow(false);
    if (outcome.ok) {
      setShareControlId(outcome.value.control);
      setShareInput(outcome.value.input);
      live.show(outcome.value.fill);
    } else {
      setShareNote(outcome.failure === "changed" ? "The form is still being read." : "The form could not be taken.");
    }
    live.reload();
    kickFills();
  }

  const finished = state === "done" || session.verdict !== null;
  const askOffered = submitSetting !== undefined
    && session.formRead
    && finished
    && !mine
    && !busy
    && askConfirm === undefined
    && session.delegated == null
    && (submitSetting.mode === "dry_run" || (submitSetting.mode === "on" && submitSetting.masterOn));

  async function openAsk(): Promise<void> {
    setAsking(true);
    setAskNote(undefined);
    const outcome = await startAsk(jobId, shareControlId === undefined ? {} : { control: shareControlId }, { signal: new AbortController().signal });
    setAsking(false);
    if (outcome.ok) {
      setShareControlId(undefined);
      setAskConfirm(outcome.value);
    } else {
      setAskNote(outcome.failure === "changed" ? "Approve the cover letter first." : "The form could not be checked.");
    }
  }

  async function confirmAskNow(): Promise<void> {
    if (askConfirm === undefined) return;
    const outcome = await confirmAsk(jobId, { snapshotId: askConfirm.snapshotId }, { signal: new AbortController().signal });
    setAskConfirm(undefined);
    if (outcome.ok) setAskNote(outcome.value.message);
    else setAskNote("Submit was not clicked. The form did not match.");
    live.reload();
  }

  async function answerWent(answer: "yes" | "not_yet" | "did_not"): Promise<void> {
    const outcome = await answerDelegated(jobId, { answer }, { signal: new AbortController().signal });
    if (!outcome.ok) setAskNote("Couldn’t save your answer. Try again.");
    live.reload();
  }

  async function finishByHand(): Promise<void> {
    const outcome = await startFinish(jobId, { width: 1280, height: 800 }, { signal: new AbortController().signal });
    if (outcome.ok) setAskNote("Finish the code or CAPTCHA by hand.");
    else setAskNote("The form could not be handed over.");
    live.reload();
  }

  async function cancelAskNow(): Promise<void> {
    if (askConfirm === undefined) return;
    const outcome = await cancelAsk(jobId, { snapshotId: askConfirm.snapshotId }, { signal: new AbortController().signal });
    setAskConfirm(undefined);
    if (outcome.ok) live.show(outcome.value);
    live.reload();
  }

  async function giveBack(): Promise<void> {
    if (shareControlId === undefined) return;
    setSharingNow(true);
    const outcome = await handBack(jobId, shareControlId, { signal: new AbortController().signal });
    setSharingNow(false);
    if (outcome.ok) {
      setShareControlId(undefined);
      live.show(outcome.value);
    } else {
      setShareNote("The form could not be read. You still have control.");
    }
    live.reload();
    kickFills();
  }

  return (
    <div className="stack" ref={root}>
      {session.formRead && state !== "opening" && !mine ? (
        <div className={shared ? "sharebar you" : "sharebar"} role="status">
          <div>
            {shared ? (
              <>
                <b>You have control.</b>{" "}
                <span>AxoFlow is paused. Edit any field, then hand control back. Submit stays locked.</span>
              </>
            ) : state === "filling" || state === "pausing" ? (
              <>
                <b>AxoFlow is filling.</b>{" "}
                <span>Click into the form to take control.</span>
              </>
            ) : (
              <span>Click into the form or press Take control to edit with Submit locked. Submit it myself asks first, then unlocks Submit, and AxoFlow will not take the form back.</span>
            )}
          </div>
          <span className="row wrap">
            {canShare ? (
              <button type="button" className="btn sec" onClick={() => { void takeShare(); }}>Take control</button>
            ) : null}
            {shared && shareControlId !== undefined ? (
              <button type="button" className="btn pri" onClick={() => { void giveBack(); }}>Hand control back</button>
            ) : null}
            {shared && !mine ? (
              <button
                type="button"
                className="btn sec"
                aria-disabled={hands.taking || busy}
                onClick={() => {
                  if (busy || hands.taking) return;
                  setAskTake(true);
                }}
              >
                Submit it myself
              </button>
            ) : null}
            {askOffered ? (
              <button type="button" className="btn sec" disabled={asking} onClick={() => { void openAsk(); }}>
                {submitSetting.mode === "dry_run" ? "Check the form (dry run)" : "Ask AxoFlow to submit"}
              </button>
            ) : null}
          </span>
        </div>
      ) : !session.formRead ? (
        <p className="small">The form is still being read.</p>
      ) : null}
      {shareNote === undefined ? null : <p role="alert" className="small">{shareNote}</p>}
      {askNote === undefined ? null : <p role="status" className="small">{askNote}</p>}
      {session.delegated?.unsent ? <p role="status" className="small">Nothing was sent.</p> : null}
      {session.delegated?.finish ? (
        <div className="note" role="group" aria-label="Finish by hand">
          <p>Finish the code or CAPTCHA by hand. AxoFlow will not click Submit again.</p>
          <button type="button" className="btn pri" onClick={() => { void finishByHand(); }}>Finish by hand</button>
        </div>
      ) : null}
      {session.delegated?.asking ? (
        <section className="card cardp stack ask" aria-label="Did the application go through?">
          <h2 className="h">Did the application go through?</h2>
          <div className="row wrap">
            <button type="button" className="btn pri" onClick={() => { void answerWent("yes"); }}>Yes</button>
            <button type="button" className="btn sec" onClick={() => { void answerWent("not_yet"); }}>Not yet</button>
            <button type="button" className="btn ghost" onClick={() => { void answerWent("did_not"); }}>It didn&rsquo;t go through</button>
          </div>
        </section>
      ) : null}
      {askConfirm === undefined ? null : (
        <div className="note" role="dialog" aria-labelledby="ask-confirm-title">
          <p id="ask-confirm-title"><b>{askConfirm.message}</b></p>
          <ul>
            {askConfirm.fields.map((field) => (
              <li key={field.key}>
                {field.label}: {field.file === null ? field.value : `file attached, ${String(field.file.bytes)} bytes`}
                {field.prefilled ? " (prefilled by the page)" : ""}
              </li>
            ))}
          </ul>
          <span className="row wrap">
            <button type="button" className="btn pri" onClick={() => { void confirmAskNow(); }}>Confirm</button>
            <button type="button" className="btn sec" onClick={() => { void cancelAskNow(); }}>Cancel</button>
          </span>
        </div>
      )}
      <div className="row wrap liverow">
        {/* Says each state once: the fields and their count are outside it. */}
        <p className="h" aria-live="polite" tabIndex={-1} data-focus-home>
          {moving ? <ShinyText text={words} /> : mine && control === undefined ? "You took over this form." : words}
        </p>
        {/* Stop is last, so it keeps its place while the button before it changes. */}
        <span className="sp row wrap">
          {(!shared && offered) || (mine && control === undefined) ? (
            <button
              type="button"
              className="btn pri"
              aria-disabled={hands.taking || busy}
              onClick={() => {
                if (busy || hands.taking) return;
                setAskTake(true);
              }}
            >
              {mine ? "Submit it myself here" : "Submit it myself"}
            </button>
          ) : null}
          {primary === undefined || mine ? null : (
            <PressButton press={primary.press} label={primary.label} primary={!offered && primary.press !== "pause"} live={live} />
          )}
          {mine ? (
            <button type="button" className="btn sec" onClick={() => { setClosing(true); }}>Stop and close the form</button>
          ) : over && !offered ? null : (
            <PressButton press="stop" label={offered ? "Stop and close the form" : "Stop"} primary={false} live={live} />
          )}
        </span>
      </div>
      {offered && session.heldUntil !== null ? <p className="small">Held until {heldTime(session.heldUntil)}</p> : null}
      {busy ? <p className="small">The form is being filled.</p> : null}
      {busy && offered ? <p className="small">Wait for Fill these to finish</p> : null}
      {shownNote === undefined ? null : <p role="alert" className="small">{shownNote}</p>}
      {mine ? <p className="small">Submit sends your application to the employer.</p> : null}
      {closing && mine ? (
        <div className="note warn" role="group" aria-label="Close the form">
          <Icon name="alert" size={18} stroke={2} />
          <div className="stack">
            <p>Close this form? What you typed is lost.</p>
            <div className="row wrap">
              <button type="button" className="btn pri" onClick={() => { setClosing(false); live.press("stop"); }}>
                Close the form
              </button>
              <button type="button" className="btn sec" onClick={() => { setClosing(false); }}>Keep it</button>
            </div>
          </div>
        </div>
      ) : null}
      {hands.lost === undefined ? null : (
        <p role="alert" className="small">
          {hands.lost === "moved"
            ? "Control moved to another device."
            : hands.lost === "changed" ? "This form has moved on." : "Couldn’t take over. Nothing changed. Try again."}

        </p>
      )}
      {needs === undefined ? null : (
        <div className="note warn">
          <Icon name="alert" size={18} stroke={2} />
          <div>
            <b>{needs[0]}</b> {(offered ? HELD_NEEDS[session.reason ?? ""] : undefined) ?? needs[1]}{" "}
            <PostingLink url={postingUrl} />
          </div>
        </div>
      )}
      {state === "done" ? <p className="card cardp">{doneText(session)}</p> : null}
      {state === "done" && session.verdict === "needs_you" ? (
        <p className="card cardp small">
          {cards && requiredFilled(session.fields)
            ? "The form is complete. Submit it myself to review and submit."
            : offered && cards
              ? "Fill the empty fields here. Submit it myself to use the live page."
              : offered
                ? "Submit it myself to finish the form and submit it yourself."
                : leftCount(session.fields) === 0
                  ? "Apply in your own browser."
                  : "The fields left for you cannot be finished here yet. Apply in your own browser."}{" "}
          <PostingLink url={postingUrl} />
        </p>
      ) : null}
      {askTake ? (
        <div className="note warn" role="group" aria-label="Submit it myself">
          <Icon name="alert" size={18} stroke={2} />
          <div className="stack">
            <p>Submit unlocks for this form. AxoFlow will not take the form back.</p>
            {unsent ? <p>The answers you have not filled in will not be put on the form.</p> : null}
            <div className="row wrap">
              <button
                type="button"
                className="btn pri"
                aria-disabled={busy}
                onClick={() => {
                  if (busy) return;
                  if (unsent) {
                    dropDrafts(jobId, session.id);
                    setDrafts({});
                  }
                  setAskTake(false);
                  hands.take(root.current?.clientWidth);
                }}
              >
                Submit it myself
              </button>
              <button type="button" className="btn sec" onClick={() => { setAskTake(false); }}>Cancel</button>
            </div>
          </div>
        </div>
      ) : null}
      {cards ? (
        <MissingAnswers
          fields={session.fields}
          drafts={drafts}
          queries={queries}
          looks={looks}
          filling={busy}
          onDraft={(key, next) => {
            const kept = { ...drafts, [key]: next };
            setDrafts(kept);
            keepDrafts(jobId, session.id, kept);
          }}
          onQuery={(key, next) => { setQueries((now) => ({ ...now, [key]: next })); }}
          onShow={(key) => {
            const query = (queries[key] ?? "").trim();
            if (busy || query === "") return;
            setFillNote(undefined);
            setLooking(true);
            void fillMatches(jobId, { formVersion: session.formVersion, key, query }, { signal: new AbortController().signal })
              .then((outcome) => {
                if (outcome.ok) {
                  setLooks((now) => ({ ...now, [key]: { query, options: outcome.value.options, reason: outcome.value.reason } }));
                  const picked = drafts[key];
                  if (typeof picked === "string" && !outcome.value.options.includes(picked)) {
                    const kept = Object.fromEntries(Object.entries(drafts).filter(([held]) => held !== key));
                    setDrafts(kept);
                    keepDrafts(jobId, session.id, kept);
                  }
                } else {
                  setFillNote(outcome.failure === "changed"
                    ? "This form has moved on."
                    : "Couldn't look up matches. Try again.");
                  setNoteVersion(session.formVersion);
                }
                live.reload();
              })
              .finally(() => { setLooking(false); });
          }}
          onFill={() => {
            const answers = answersOf(session.fields, drafts);
            if (busy) return;
            if (answers.length === 0) {
              setFillNote("Answer at least one field.");
              return;
            }
            setFillNote(undefined);
            setFillingThese(true);
            void fillAnswers(jobId, { formVersion: session.formVersion, answers }, { signal: new AbortController().signal })
              .then((outcome) => {
                if (outcome.ok) {
                  live.show(outcome.value);
                  const left = outcome.value.session?.fields.filter((field) => canFill(field)).map((field) => field.key) ?? [];
                  setDrafts(keepRemaining(jobId, session.id, left));
                  setLooks({});
                } else {
                  setFillNote(outcome.failure === "changed"
                    ? "This form has moved on."
                    : "Couldn't fill these. Try again.");
                  setNoteVersion(session.formVersion);
                }
                live.reload();
              })
              .finally(() => { setFillingThese(false); });
          }}
        />
      ) : null}
      {state === "ended" ? (
        <section className="card cardp stack">
          <p>
            {taken === null
              ? `${endedText(session.reason)} Nothing was sent.`
              : `The form was closed. What you typed is gone.${sends === "none" ? " Nothing was sent." : ""}`}
          </p>
          {session.reason === "parked" ? (
            <p className="small">
              Apply in your own browser. <PostingLink url={postingUrl} />
            </p>
          ) : refusesBrowsers(session.reason) ? (
            <p className="small">
              Some sites refuse automated browsers. You can apply in your own browser. <PostingLink url={postingUrl} />
            </p>
          ) : null}
        </section>
      ) : state === "waiting" ? null : shared && shareControlId !== undefined ? (
        <TakeOverView
          key={session.id}
          jobId={jobId}
          host={fill.host}
          postingUrl={postingUrl}
          shown={shown}
          submitLocked
          hands={{
            control: shareControlId,
            input: shareInput,
            taking: sharingNow,
            lost: undefined,
            take: () => undefined,
            seen: setShareInput,
            lose: () => { setShareControlId(undefined); },
          }}
          notices={notices}
          question={null}
        />
      ) : mine && control !== undefined ? (
        <TakeOverView
          key={session.id}
          jobId={jobId}
          host={fill.host}
          postingUrl={postingUrl}
          shown={shown}
          hands={{ ...hands, control }}
          notices={notices}
          question={sends === "none" ? null : notYet === sends ? (
            <button type="button" className="btn sec" onClick={() => { setNotYet(undefined); }}>Did you submit it?</button>
          ) : (
            <SubmitQuestion jobId={jobId} control={control} onAnswered={onAnswered} onNotYet={() => { setNotYet(sends); }} />
          )}
        />
      ) : (
        <>
          {notices}
          {shared ? (
            <StarBorder>
              <LivePicture key={session.id} jobId={jobId} host={fill.host} shown={shown} saved={false} version={session.formVersion} />
            </StarBorder>
          ) : (
            <LivePicture
              key={session.id}
              jobId={jobId}
              host={fill.host}
              shown={shown}
              saved={state === "done"}
              version={session.formVersion}
              {...(canShare ? { onTake: (point: { x: number; y: number }) => { void takeShare(point); } } : {})}
            />
          )}
          {/* A device without control answers too: the server refuses while another one is connected. */}
          {mine && sends !== "none" && notYet !== sends ? (
            <SubmitQuestion jobId={jobId} onAnswered={onAnswered} onNotYet={() => { setNotYet(sends); }} />
          ) : null}
        </>
      )}
      <Fields session={session} />
    </div>
  );
}

export function LiveTab({
  jobId,
  live,
  shown,
  postingUrl,
  onAnswered,
}: {
  readonly jobId: string;
  readonly live: LiveFill;
  readonly shown: boolean;
  readonly postingUrl: string;
  readonly onAnswered: (job: Job) => void;
}) {
  const { state } = live;
  // A press can take its own button away. The focus then goes to the state line, just before the buttons.
  const { ref: keptRef, onFocus, onBlur } = useKeptPress<HTMLDivElement>((root) => root.querySelector("[data-focus-home]"));
  if (state.status !== "ready") {
    return state.status === "loading" ? (
      <p className="card cardp small">Loading the live view</p>
    ) : (
      <div role="alert" className="card cardp stack">
        <p>Couldn&rsquo;t load the live view.</p>
        <div><button type="button" className="btn ghost" onClick={live.retry}>Retry</button></div>
      </div>
    );
  }
  const fill = state.value;
  return (
    <div className="stack" ref={keptRef} onFocus={onFocus} onBlur={onBlur}>
      {/* With no fill, the card has the heading. */}
      {fill.session === null ? null : <div className="sr"><h2 className="h">Live view</h2></div>}
      {fill.session === null ? (
        <NoFill offer={fill.offer} live={live} postingUrl={postingUrl} />
      ) : (
        <Session
          key={fill.session.id}
          jobId={jobId}
          fill={fill}
          session={fill.session}
          live={live}
          shown={shown}
          postingUrl={postingUrl}
          onAnswered={(job) => {
            onAnswered(job);
            live.reload();
          }}
        />
      )}
      {live.failed ? <p role="alert" className="small">Couldn&rsquo;t do that. Try again.</p> : null}
      {state.refreshFailed ? <p className="small">Reconnecting</p> : null}
    </div>
  );
}
