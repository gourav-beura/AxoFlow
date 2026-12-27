// The Live tab: one job's fill, and the presses that act on it. Nothing here can submit an application.
import { useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { controlFill, fillJob, getFill, type Failure } from "../../api/client.ts";
import type { Fill, FillOffer, FillRow, FillSession } from "../../api/types.ts";
import { isRunning, kickFills } from "../../components/fills.ts";
import { useKeptPress } from "../../components/fillsFocus.ts";
import { useFillRows } from "../../components/fillsHooks.ts";
import { Icon } from "../../components/Icon.tsx";
import { ShinyText } from "../../components/react-bits/ShinyText.tsx";
import type { LoadState } from "../../components/refresh.ts";
import { useLiveResource } from "../../components/useLiveResource.ts";
import { LivePicture } from "./LivePicture.tsx";
import {
  doneText,
  endedText,
  failedFirst,
  fieldText,
  filledCount,
  leftCount,
  NEEDS,
  pressedText,
  primaryButton,
  refusesBrowsers,
  sourceText,
  stateText,
  type Press,
} from "./liveText.ts";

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
  };
}

const NO_FILL: { readonly [offer in FillOffer]: string } = {
  can_start: "Nothing is being filled for this job right now.",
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

function Session({
  jobId,
  fill,
  session,
  live,
  shown,
  postingUrl,
}: {
  readonly jobId: string;
  readonly fill: Fill;
  readonly session: FillSession;
  readonly live: LiveFill;
  readonly shown: boolean;
  readonly postingUrl: string;
}) {
  const position = (useFillRows() as readonly FillRow[] | undefined)?.find((row) => row.jobId === jobId)?.position ?? null;
  const { state } = session;
  const over = state === "done" || state === "ended";
  const primary = primaryButton(session, fill.offer === "can_start");
  const needs = state === "needs_you" && session.reason !== null ? NEEDS[session.reason] : undefined;
  const words = live.sending === undefined ? stateText(session, position) : pressedText(live.sending, session.reason);
  // The effect shows a wait that is still going: opening, reading, writing (a model), filling and checking. Waiting for the
  // cover letter is the person's wait, so it stays still.
  // With no step yet the page is still being opened.
  const moving = live.sending === undefined && (state === "opening" || state === "filling") &&
    (session.step === null || SHINY_STEPS.includes(session.step));
  return (
    <>
      <div className="row wrap liverow">
        {/* Says each state once: the fields and their count are outside it. */}
        <p className="h" aria-live="polite" tabIndex={-1} data-focus-home>{moving ? <ShinyText text={words} /> : words}</p>
        {/* Stop is last, so it keeps its place while the button before it changes. */}
        <span className="sp row">
          {primary === undefined ? null : (
            <PressButton press={primary.press} label={primary.label} primary={primary.press !== "pause"} live={live} />
          )}
          {over ? null : <PressButton press="stop" label="Stop" primary={false} live={live} />}
        </span>
      </div>
      {needs === undefined ? null : (
        <div className="note warn">
          <Icon name="alert" size={18} stroke={2} />
          <div>
            <b>{needs[0]}</b> {needs[1]} <PostingLink url={postingUrl} />
          </div>
        </div>
      )}
      {state === "done" ? <p className="card cardp">{doneText(session)}</p> : null}
      {state === "done" && session.verdict === "needs_you" ? (
        <p className="card cardp small">
          {leftCount(session.fields) === 0
            ? "Apply in your own browser."
            : "The fields left for you cannot be finished here yet. Apply in your own browser."}{" "}
          <PostingLink url={postingUrl} />
        </p>
      ) : null}
      {state === "ended" ? (
        <section className="card cardp stack">
          <p>{endedText(session.reason)} Nothing was sent.</p>
          {refusesBrowsers(session.reason) ? (
            <p className="small">
              Some sites refuse automated browsers. You can apply in your own browser. <PostingLink url={postingUrl} />
            </p>
          ) : null}
        </section>
      ) : state === "waiting" ? null : (
        <LivePicture key={session.id} jobId={jobId} host={fill.host} shown={shown} saved={state === "done"} />
      )}
      <Fields session={session} />
    </>
  );
}

export function LiveTab({
  jobId,
  live,
  shown,
  postingUrl,
}: {
  readonly jobId: string;
  readonly live: LiveFill;
  readonly shown: boolean;
  readonly postingUrl: string;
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
        <Session jobId={jobId} fill={fill} session={fill.session} live={live} shown={shown} postingUrl={postingUrl} />
      )}
      {live.failed ? <p role="alert" className="small">Couldn&rsquo;t do that. Try again.</p> : null}
      {state.refreshFailed ? <p className="small">Reconnecting</p> : null}
    </div>
  );
}
