import type { ReactNode } from "react";
import type { Profile } from "../../api/types.ts";
import { Chip } from "../../components/Chip.tsx";
import { SECTIONS, toForm, type Fields, type FieldSpec } from "./formValues.ts";

// Every value is plain text: a link is not made clickable, and nothing is read as HTML. Each row is a label and its
// value, and a long value sits below its label.
function Values({ specs, fields }: { readonly specs: readonly FieldSpec[]; readonly fields: Fields }) {
  return (
    <dl className="values">
      {specs.map((spec) => {
        const value = fields[spec.key];
        return (
          <div key={spec.key} className={spec.multiline ? "wide" : undefined}>
            <dt>{spec.label.replace(", one per line", "")}</dt>
            <dd className="plain">
              {!value ? (
                <span className="small">Not given</span>
              ) : spec.key === "skills" ? (
                <span className="row wrap">
                  {value.split("\n").map((skill, index) => (
                    <Chip key={`${String(index)}-${skill}`} label={skill} tone="gray" />
                  ))}
                </span>
              ) : (
                value
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

// The page's two columns, as the prototype lays it out.
const COLUMNS = [
  ["Contact", "Links", "Summary", "Skills"],
  ["Experience", "Education", "Projects", "Certifications"],
] as const;

// The saved profile, read-only, in the form's own sections.
export function SavedProfile({
  profile,
  actions,
  onEditLinks,
  answers,
}: {
  readonly profile: Profile;
  readonly actions?: ReactNode;
  // Left out where the profile cannot be edited.
  readonly onEditLinks?: () => void;
  readonly answers: ReactNode;
}) {
  const { fields, lists } = toForm(profile.details);
  return (
    <>
      <div className="row wrap">
        <p className="small plain">
          Résumé: {profile.resume?.fileName ?? "Not given"}. Saved {new Date(profile.savedAt).toLocaleString()}.
        </p>
        {actions}
      </div>
      <div className="profile-cols">
        <div className="two">
          {COLUMNS.map((titles) => (
            <div key={titles[0]} className="stack">
              {titles.map((title) => {
                const section = SECTIONS.find((item) => item.title === title);
                if (section === undefined) return null;
                return (
                  <section key={section.title} className="stack" aria-label={section.title}>
                    <div className="row wrap">
                    <h2 className="h">{section.title}</h2>
                    {section.title === "Links" && onEditLinks ? (
                      <button type="button" className="btn sec" onClick={onEditLinks}>Edit links</button>
                    ) : null}
                  </div>
                    {section.kind === "fields" ? (
                      <div className="card list">
                        <Values specs={section.fields} fields={fields} />
                      </div>
                    ) : lists[section.list].length === 0 ? (
                      <p className="card cardp small">Not given</p>
                    ) : (
                      lists[section.list].map((entry) => (
                        <div key={entry.key} className="card list">
                          <Values specs={section.fields} fields={entry.fields} />
                        </div>
                      ))
                    )}
                  </section>
                );
              })}
            </div>
          ))}
          <div className="profile-answers">{answers}</div>
        </div>
      </div>
    </>
  );
}
