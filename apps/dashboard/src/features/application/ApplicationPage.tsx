import { useState, type ReactNode } from "react";
import { useLocation, useParams, useSearchParams } from "react-router";
import { getApplication, getFill, queueJob, takeBackJob, type Failure } from "../../api/client.ts";
import { SAMPLE_DATA } from "../../api/config.ts";
import { applicationView, type ApplicationView } from "../../api/load.ts";
import type { Application, Job } from "../../api/load.ts";
import type { Answer, Brief, Flag, Job as ApiJob } from "../../api/types.ts";
import { ApplyActions } from "../../components/ApplyActions.tsx";
import { ApplyNote } from "../../components/ApplyNote.tsx";
import { useApplyQueue, type ApplyQueue } from "../../components/applyQueue.ts";
import { Chip } from "../../components/Chip.tsx";
import { FieldList, type Field } from "../../components/FieldList.tsx";
import { platformName } from "../../components/homeFilter.ts";
import { jobHeading } from "../../components/jobHeading.ts";
import { useReportJobHeading, type JobReport } from "../../components/JobHeadingContext.tsx";
import {
  inApplyQueue,
  isBeingWritten,
  isQueued,
  isSubmitting,
  isUnlisted,
  UNLISTED_WARNING,
  waitsForReview,
} from "../../components/jobStatus.ts";
import { REFRESH_INTERVAL_MS, WRITING_INTERVAL_MS } from "../../components/liveResource.ts";
import { percent, reasons } from "../../components/matchText.ts";
import { useMood, type Mood } from "../../components/MoodContext.tsx";
import { PlainText } from "../../components/PlainText.tsx";
import { KeepFocus } from "../../components/KeepFocus.tsx";
import {
  FailureMessage,
  FORBIDDEN_MESSAGE,
  loadStatusText,
  usePageStatus,
} from "../../components/LoadStatus.tsx";
import type { LoadState } from "../../components/refresh.ts";
import { Toast } from "../../components/Toast.tsx";
import { useLiveResource } from "../../components/useLiveResource.ts";
import { jobFields, text, when } from "./jobFields.ts";
import { JobTabs, type Tab } from "./JobTabs.tsx";
import { LetterSection } from "./Letter.tsx";
import { LiveTab, useLiveFill, useNoFill, type LiveFill } from "./LiveTab.tsx";
import { useLetterPresses, type LetterPresses } from "./letterPresses.ts";
import { Progress } from "./Progress.tsx";
import { SubmitQuestion } from "./SubmitQuestion.tsx";

const FLAGS: { readonly [flag in Flag]: string } = {
  question: "A question for you",
  new_answer: "New answer",
  review_finding: "Reviewer finding",
  low_score: "Lower score",
};

const SOURCES: { readonly [source in NonNullable<Answer["source"]>]: string } = {
  profile: "Profile",
  answer_bank: "Answer bank",
  drafted: "Drafted",
};

// What the section says, or nothing when there is nothing true to say.
function sentences(job: Job, hasDescription: boolean): readonly string[] {
  if (job.match !== null && job.score !== null) {
    return [
      `Scored ${String(percent(job.score))}%.`,
      ...reasons(job.match),
      ...(job.match.stale ? ["This score is older: your profile, answers or the posting changed since."] : []),
    ];
  }
  if (job.scoreState === "waiting") return ["Waiting to be scored."];
  if (job.scoreState === "failed") return ["This job couldn't be scored."];
  return hasDescription ? [] : ["There is no description to score."];
}

function MatchReason({ job, hasDescription }: { readonly job: Job; readonly hasDescription: boolean }) {
  const said = sentences(job, hasDescription);
  if (said.length === 0) return null;
  return (
    <div className="why">
      <h2 className="h">Why this match</h2>
      {said.map((sentence) => <p key={sentence}>{sentence}</p>)}
    </div>
  );
}

function Details({ fields }: { readonly fields: readonly Field[] }) {
  return (
    <section className="card cardp">
      <h2 className="h">Details</h2>
      <FieldList fields={fields} />
    </section>
  );
}

function BriefSection({ brief, job }: { readonly brief: Brief; readonly job: Job }) {
  return (
    <>
      <section className="card">
        <div className="chead">
          <h2 className="h">{job.guided ? "Answer sheet" : "Brief"}</h2>
          <span className="sp row wrap">
            {brief.factCheck !== null ? (
              <Chip
                label={`Fact check ${brief.factCheck.passed ? "passed" : "failed"}`}
                tone={brief.factCheck.passed ? "green" : "red"}
                icon={brief.factCheck.passed ? "check" : "x"}
              />
            ) : null}
            {brief.review !== null ? (
              <Chip
                label={`Review ${brief.review.verdict}`}
                tone={brief.review.verdict === "PASS" ? "green" : "orange"}
                icon={brief.review.verdict === "PASS" ? "check" : "alert"}
              />
            ) : null}
            {job.flags.map((flag) => (
              <Chip key={flag} label={FLAGS[flag]} tone="orange" icon="alert" />
            ))}
          </span>
        </div>
        {brief.review !== null && brief.review.findings.length > 0 ? (
          <div className="findings">
            {brief.review.findings.map((finding) => (
              <p key={finding} className="small">
                {finding}
              </p>
            ))}
          </div>
        ) : null}
        <div className="sheet">
          {brief.answers.map((answer) => {
            const unanswered = answer.required && answer.value === null;
            return (
              <div key={answer.question} className="r">
                <div className="q">
                  {answer.question}
                  {answer.required ? <span className="small"> Required</span> : null}
                </div>
                <div className="a">
                  {answer.value !== null ? (
                    <PlainText value={answer.value} />
                  ) : (
                    <span className={unanswered ? "unanswered" : "small"}>No answer yet</span>
                  )}
                </div>
                {answer.source !== null ? <div><Chip label={SOURCES[answer.source]} tone="gray" /></div> : null}
              </div>
            );
          })}
        </div>
      </section>
      {brief.resume !== null ? (
        <section className="card">
          <div className="chead">
            <h2 className="h">Résumé</h2>
          </div>
          <div className="cardp stack">
            {brief.resume.sections.map((section) => (
              <div key={section.name} className="stack">
                <div className="h">{section.name}</div>
                <div className="small">Original</div>
                <ol className="rlist">
                  {section.original.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ol>
                <div className="small">Tailored</div>
                <ol className="rlist">
                  {section.tailored.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ol>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </>
  );
}

function applicationTabs(
  { job, posting, brief, replies, history, proof }: Application,
  sample: boolean,
  presses: LetterPresses | undefined,
  takeBackAbove: boolean,
): readonly Tab[] {
  const tabs: Tab[] = [];
  // A job taken back, here or elsewhere, has no writing. After a press the section stays, so that it says so.
  if (presses !== undefined && (job.writing !== null || presses.tried)) {
    tabs.push({ id: "brief", label: "Brief", content: <LetterSection job={job} brief={brief} presses={presses} takeBackAbove={takeBackAbove} /> });
  } else if (brief !== null) {
    tabs.push({ id: "brief", label: job.guided ? "Answer sheet" : "Brief", content: <BriefSection brief={brief} job={job} /> });
  }
  tabs.push({
    id: "posting",
    label: "Job description",
    content: (
      <section className="card cardp stack jd">
        <MatchReason job={job} hasDescription={posting.description !== null} />
        <div className="sr"><h2 className="h">Posting</h2></div>
        {posting.description !== null ? <PlainText value={posting.description} /> : null}
        {posting.description === null && job.platform.toLowerCase() === "workday" ? (
          <p className="small">The description is on the company&rsquo;s page.</p>
        ) : null}
        <p className="small plain">
          <a href={posting.url} target="_blank" rel="noopener noreferrer">{posting.url}</a>
        </p>
      </section>
    ),
  });
  tabs.push({
    id: "replies",
    label: "Replies",
    content: (
      <>
        <div className="sr"><h2 className="h">Replies</h2></div>
        {replies.length === 0 ? (
          <p className="card cardp small">{sample ? "No replies in this sample." : "No replies yet."}</p>
        ) : null}
        {replies.map((reply) => (
          <article key={reply.id} className="card cardp stack mail">
            <div>
              <div className="subject">{reply.subject}</div>
              <div className="small">
                {text(reply.senderName)} · {reply.senderAddress} · {when(reply.receivedAt)}
              </div>
            </div>
            <PlainText value={reply.body} />
          </article>
        ))}
      </>
    ),
  });
  if (proof !== null) {
    tabs.push({
      id: "proof",
      label: "Proof",
      content: (
        <section className="card cardp stack">
          <h2 className="h">Proof</h2>
          <p className="small">Checked {when(proof.checkedAt)}</p>
          <table className="proof">
            <thead>
              <tr>
                <th scope="col">Field</th>
                <th scope="col">Approved</th>
                <th scope="col">Read back</th>
                <th scope="col">Match</th>
              </tr>
            </thead>
            <tbody>
              {proof.fields.map((field) => (
                <tr key={field.label}>
                  <td>{field.label}</td>
                  <td>{text(field.approved)}</td>
                  <td>{text(field.readBack)}</td>
                  <td>{field.matches ? "Yes" : "No"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ),
    });
  }
  tabs.push({
    id: "history",
    label: "History",
    content: (
      <section className="card list hist">
        <div className="sr"><h2 className="h">History</h2></div>
        {history.length === 0 ? (
          <div className="small">{sample ? "No history in this sample." : "No history yet."}</div>
        ) : null}
        {history.map((entry) => (
          <div key={`${entry.at}-${entry.by}-${entry.text}`}>
            <span className="small at">{when(entry.at)}</span>
            <span className="what">
              <b>{entry.by}</b>
              <PlainText value={entry.text} />
            </span>
            {entry.verdict !== null ? <span className="small">{entry.verdict}</span> : null}
          </div>
        ))}
      </section>
    ),
  });
  return tabs;
}

// The answer to a press stands while the page's own copy is older.
function latest(job: Job, answered: Job | undefined): Job {
  return answered !== undefined && Date.parse(answered.updatedAt) > Date.parse(job.updatedAt) ? answered : job;
}

// Live comes first on a job you applied to on a platform whose forms AxoFlow fills. An open take-over keeps
// the tab even if a reload still says queued: taking over does not un-release, and the form is still yours.
const holdingForm = (job: Job): boolean => job.takeOver === "open" || job.takeOver === "asked";
const canBeFilled = (job: Job): boolean =>
  job.platform.toLowerCase() === "greenhouse" && (job.applyQueue === "started" || holdingForm(job));

// A sample build holds no code that sends, so it has no Live tab.
const useFill = SAMPLE_DATA ? useNoFill : useLiveFill;
const LiveSection = SAMPLE_DATA ? () => null : LiveTab;

// "Did you submit it?" for a form that is closed, above the tabs. The Live tab asks while you still have the form.
function ClosedQuestion({ jobId, onAnswered }: { readonly jobId: string; readonly onAnswered: (job: ApiJob) => void }) {
  const [notYet, setNotYet] = useState(false);
  return (
    <div className="pad ask">
      {notYet ? (
        <button type="button" className="btn sec" onClick={() => { setNotYet(false); }}>Did you submit it?</button>
      ) : (
        <SubmitQuestion jobId={jobId} onAnswered={onAnswered} onNotYet={() => { setNotYet(true); }} />
      )}
    </div>
  );
}
const Question = SAMPLE_DATA ? () => null : ClosedQuestion;

function asks(job: Job, { state }: LiveFill): boolean {
  if (job.takeOver === "submitted" || job.takeOver === "not_submitted") return false;
  const session = state.status === "ready" ? state.value.session : null;
  if (session?.state === "taken_over") return false;
  return job.takeOver === "asked" || (session?.state === "ended" && (session.takeOver?.sends ?? "none") !== "none");
}

function TakenNote({ job }: { readonly job: Job }) {
  if (job.takeOver !== "submitted" || job.submittedAt === null) return null;
  return (
    <div className="pad queued-note">
      <p className="note ok">You submitted this on {when(job.submittedAt)}. No confirmation email has been checked.</p>
    </div>
  );
}

function opening({ state }: LiveFill, asked: boolean): string | null | undefined {
  if (asked) return "live";
  if (state.status === "loading") return undefined;
  if (state.status === "failed") return null;
  const session = state.value.session;
  return session !== null && session.state !== "done" && session.state !== "ended" ? "live" : null;
}

// Apply and Take back as Home has them, with what a failed press says (docs/adr/0064-fill-the-whole-form.md).
// The line has a button for a job that can be added or taken back. A letter that waits for you has its own.
const hasActions = (job: Job): boolean => (job.applyQueue === "can_add" || inApplyQueue(job)) && !waitsForReview(job);

function JobActions({ job, queue, note }: { readonly job: Job; readonly queue: ApplyQueue<Job>; readonly note: ReactNode }) {
  if (!hasActions(job)) return null;
  return (
    <div className="pad job-acts">
      <ApplyActions
        job={job}
        name={job.company ?? platformName(job.platform)}
        title={job.title ?? "this job"}
        queue={queue}
        to={`/jobs/${job.id}`}
      />
      {note}
    </div>
  );
}

// What a press says, after the page's sections, so a letter's own announcement stays the first of the page.
function PressNotices({ queue }: { readonly queue: ApplyQueue<Job> }) {
  return (
    <>
      <p className="sr" data-queue-said aria-live="polite">
        {queue.said.text === "" ? null : <span key={queue.said.turn}>{queue.said.text}</span>}
      </p>
      <Toast
        messages={queue.failures}
        onDismiss={(id, keyboard) => {
          if (keyboard) document.querySelector<HTMLElement>(`button[data-job="${id}"]`)?.focus();
          queue.dismiss();
        }}
      />
    </>
  );
}

export function ApplicationBody({
  application,
  sample,
  presses,
  queue,
  applyNote,
}: {
  readonly application: Application;
  readonly sample: boolean;
  readonly presses?: LetterPresses | undefined;
  // Apply and Take back, from the live page only, so a sample build holds no code that sends.
  readonly queue?: ApplyQueue<Job> | undefined;
  readonly applyNote?: ReactNode;
}) {
  const { posting } = application;
  // Your answer to "Did you submit it?" stands while the page's own copy is older.
  const [answered, setAnswered] = useState<Job>();
  const job = latest(latest(application.job, presses?.done?.job), answered);
  const shown = { ...application, job };
  const filled = !sample && presses !== undefined && canBeFilled(job);
  const live = useFill(filled ? job.id : undefined);
  const asked = useSearchParams()[0].get("tab") === "live";
  // Each visit to `?tab=live` asks again, so a notification opens the tab of a page that is already open.
  const visit = useLocation().key;
  const sections = applicationTabs(shown, sample, presses, queue !== undefined && hasActions(job) && inApplyQueue(job));
  // Not applied, by the server's own account of it: no tab.
  const none = live.state.status === "ready" && live.state.value.offer === "not_applied" && live.state.value.session === null;
  const liveTab: Tab = {
    id: "live",
    label: "Live",
    content: (visible) => <LiveSection jobId={job.id} live={live} shown={visible} postingUrl={posting.url} onAnswered={setAnswered} />,
  };
  const side = (
    <>
      {job.writing !== null ? <Progress writing={job.writing} brief={application.brief} /> : null}
      <Details fields={jobFields(job, posting.salary, posting.postedAt)} />
    </>
  );
  return (
    <>
      {queue === undefined ? null : <JobActions job={job} queue={queue} note={applyNote} />}
      {!sample && asks(job, live) ? <Question jobId={job.id} onAnswered={setAnswered} /> : null}
      <TakenNote job={job} />
      {(isQueued(job) && job.writing === null && job.takeOver === undefined) || isUnlisted(job) ? (
        <div className="pad queued-note">
          {isQueued(job) && job.writing === null && job.takeOver === undefined ? (
            <p className="note">
              Queued. AxoFlow can&apos;t submit applications yet, so nothing is sent. You can take it back.
            </p>
          ) : null}
          {isUnlisted(job) ? <p className="note">{UNLISTED_WARNING}</p> : null}
        </div>
      ) : null}
      <JobTabs
        key={job.id}
        tabs={filled && !none ? [liveTab, ...sections] : sections}
        side={side}
        first={sections[0]?.id}
        open={filled ? opening(live, asked) : undefined}
        ask={filled && asked ? { id: "live", key: visit } : undefined}
      />
      {queue === undefined ? null : <PressNotices queue={queue} />}
    </>
  );
}

// What the toolbar says about a job, and the mascot's part of it.
function reportOf(job: Job, postingUrl?: string): JobReport {
  return {
    heading: jobHeading(job),
    stage: job.stage,
    applyQueue: job.applyQueue,
    writing: job.writing,
    outcome: job.outcome,
    activity: job.activity,
    paused: job.paused,
    guided: job.guided,
    ...(postingUrl === undefined ? {} : { postingUrl }),
  };
}

function useJob(job: Job | undefined, postingUrl?: string): void {
  useReportJobHeading(job === undefined ? undefined : reportOf(job, postingUrl));
  useMood(job === undefined ? undefined : moodFor(job));
}

function moodFor(job: Job): Mood | undefined {
  if (isSubmitting(job) || isBeingWritten(job)) return "work";
  return job.writing?.state === "waiting_approval" ? "talk" : undefined;
}

const paceOf = (application: Application): number =>
  isBeingWritten(application.job) ? WRITING_INTERVAL_MS : REFRESH_INTERVAL_MS;

function SampleApplication({ id }: { readonly id: string | undefined }) {
  const view = id === undefined || id === "" ? undefined : applicationView(id);
  useJob(
    view?.kind === "application" ? view.application.job : view?.kind === "list-only" ? view.job : undefined,
    view?.kind === "application" ? view.application.posting.url : undefined,
  );
  return <SampleContent view={view} />;
}

function SampleContent({
  view,
}: {
  readonly view: ApplicationView | undefined;
}) {
  if (view === undefined || view.kind === "unknown") {
    return (
      <div className="pad">
        <p>This job is not in the sample board.</p>
      </div>
    );
  }
  if (view.kind === "list-only") {
    return (
      <div className="pad">
        <div className="jgrid">
          <div className="jmain">
            <p className="note">{view.message}</p>
          </div>
          <div className="jside">
            <Details fields={jobFields(view.job)} />
          </div>
        </div>
      </div>
    );
  }
  return (
    <ApplicationBody application={view.application} sample />
  );
}

const NO_JOBS: readonly Job[] = [];
const SENDS = { queue: queueJob, "take-back": takeBackJob };

// The job for the id in the address. The page is keyed by the id, so one job's data never shows under another address.
function LiveApplication({ id }: { readonly id: string }) {
  const { state, retry, reload } = useLiveResource<Application, Failure>({
    cacheKey: `application:${id}`,
    load: (signal) => getApplication(id, { signal }),
    failed: "failed",
    pace: paceOf,
  });
  const ready = state.status === "ready" ? state.value : undefined;
  // Held here, so that the toolbar and the mascot follow a press as the page does.
  const presses = useLetterPresses(id, reload);
  const { jobs, queue } = useApplyQueue(ready === undefined ? NO_JOBS : [ready.job], reload, SENDS, "page");
  const job = jobs[0];
  useJob(job === undefined ? undefined : latest(job, presses.done?.job), ready?.posting.url);
  return (
    <ApplicationStateView
      state={state.status !== "ready" || job === undefined ? state : { ...state, value: { ...state.value, job } }}
      retry={retry}
      presses={presses}
      queue={queue}
      applyNote={<ApplyNote jobs={jobs} ask={getFill} />}
    />
  );
}

// The job page's loading, failed and loaded states. Loading and the refresh line are reported to the shell's status
// line, and the toolbar keeps the Jobs link through each of them.
export function ApplicationStateView({
  state,
  retry,
  presses,
  queue,
  applyNote,
}: {
  readonly state: LoadState<Application, Failure>;
  readonly retry: () => void;
  // The sample site sends nothing, so it has none.
  readonly presses?: LetterPresses | undefined;
  readonly queue?: ApplyQueue<Job> | undefined;
  readonly applyNote?: ReactNode;
}) {
  usePageStatus(loadStatusText(state));
  useMood(state.status === "loading" ? "recall" : undefined);
  return (
    <KeepFocus ready={state.status === "ready"}>
      {state.status === "ready" ? (
        <ApplicationBody
          key={state.value.job.id}
          application={state.value}
          sample={false}
          presses={presses}
          queue={queue}
          applyNote={applyNote}
        />
      ) : (
        <div className="pad stack">
          {state.status === "failed" ? (
            <FailureMessage message={failureMessage(state.failure)} onRetry={retry} />
          ) : null}
        </div>
      )}
    </KeepFocus>
  );
}

function failureMessage(failure: Failure): string {
  if (failure === "forbidden") return FORBIDDEN_MESSAGE;
  if (failure === "not-found") return "No job has this id.";
  return "Couldn't load this job.";
}

export function ApplicationPage() {
  const { id } = useParams();
  if (SAMPLE_DATA) return <SampleApplication id={id} />;
  if (id === undefined || id === "") return null;
  return <LiveApplication key={id} id={id} />;
}
