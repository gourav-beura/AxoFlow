import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { useLocation } from "react-router";
import { getResume, type ReadFailure } from "../../api/client.ts";
import { SAMPLE_DATA } from "../../api/config.ts";
import { loadSampleAnswers, loadSampleProfile } from "../../api/load.ts";
import {
  FailureMessage,
  focusPageHeading,
  FORBIDDEN_MESSAGE,
  LOADING_PROFILE_TEXT,
  READING_TEXT,
  usePageStatus,
} from "../../components/LoadStatus.tsx";
import { useMood, type Mood } from "../../components/MoodContext.tsx";
import { DelegatedSubmitSection } from "./DelegatedSubmitSection.tsx";
import { AnswersForm } from "./AnswersForm.tsx";
import { AnswersSection, SavedAnswers } from "./AnswersSection.tsx";
import { answersDraft, type AnswersView } from "./answersDraft.ts";
import { DownloadResume } from "./DownloadResume.tsx";
import { draft, type State, type View } from "./draft.ts";
import { fieldId } from "./formValues.ts";
import { ProfileForm } from "./ProfileForm.tsx";
import { ResumePreview } from "./ResumePreview.tsx";
import { SavedProfile } from "./SavedProfile.tsx";
import { UploadStep } from "./UploadStep.tsx";

const READ_FAILURES: { readonly [failure in ReadFailure]: string } = {
  forbidden: FORBIDDEN_MESSAGE,
  busy: "Another résumé is being read. Wait for it to finish, then try again.",
  "too-large": "This file is larger than 5 MB.",
  unreadable: "This file could not be read. Check that it opens without a password.",
  unavailable: "Reading résumés is not available right now. Try again later, or fill in the form by hand.",
  rejected: "This file was not accepted. Choose a PDF whose name has at most 200 characters.",
  failed: "Something went wrong while your résumé was read. Nothing was saved.",
};

function statusText(view: View): string | undefined {
  switch (view.step) {
    case "load":
      return LOADING_PROFILE_TEXT;
    case "reading":
      return READING_TEXT;
    case "saved":
      return view.justSaved ? "Profile saved" : undefined;
    case "form":
      if (view.form.saving) return "Saving your profile";
      return view.form.resumeId === null ? undefined : "Your résumé was read.";
    default:
      return undefined;
  }
}

// What the answers have to say, ahead of the profile's own status: a save that runs, or one that has just ended.
function answersStatus(view: AnswersView): string | undefined {
  if (view.step === "form") return view.form.saving ? "Saving your answers" : undefined;
  return view.step === "saved" && view.justSaved ? "Answers saved" : undefined;
}

// How long the mascot talks after a résumé was read, or a profile or the answers saved.
const TALK_MS = 2200;

// Only a step that happens while the page is open counts: coming back to the page says nothing.
function useTalking(view: View, answers: AnswersView): boolean {
  // Counts the things said, so a second one starts the time again. 0 is not talking.
  const [talk, setTalk] = useState(0);
  const before = useRef({ view, answers });

  useEffect(() => {
    const was = before.current;
    before.current = { view, answers };
    const read = was.view.step === "reading" && view.step === "form";
    const saved = was.view.step === "form" && view.step === "saved" && view.justSaved;
    const answered = was.answers.step === "form" && answers.step === "saved" && answers.justSaved;
    if (read || saved || answered) setTalk((count) => count + 1);
  }, [view, answers]);

  useEffect(() => {
    if (talk === 0) return undefined;
    const timer = window.setTimeout(() => { setTalk(0); }, TALK_MS);
    return () => { window.clearTimeout(timer); };
  }, [talk]);

  return talk > 0;
}

function moodFor(view: View): Mood | undefined {
  if (view.step === "load") return "recall";
  if (view.step === "reading") return "work";
  return view.step === "form" && view.form.saving ? "work" : undefined;
}

function LiveProfile() {
  const state: State = useSyncExternalStore(draft.subscribe, draft.get, draft.get);
  const { view, server } = state;
  const replaces = Boolean(server?.profile);
  const answers = useSyncExternalStore(answersDraft.subscribe, answersDraft.get, answersDraft.get);
  const answersForm = answers.step === "form" ? answers.form : undefined;
  usePageStatus(answersForm === undefined ? (answersStatus(answers) ?? statusText(view)) : answersStatus(answers));
  useMood(answersForm?.saving ? "work" : moodFor(view));
  useMood(useTalking(view, answers) ? "talk" : undefined);

  useEffect(() => {
    if (answers.step === "form") draft.settle();
  }, [answers.step]);

  useEffect(() => {
    draft.open();
    // An open answers form keeps the profile it opened under, so that coming back shows the form at once.
    return () => { if (!answersDraft.editing()) draft.leave(); };
  }, []);

  // Another page sent you to the answers section. A layout effect runs before the section's own effects.
  const sent = Boolean((useLocation().state as { answers?: boolean } | null)?.answers);
  useLayoutEffect(() => {
    if (sent) answersDraft.showNext();
  }, [sent]);

  // With no saved profile there is no answers section to be sent to, so a request for it is dropped here rather
  // than taking the page there after the first save.
  useEffect(() => {
    if (view.step === "upload") answersDraft.takeReturn();
  }, [view.step]);

  // A request that was not met, because the profile did not load, ends when you leave the page: a later visit is not
  // taken to the answers. An open answers form keeps its own way back.
  useEffect(() => () => {
    if (!answersDraft.editing()) answersDraft.takeReturn();
  }, []);

  // A step that takes away the control that had the focus leaves it on the page's heading, not nowhere.
  useEffect(() => {
    if (document.activeElement === document.body) focusPageHeading();
  }, [view.step, answers.step]);

  // Only one form at a time: the answers form takes the page's place.
  if (answersForm !== undefined) return <AnswersForm form={answersForm} />;

  switch (view.step) {
    case "load":
      return null;
    case "load-failed":
      return (
        <div className="pad">
          <FailureMessage
            message={view.failure === "forbidden" ? FORBIDDEN_MESSAGE : "Couldn't load your profile."}
            onRetry={() => { draft.reload(); }}
          />
        </div>
      );
    case "upload":
      return <UploadStep canRead={server?.resumeReading === "ready"} replaces={replaces} problem={view.problem} attempt={view.attempt} />;
    case "reading":
      return (
        <div key="reading" className="pad stack">
          <div className="card cardp stack upload">
            <p className="plain">{view.file.name}</p>
            <div className="row">
              <button type="button" className="btn sec" onClick={() => { draft.cancelReading(); }}>Cancel</button>
            </div>
          </div>
        </div>
      );
    case "read-failed":
      return (
        <div key="read-failed" className="pad stack">
          <div className="card cardp stack upload">
            <p className="plain">{view.file.name}</p>
            <p role="alert" className="bad">{READ_FAILURES[view.failure]}</p>
            <div className="row wrap">
              {view.failure === "rejected" ? null : (
                <button type="button" className="btn pri" onClick={() => { draft.choose(view.file); }}>Try again</button>
              )}
              <button type="button" className="btn sec" onClick={() => { draft.byHand(); }}>Fill in by hand</button>
              <button type="button" className="btn ghost" onClick={() => { draft.upload(); }}>Choose another file</button>
            </div>
          </div>
        </div>
      );
    case "nothing-found":
      return (
        <div key="nothing-found" className="pad stack">
          <div className="card cardp stack upload">
            <p role="alert">Nothing was found in this file. Is it a résumé?</p>
            <div className="row wrap">
              <button type="button" className="btn pri" onClick={() => { draft.upload(); }}>Choose another file</button>
              <button type="button" className="btn sec" onClick={() => { draft.useReading(view.reading, view.file); }}>
                Fill in by hand
              </button>
            </div>
          </div>
        </div>
      );
    case "form":
      return <ProfileForm form={view.form} replaces={replaces} />;
    case "saved":
      if (!server?.profile) return null;
      return (
        <div className="pad stack profile-read">
          <div className="row wrap">
            <button type="button" className="btn pri" onClick={() => { draft.edit(); }}>Edit</button>
            <button type="button" className="btn sec" onClick={() => { draft.upload(); }}>Upload a new résumé</button>
          </div>
          <SavedProfile
            profile={server.profile}
            onEditLinks={editLinks}
            answers={<><AnswersSection /><DelegatedSubmitSection /></>}
            actions={
              server.profile.resume ? (
                <>
                  <ResumePreview fileName={server.profile.resume.fileName} load={savedResume} />
                  <DownloadResume fileName={server.profile.resume.fileName} load={savedResume} />
                </>
              ) : null
            }
          />
        </div>
      );
  }
}

// Opens the form at the links. The form is on the page by the time the field is asked for.
function editLinks(): void {
  flushSync(() => { draft.edit(); });
  document.getElementById(fieldId("linkedin"))?.focus();
}

const savedResume = async (signal: AbortSignal): Promise<Blob | undefined> => {
  const outcome = await getResume({ signal });
  return outcome.ok ? outcome.value : undefined;
};

// A sample build shows one invented profile and its answers, read-only, and sends nothing.
function SampleProfile() {
  const profile = useMemo(() => loadSampleProfile(), []);
  const answers = useMemo(() => loadSampleAnswers(), []);
  return (
    <div className="pad stack profile-read">
      <p className="note">Uploading and editing work only on the live dashboard</p>
      <SavedProfile
        profile={profile}
        answers={
          <section className="stack" aria-labelledby="answers-title">
            <h2 className="answers-title" id="answers-title">Application answers</h2>
            <SavedAnswers entries={answers} />
          </section>
        }
      />
    </div>
  );
}

export function ProfilePage() {
  return SAMPLE_DATA ? <SampleProfile /> : <LiveProfile />;
}
