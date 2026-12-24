import { useEffect } from "react";
import { draft, type Form } from "./draft.ts";
import { EntryList, Field } from "./EntryList.tsx";
import { fieldId, SECTIONS } from "./formValues.ts";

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

export function ProfileForm({ form, replaces }: { readonly form: Form; readonly replaces: boolean }) {
  const { values, error, problem, message, saving, notices } = form;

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
        draft.save();
      }}
    >
      <div className="pscroll pad stack">
        <p>Check these details. Nothing is saved until you press Save profile.</p>
        {replaces ? <p>Saving replaces your saved profile.</p> : null}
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
        <div className="row wrap">
          {/* Off while a save runs, and not disabled, so that the focus stays. */}
          <button type="submit" className="btn pri" aria-disabled={saving || undefined}>Save profile</button>
          <button
            type="button"
            className="btn sec"
            aria-disabled={saving || undefined}
            onClick={() => { if (!saving) draft.cancel(); }}
          >
            Cancel
          </button>
        </div>
      </div>
    </form>
  );
}
