import type { Profile } from "../../api/types.ts";
import { SECTIONS, toForm, type Fields, type FieldSpec } from "./formValues.ts";

// Every value is plain text: a link is not made clickable, and nothing is read as HTML.
function Values({ specs, fields }: { readonly specs: readonly FieldSpec[]; readonly fields: Fields }) {
  return (
    <dl className="values">
      {specs.map((spec) => (
        <div key={spec.key} className={spec.multiline ? "wide" : undefined}>
          <dt>{spec.label.replace(", one per line", "")}</dt>
          <dd className="plain">{fields[spec.key] ? fields[spec.key] : <span className="small">Not given</span>}</dd>
        </div>
      ))}
    </dl>
  );
}

// The saved profile, read-only, in the form's own sections.
export function SavedProfile({ profile }: { readonly profile: Profile }) {
  const { fields, lists } = toForm(profile.details);
  return (
    <>
      <p className="small plain">
        Résumé: {profile.resume?.fileName ?? "Not given"}. Saved {new Date(profile.savedAt).toLocaleString()}.
      </p>
      {SECTIONS.map((section) => (
        <section key={section.title} className="stack" aria-label={section.title}>
          <h2 className="h">{section.title}</h2>
          {section.kind === "fields" ? (
            <div className="card cardp">
              <Values specs={section.fields} fields={fields} />
            </div>
          ) : lists[section.list].length === 0 ? (
            <p className="card cardp small">Not given</p>
          ) : (
            lists[section.list].map((entry) => (
              <div key={entry.key} className="card cardp">
                <Values specs={section.fields} fields={entry.fields} />
              </div>
            ))
          )}
        </section>
      ))}
    </>
  );
}
