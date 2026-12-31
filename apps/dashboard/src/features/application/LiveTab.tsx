// The Live tab: one job's fill, and the presses that act on it. AxoFlow submits nothing: once you take the form over,
// you press Submit in the employer's page yourself (docs/adr/0065-take-over.md).
import { useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { controlFill, fillAnswers, fillJob, getFill, type Failure } from "../../api/client.ts";
import type { Fill, FillOffer, FillRow, FillSession, Job } from "../../api/types.ts";
import { isRunning, kickFills } from "../../components/fills.ts";
import { useKeptPress } from "../../components/fillsFocus.ts";
import { useFillRows } from "../../components/fillsHooks.ts";
import { Icon } from "../../components/Icon.tsx";
import { ShinyText } from "../../components/react-bits/ShinyText.tsx";
import type { LoadState } from "../../components/refresh.ts";
import { useLiveResource } from "../../components/useLiveResource.ts";
import { dropDrafts, draftsOf, keepDrafts, keepRemaining } from "./answersDraft.ts";
import { LivePicture } from "./LivePicture.tsx";
import { MissingAnswers } from "./MissingAnswers.tsx";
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
  const [closing, setClosing] = useState(false);
  const [drafts, setDrafts] = useState(() => draftsOf(jobId, session.id));
  const [fillingThese, setFillingThese] = useState(false);
  const [fillNote, setFillNote] = useState<string>();
  const [noteVersion, setNoteVersion] = useState<number>();
  const [askTake, setAskTake] = useState(false);
  const cards = cardsWanted(session);
  const shownNote = fillNote === "This form has moved on." && noteVersion !== session.formVersion
    ? undefined
    : fillNote;
  const unsent = Object.values(drafts).some((draft) => draft !== "" && draft !== false
    && !(Array.isArray(draft) && draft.length === 0));
  // What had been sent when "Not yet" was pressed: the question comes back after a later send.
  const [notYet, setNotYet] = useState<string>();
  const root = useRef<HTMLDivElement>(null);
  const { state, takeOver: taken } = session;
  const mine = state === "taken_over";
  const over = state === "done" || state === "ended";
  const offered = session.canTakeOver && !mine;
  // Fill again follows the offer, and after a take-over that closed with nothing sent or that you said did not go
  // through: a shortlisted job is queued again until it is re-released, and must still be offered (AC11, AC14).
  const again = !offered && (fill.offer === "can_start"
    || (over && taken !== null && fill.offer !== "answer_first"));
  const primary = primaryButton(session, again);
  const needs = state === "needs_you" && session.reason !== null ? NEEDS[session.reason] : undefined;
  const words = fillingThese
    ? "Filling these"
    : hands.taking
    ? "Handing you the form"
    : mine
      ? "You’re in control. AxoFlow has stopped."
      : live.sending === undefined ? stateText(session, position) : pressedText(live.sending, session.reason);
  // The effect shows a wait that is still going: opening, reading, writing (a model), filling and checking. Waiting for the
  // cover letter is the person's wait, so it stays still.
  // With no step yet the page is still being opened.
  const moving = fillingThese || hands.taking || (live.sending === undefined && (state === "opening" || state === "filling") &&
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
  return (
    <div className="stack" ref={root}>
      <div className="row wrap liverow">
        {/* Says each state once: the fields and their count are outside it. */}
        <p className="h" aria-live="polite" tabIndex={-1} data-focus-home>
          {moving ? <ShinyText text={words} /> : mine && control === undefined ? "You took over this form." : words}
        </p>
        {/* Stop is last, so it keeps its place while the button before it changes. */}
        <span className="sp row wrap">
          {offered || (mine && control === undefined) ? (
            <button
              type="button"
              className="btn pri"
              aria-disabled={hands.taking || fillingThese}
              onClick={() => {
                if (fillingThese || hands.taking) return;
                if (unsent) setAskTake(true);
                else hands.take(root.current?.clientWidth);
              }}
            >
              {mine ? "Take over here" : "Take over"}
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
      {fillingThese ? <p className="small">The form is being filled.</p> : null}
      {fillingThese && offered ? <p className="small">Wait for Fill these to finish</p> : null}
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
            ? "The form is complete. Take over to review and submit."
            : offered && cards
              ? "Fill the empty fields here. Take over to use the live page."
              : offered
                ? "Take over to finish the form and submit it yourself."
                : leftCount(session.fields) === 0
                  ? "Apply in your own browser."
                  : "The fields left for you cannot be finished here yet. Apply in your own browser."}{" "}
          <PostingLink url={postingUrl} />
        </p>
      ) : null}
      {askTake ? (
        <div className="note warn" role="group" aria-label="Take over">
          <Icon name="alert" size={18} stroke={2} />
          <div className="stack">
            <p>Take over? The answers you have not filled in will not be put on the form.</p>
            <div className="row wrap">
              <button
                type="button"
                className="btn pri"
                aria-disabled={fillingThese}
                onClick={() => {
                  if (fillingThese) return;
                  dropDrafts(jobId, session.id);
                  setDrafts({});
                  setAskTake(false);
                  hands.take(root.current?.clientWidth);
                }}
              >
                Take over
              </button>
              <button type="button" className="btn sec" onClick={() => { setAskTake(false); }}>Keep filling</button>
            </div>
          </div>
        </div>
      ) : null}
      {cards ? (
        <MissingAnswers
          fields={session.fields}
          drafts={drafts}
          filling={fillingThese}
          onDraft={(key, next) => {
            const kept = { ...drafts, [key]: next };
            setDrafts(kept);
            keepDrafts(jobId, session.id, kept);
          }}
          onFill={() => {
            const answers = answersOf(session.fields, drafts);
            if (fillingThese) return;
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
      ) : state === "waiting" ? null : mine && control !== undefined ? (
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
          <LivePicture key={session.id} jobId={jobId} host={fill.host} shown={shown} saved={state === "done"} version={session.formVersion} />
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
