// The Live tab's cards for fields the person can fill on a held form. Answers stay in memory until Fill these.
import { Chip } from "../../components/Chip.tsx";
import type { FillField } from "../../api/types.ts";
import { isSearch, optionalCards, requiredCards, type Draft } from "./missingFill.ts";

const FEW = 6;

export type SearchLook = {
  readonly query: string;
  readonly options: readonly string[];
  readonly reason: "no_match" | "no_result_in_time" | null;
};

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

function SearchCard({
  field,
  draft,
  query,
  look,
  disabled,
  onQuery,
  onShow,
  onDraft,
}: {
  readonly field: FillField;
  readonly draft: Draft | undefined;
  readonly query: string;
  readonly look: SearchLook | undefined;
  readonly disabled: boolean;
  readonly onQuery: (next: string) => void;
  readonly onShow: () => void;
  readonly onDraft: (next: Draft) => void;
}) {
  const controlId = `miss-${field.key}`;
  const picked = typeof draft === "string" ? draft : "";
  const miss = look === undefined || look.options.length > 0
    ? undefined
    : look.reason === "no_result_in_time"
      ? "No search result came in time."
      : "The page showed no match.";
  return (
    <section className="card cardp stack misscard">
      <div className="row"><Chip label="Needs your answer" tone="orange" icon="alert" /></div>
      <label htmlFor={controlId}>{field.label}</label>
      <div className="row wrap">
        <input
          id={controlId}
          className="inp"
          disabled={disabled}
          placeholder="type to search"
          value={query}
          onChange={(event) => { onQuery(event.target.value); }}
        />
        <button
          type="button"
          className="btn sec"
          aria-disabled={disabled || query.trim() === ""}
          onClick={() => { if (!disabled && query.trim() !== "") onShow(); }}
        >
          Show matches
        </button>
      </div>
      {look === undefined || look.options.length === 0 ? null : (
        <div className="row wrap missopts" role="group" aria-label={`${field.label} matches`}>
          {look.options.map((option) => (
            <button
              key={option}
              type="button"
              className={picked === option ? "btn pri" : "btn sec"}
              aria-pressed={picked === option}
              aria-disabled={disabled}
              onClick={() => { if (!disabled) onDraft(option); }}
            >
              {option}
            </button>
          ))}
        </div>
      )}
      {miss === undefined ? null : <p className="small">{miss}</p>}
      {picked === "" ? null : <p className="small">Picked: {picked}</p>}
    </section>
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
  queries,
  looks,
  filling,
  onDraft,
  onQuery,
  onShow,
  onFill,
}: {
  readonly fields: readonly FillField[];
  readonly drafts: { readonly [key: string]: Draft | undefined };
  readonly queries: { readonly [key: string]: string | undefined };
  readonly looks: { readonly [key: string]: SearchLook | undefined };
  readonly filling: boolean;
  readonly onDraft: (key: string, next: Draft) => void;
  readonly onQuery: (key: string, next: string) => void;
  readonly onShow: (key: string) => void;
  readonly onFill: () => void;
}) {
  const required = requiredCards(fields);
  const optional = optionalCards(fields);
  if (required.length === 0 && optional.length === 0) return null;
  const card = (field: FillField) => isSearch(field)
    ? (
      <SearchCard
        key={field.key}
        field={field}
        draft={drafts[field.key]}
        query={queries[field.key] ?? ""}
        look={looks[field.key]}
        disabled={filling}
        onQuery={(next) => { onQuery(field.key, next); }}
        onShow={() => { onShow(field.key); }}
        onDraft={(next) => { onDraft(field.key, next); }}
      />
    )
    : (
      <Card
        key={field.key}
        field={field}
        draft={drafts[field.key]}
        disabled={filling}
        onDraft={(next) => { onDraft(field.key, next); }}
      />
    );
  return (
    <div className="stack missfill">
      {required.map(card)}
      {optional.length === 0 ? null : (
        <details className="missmore">
          <summary>Optional fields</summary>
          <div className="stack">
            {optional.map(card)}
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
