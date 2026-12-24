import { useEffect, useRef, useState } from "react";
import type { AnswerEntry, CountryCode } from "../../api/types.ts";
import { Counter } from "../../components/react-bits/Counter.tsx";
import { AnswerField, controlId } from "./AnswerField.tsx";
import {
  COUNTRIES,
  countryName,
  GROUP_TITLES,
  labelOf,
  MAX_COUNTRIES,
  questionsIn,
  type Question,
} from "./answerQuestions.ts";
import {
  answersDraft,
  BLANK,
  countsOf,
  hasChanges,
  keptCountries,
  keyOf,
  type AnswersForm as Form,
  type Values,
} from "./answersDraft.ts";

const PROBLEMS = {
  changed: "The answers changed since you loaded them. What you typed is still here.",
  forbidden: "This login or address is not allowed to use the dashboard.",
  failed: "The answers were not saved. Try again.",
} as const;

const BY_NAME = [...COUNTRIES].sort((a, b) => countryName(a).localeCompare(countryName(b), "en"));

const ADD_ID = "aq-add-country";

const removeId = (country: CountryCode): string => `aq-remove-${country}`;
const undoId = (country: CountryCode): string => `aq-undo-${country}`;
const UNCHOSEN_ID = `${ADD_ID}-error`;

// What stands where a removed country's card was, until the save.
function Removed({
  country,
  saved,
  locked,
  full,
  onUndo,
}: {
  readonly country: CountryCode;
  // It has answers in the database, which the save will delete.
  readonly saved: boolean;
  readonly locked: boolean;
  readonly full: boolean;
  readonly onUndo: () => void;
}) {
  return (
    <div className="card cardp row wrap">
      <p id={`${undoId(country)}-note`}>
        {countryName(country)} is removed.{saved ? " Save answers to delete its saved answers." : ""}
      </p>
      <button
        type="button"
        id={undoId(country)}
        className="btn sec sp"
        aria-label={`Undo removing ${countryName(country)}`}
        aria-describedby={`${undoId(country)}-note`}
        disabled={locked || full}
        onClick={onUndo}
      >
        Undo
      </button>
    </div>
  );
}

const hasSaved = (loaded: readonly AnswerEntry[], country: CountryCode): boolean =>
  loaded.some((entry) => entry.country === country && questionsIn("country").some((q) => q.id === entry.question));

function Fields({
  form,
  questions,
  country,
}: {
  readonly form: Form;
  readonly questions: readonly Question[];
  readonly country: CountryCode | null;
}) {
  return (
    <>
      {questions.map((question) => {
        const key = keyOf(question.id, country);
        return (
          <AnswerField
            key={key}
            question={question}
            id={controlId(key)}
            label={labelOf(question.id, country)}
            slot={form.values.slots[key] ?? BLANK}
            message={form.error?.key === key ? form.error.sentence : undefined}
            locked={form.saving}
            onChange={(slot) => {
              answersDraft.change((now) => ({ ...now, slots: { ...now.slots, [key]: slot } }));
            }}
          />
        );
      })}
    </>
  );
}

// The countries, each a card with its questions, and the control that adds one. No country is chosen for you.
function Countries({ form }: { readonly form: Form }) {
  const { countries, removed } = form.values;
  const kept = keptCountries(form.values);
  const [chosen, setChosen] = useState("");
  // Add was pressed with no country chosen.
  const [unchosen, setUnchosen] = useState(false);
  const pending = useRef<string | undefined>(undefined);
  const full = kept.length >= MAX_COUNTRIES;
  const firstField = (country: CountryCode): string => controlId(keyOf(questionsIn("country")[0]?.id ?? "", country));

  useEffect(() => {
    if (pending.current === undefined) return;
    document.getElementById(pending.current)?.focus();
    pending.current = undefined;
  });

  const putBack = (country: CountryCode): void => {
    answersDraft.change((now: Values) => ({ ...now, removed: now.removed.filter((item) => item !== country) }));
  };

  const add = (): void => {
    const country = BY_NAME.find((code) => code === chosen);
    if (country === undefined) {
      setUnchosen(true);
      document.getElementById(ADD_ID)?.focus();
      return;
    }
    pending.current = firstField(country);
    setChosen("");
    // A removed country comes back in its place, with what it held.
    if (countries.includes(country)) putBack(country);
    else answersDraft.change((now) => ({ ...now, countries: [...now.countries, country] }));
  };

  const remove = (country: CountryCode): void => {
    // Undo takes the button's place and the focus, so a second press takes nothing else away.
    pending.current = undoId(country);
    answersDraft.change((now: Values) => ({ ...now, removed: [...now.removed, country] }));
  };

  const undo = (country: CountryCode): void => {
    pending.current = removeId(country);
    putBack(country);
  };

  return (
    <section className="stack" aria-label={GROUP_TITLES.country}>
      <h2 className="h">{GROUP_TITLES.country}</h2>
      {countries.length === 0 ? <p className="small">No countries added yet</p> : null}
      {countries.map((country) => removed.includes(country) ? (
        <Removed
          key={country}
          country={country}
          saved={hasSaved(form.loaded, country)}
          locked={form.saving}
          full={full}
          onUndo={() => { undo(country); }}
        />
      ) : (
        <div key={country} className="card cardp stack" role="group" aria-label={countryName(country)}>
          <div className="row wrap">
            <h3 className="country">{countryName(country)}</h3>
            <button
              type="button"
              id={removeId(country)}
              className="btn sec sp"
              aria-label={`Remove ${countryName(country)}`}
              disabled={form.saving}
              onClick={() => { remove(country); }}
            >
              Remove
            </button>
          </div>
          <Fields form={form} questions={questionsIn("country")} country={country} />
        </div>
      ))}
      <div className="row wrap">
        <select
          id={ADD_ID}
          className="inp country-select"
          aria-label="Country to add"
          value={chosen}
          disabled={form.saving || full}
          {...(unchosen ? { "aria-invalid": true, "aria-describedby": UNCHOSEN_ID } : {})}
          onChange={(event) => {
            setChosen(event.target.value);
            setUnchosen(false);
          }}
        >
          <option value="">Choose a country</option>
          {BY_NAME.filter((code) => !kept.includes(code)).map((code) => (
            <option key={code} value={code}>{countryName(code)}</option>
          ))}
        </select>
        <button type="button" className="btn sec" disabled={form.saving || full} onClick={add}>Add</button>
      </div>
      {unchosen ? <p role="alert" className="bad" id={UNCHOSEN_ID}>Choose a country first.</p> : null}
      {full ? <p className="small">You can add at most {MAX_COUNTRIES} countries.</p> : null}
    </section>
  );
}

export function AnswersForm({ form }: { readonly form: Form }) {
  const { values, problem, error, saving } = form;
  const counts = countsOf(values);
  // The values for which Cancel has asked. A change to the form takes the question back.
  const [asked, setAsked] = useState<Values>();
  const asking = asked === values && !saving;
  const cancelButton = useRef<HTMLButtonElement>(null);

  const cancel = (): void => {
    if (saving) return;
    if (hasChanges(form) && !asking) setAsked(values);
    else answersDraft.cancel();
  };

  // A refused save moves the focus to the question it names, whose message is linked to it.
  useEffect(() => {
    if (error?.key !== undefined) document.getElementById(controlId(error.key))?.focus();
  }, [error]);

  return (
    <form
      className="profile"
      noValidate
      aria-labelledby="answers-form-title"
      onSubmit={(event) => {
        event.preventDefault();
        setAsked(undefined);
        answersDraft.save();
      }}
    >
      <div className="pscroll pad stack">
        <h2 className="answers-title" id="answers-form-title">Application answers</h2>
        <p>
          Blank means you have not answered yet. Prefer not to say is saved as your answer. Do not enter ID, passport or
          Social Security numbers.
        </p>
        <p className="small">
          <b><Counter value={counts.answered} /></b> answered, <b><Counter value={counts.declined} /></b> prefer not to
          say, <b><Counter value={counts.blank} /></b> not answered
        </p>
        <Countries form={form} />
        <section className="stack" aria-label={GROUP_TITLES.work}>
          <h2 className="h">{GROUP_TITLES.work}</h2>
          <div className="card cardp stack">
            <Fields form={form} questions={questionsIn("work")} country={null} />
          </div>
        </section>
        <section className="stack" aria-label={GROUP_TITLES.jobs}>
          <h2 className="h">{GROUP_TITLES.jobs}</h2>
          <p className="small">Saved for later use. Job screening does not read these yet.</p>
          <div className="card cardp stack">
            <Fields form={form} questions={questionsIn("jobs")} country={null} />
          </div>
        </section>
        <section className="stack" aria-label={GROUP_TITLES.voluntary}>
          <h2 className="h">{GROUP_TITLES.voluntary}</h2>
          <p className="small">Employers may ask these. Answering is your choice.</p>
          <div className="card cardp stack">
            <Fields form={form} questions={questionsIn("voluntary")} country="US" />
          </div>
        </section>
      </div>
      <div className="pbar">
        {problem === undefined ? null : (
          <div role="alert" className="pbar-message">
            <p className="bad">{problem === "invalid" ? `Not saved. ${error?.sentence ?? ""}` : PROBLEMS[problem]}</p>
            {problem === "changed" ? (
              <button type="button" className="btn sec" onClick={() => { answersDraft.reload(); }}>
                Load the saved answers
              </button>
            ) : null}
          </div>
        )}
        {asking ? <p role="alert">Discarding throws away what you have not saved.</p> : null}
        <div className="row wrap">
          {/* Off while a save runs, and not disabled, so that the focus stays. */}
          <button type="submit" className="btn pri" aria-disabled={saving || undefined}>Save answers</button>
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
