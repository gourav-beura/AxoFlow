// The Live tab's cards for fields the person can fill on a held form. Answers stay in memory until Fill these.
import { Chip } from "../../components/Chip.tsx";
import type { FillField } from "../../api/types.ts";
import { optionalCards, requiredCards, type Draft } from "./missingFill.ts";

const FEW = 6;

function ChoiceButtons({
  field,
  draft,
  disabled,
  onPick,
}: {
  readonly field: FillField;
  readonly draft: Draft | undefined;
  readonly disabled: boolean;
  readonly onPick: (next: Draft) => void;
}) {
  const chosen = typeof draft !== "string" && typeof draft !== "boolean" && draft !== undefined
    ? draft
    : typeof draft === "string" ? [draft]
      : field.answer === null ? []
        : field.multiple ? field.answer.split(", ") : [field.answer];
  return (
    <div className="row wrap missopts" role="group" aria-labelledby={`miss-${field.key}-name`}>
      {field.options.map((option) => {
        const on = chosen.includes(option);
        return (
          <button
            key={option}
            type="button"
            className={on ? "btn pri" : "btn sec"}
            aria-pressed={on}
            aria-disabled={disabled}
            onClick={() => {
              if (disabled) return;
              if (field.multiple) {
                onPick(on ? chosen.filter((item) => item !== option) : [...chosen, option]);
              } else onPick(option);
            }}
          >
            {option}
          </button>
        );
      })}
    </div>
  );
}

function Card({
  field,
  draft,
  disabled,
  onDraft,
}: {
  readonly field: FillField;
  readonly draft: Draft | undefined;
  readonly disabled: boolean;
  readonly onDraft: (next: Draft) => void;
}) {
  const name = field.label;
  const controlId = `miss-${field.key}`;
  const lone = field.control === "checkbox" && !field.multiple && field.options.length <= 1;
  const choice = field.options.length > 0 && !lone;
  return (
    <section className="card cardp stack misscard">
      <div className="row"><Chip label="Needs your answer" tone="orange" icon="alert" /></div>
      {choice && field.options.length <= FEW
        ? <p id={`${controlId}-name`}>{field.label}</p>
        : <label htmlFor={controlId}>{field.label}</label>}
      {lone ? (
        <label className="row misscheck">
          <input
            id={controlId}
            type="checkbox"
            checked={draft === true || (draft === undefined && field.answer !== null)}
            disabled={disabled}
            onChange={(event) => { onDraft(event.target.checked); }}
          />
          <span>{field.options[0] ?? field.label}</span>
        </label>
      ) : choice && field.options.length > FEW ? (
        field.multiple ? (
          <details className="missdrop">
            <summary id={controlId} aria-label={name}>{typeof draft !== "string" && typeof draft !== "boolean" && draft !== undefined && draft.length > 0
              ? draft.join(", ")
              : (field.answer ?? "Choose")}</summary>
            <div className="stack" role="group" aria-label={name}>
              {field.options.map((option) => {
                const chosen = typeof draft !== "string" && typeof draft !== "boolean" && draft !== undefined
                  ? draft
                  : field.answer === null ? [] : field.answer.split(", ");
                const on = chosen.includes(option);
                return (
                  <label key={option} className="row misscheck">
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={disabled}
                      onChange={() => {
                        onDraft(on ? chosen.filter((item) => item !== option) : [...chosen, option]);
                      }}
                    />
                    <span>{option}</span>
                  </label>
                );
              })}
            </div>
          </details>
        ) : (
          <select
            id={controlId}
            className="inp"
            disabled={disabled}
            value={typeof draft === "string" ? draft : (field.answer ?? "")}
            onChange={(event) => { onDraft(event.target.value); }}
          >
            <option value="">Choose</option>
            {field.options.map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
        )
      ) : choice ? (
        <ChoiceButtons field={field} draft={draft} disabled={disabled} onPick={onDraft} />
      ) : field.kind === "long_text" || field.control === "textarea" ? (
        <textarea
          id={controlId}
          className="inp"
          disabled={disabled}
          maxLength={field.maxLength ?? undefined}
          value={typeof draft === "string" ? draft : (field.answer ?? "")}
          onChange={(event) => { onDraft(event.target.value); }}
        />
      ) : (
        <input
          id={controlId}
          className="inp"
          disabled={disabled}
          maxLength={field.maxLength ?? undefined}
          value={typeof draft === "string" ? draft : (field.answer ?? "")}
          onChange={(event) => { onDraft(event.target.value); }}
        />
      )}
      {field.reason === null || draft !== undefined ? null : (
        <p className="small">Change this answer, then Fill these.</p>
      )}
    </section>
  );
}

export function MissingAnswers({
  fields,
  drafts,
  filling,
  onDraft,
  onFill,
}: {
  readonly fields: readonly FillField[];
  readonly drafts: { readonly [key: string]: Draft | undefined };
  readonly filling: boolean;
  readonly onDraft: (key: string, next: Draft) => void;
  readonly onFill: () => void;
}) {
  const required = requiredCards(fields);
  const optional = optionalCards(fields);
  if (required.length === 0 && optional.length === 0) return null;
  return (
    <div className="stack missfill">
      {required.map((field) => (
        <Card
          key={field.key}
          field={field}
          draft={drafts[field.key]}
          disabled={filling}
          onDraft={(next) => { onDraft(field.key, next); }}
        />
      ))}
      {optional.length === 0 ? null : (
        <details className="missmore">
          <summary>Optional fields</summary>
          <div className="stack">
            {optional.map((field) => (
              <Card
                key={field.key}
                field={field}
                draft={drafts[field.key]}
                disabled={filling}
                onDraft={(next) => { onDraft(field.key, next); }}
              />
            ))}
          </div>
        </details>
      )}
      <p className="small">These answers go into this form. They are not saved for later jobs.</p>
      <div className="row">
        <button type="button" className="btn pri missgo" aria-disabled={filling} onClick={() => { if (!filling) onFill(); }}>
          Fill these
        </button>
      </div>
    </div>
  );
}
