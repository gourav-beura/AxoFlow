import { useEffect, useRef, useState } from "react";
import type { CountryCode } from "../../api/types.ts";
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
  const { countries } = form.values;
  const [chosen, setChosen] = useState("");
  const pending = useRef<string | undefined>(undefined);
  const full = countries.length >= MAX_COUNTRIES;

  useEffect(() => {
    if (pending.current === undefined) return;
    document.getElementById(pending.current)?.focus();
    pending.current = undefined;
  });

  const add = (): void => {
    const country = BY_NAME.find((code) => code === chosen);
    if (country === undefined) {
      document.getElementById(ADD_ID)?.focus();
      return;
    }
    pending.current = controlId(keyOf(questionsIn("country")[0]?.id ?? "", country));
    setChosen("");
    answersDraft.change((now) => ({ ...now, countries: [...now.countries, country] }));
  };

  const remove = (country: CountryCode, index: number): void => {
    const next = countries[index + 1] ?? countries[index - 1];
    pending.current = next === undefined ? ADD_ID : removeId(next);
    answersDraft.change((now: Values) => ({
      countries: now.countries.filter((item) => item !== country),
      // Its answers are dropped too, so that adding it again starts blank.
      slots: Object.fromEntries(
        Object.entries(now.slots).filter(
          ([key]) => !questionsIn("country").some((question) => keyOf(question.id, country) === key),
        ),
      ),
    }));
  };

  return (
    <section className="stack" aria-label={GROUP_TITLES.country}>
      <h2 className="h">{GROUP_TITLES.country}</h2>
      {countries.length === 0 ? <p className="small">No countries added yet</p> : null}
      {countries.map((country, index) => (
        <div key={country} className="card cardp stack" role="group" aria-label={countryName(country)}>
          <div className="row wrap">
            <h3 className="country">{countryName(country)}</h3>
            <button
              type="button"
              id={removeId(country)}
              className="btn sec sp"
              aria-label={`Remove ${countryName(country)}`}
              disabled={form.saving}
              onClick={() => { remove(country, index); }}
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
          onChange={(event) => { setChosen(event.target.value); }}
        >
          <option value="">Choose a country</option>
          {BY_NAME.filter((code) => !countries.includes(code)).map((code) => (
            <option key={code} value={code}>{countryName(code)}</option>
          ))}
        </select>
        <button type="button" className="btn sec" disabled={form.saving || full} onClick={add}>Add</button>
      </div>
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
