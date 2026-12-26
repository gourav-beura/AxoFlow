import { useCallback, useEffect, useRef, useState } from "react";
import { draft, type Form } from "./draft.ts";
import { EntryList, Field } from "./EntryList.tsx";
import { fieldId, SECTIONS, toDetails, type FormValues } from "./formValues.ts";
import type { ChosenFile } from "./readFile.ts";
import { ResumePreview } from "./ResumePreview.tsx";

const NOTICES = {
  shortened: "Some text was too long and was cut. Compare these details with your résumé.",
  id_number_removed: "An ID or passport number was left out. AxoFlow does not keep them.",
} as const;

const PROBLEMS = {
  changed: "The profile changed since you loaded it. What you typed is still here.",
  forbidden: "This login or address is not allowed to use the dashboard.",
  "file-gone":
    "A later upload removed this résumé file, so it is no longer attached. What you typed is still here. " +
    "Save profile to keep it. Upload the file again to attach it.",
  failed: "The profile was not saved. Try again.",
} as const;

// The file just chosen, previewed from the browser's own copy of it.
function ChosenResume({ file }: { readonly file: ChosenFile }) {
  const load = useCallback(() => Promise.resolve(file), [file]);
  return (
    <div className="row wrap">
      <p className="small plain">Résumé: {file.name}</p>
      <ResumePreview fileName={file.name} load={load} />
    </div>
  );
}

export function ProfileForm({ form, replaces }: { readonly form: Form; readonly replaces: boolean }) {
  const { values, error, problem, message, saving, notices } = form;
  // The values for which Cancel has asked. A change to the form takes the question back.
  const [asked, setAsked] = useState<FormValues>();
  const asking = asked === values && !saving;
  const cancelButton = useRef<HTMLButtonElement>(null);

  // A reading, and anything typed, is lost on Cancel, so the first press asks.
  const cancel = (): void => {
    if (saving) return;
    const unsaved = form.resumeId !== null || JSON.stringify(toDetails(values)) !== form.opened;
    if (unsaved && !asking) setAsked(values);
    else draft.cancel();
  };

  // A refused save moves the focus to the first wrong field, whose message is linked to it.
  useEffect(() => {
    if (error !== undefined) document.getElementById(fieldId(error.path))?.focus();
  }, [error]);

  return (
    <form
      className="profile"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setAsked(undefined);
        draft.save();
      }}
    >
      <div className="pscroll pad stack">
        <p>Check these details. Nothing is saved until you press Save profile.</p>
        {replaces ? <p>Saving replaces your saved profile.</p> : null}
        {/* A file that a later upload removed is no longer attached, so it has no preview here. */}
        {form.resumeId !== null && form.file ? <ChosenResume file={form.file} /> : null}
        {notices.map((notice) => (
          <p key={notice} className="note">{NOTICES[notice]}</p>
        ))}
        {SECTIONS.map((section) =>
          section.kind === "list" ? (
            <EntryList key={section.title} section={section} entries={values.lists[section.list]} error={error} locked={saving} />
          ) : (
            <section key={section.title} className="stack" aria-label={section.title}>
              <h2 className="h">{section.title}</h2>
              <div className="card cardp fields">
                {section.fields.map((spec) => (
                  <Field
                    key={spec.key}
                    path={spec.key}
                    spec={spec}
                    value={values.fields[spec.key] ?? ""}
                    message={error?.path === spec.key ? error.message : undefined}
                    locked={saving}
                    onChange={(value) => {
                      draft.change((now) => ({ ...now, fields: { ...now.fields, [spec.key]: value } }));
                    }}
                  />
                ))}
              </div>
            </section>
          ),
        )}
      </div>
      <div className="pbar">
        {problem === undefined ? null : (
          <div role="alert" className="pbar-message">
            <p className="bad">{problem === "invalid" ? `Not saved. ${error?.message ?? message ?? ""}` : PROBLEMS[problem]}</p>
            {problem === "changed" ? (
              <button type="button" className="btn sec" onClick={() => { draft.reload(); }}>
                Load the saved profile
              </button>
            ) : null}
          </div>
        )}
        {asking ? (
          <p role="alert">Discarding throws away what you have not saved.</p>
        ) : null}
        <div className="row wrap">
          {/* Off while a save runs, and not disabled, so that the focus stays. */}
          <button type="submit" className="btn pri" aria-disabled={saving || undefined}>Save profile</button>
          <button
            ref={cancelButton}
            type="button"
            className="btn sec"
            aria-disabled={saving || undefined}
            onClick={cancel}
          >
            {asking ? "Discard changes" : "Cancel"}
          </button>
          {asking ? (
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                cancelButton.current?.focus();
                setAsked(undefined);
              }}
            >
              Keep editing
            </button>
          ) : null}
        </div>
      </div>
    </form>
  );
}
