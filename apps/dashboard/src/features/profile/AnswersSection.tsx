import { useEffect, useRef, useSyncExternalStore } from "react";
import type { AnswerEntry, CountryCode } from "../../api/types.ts";
import { Chip } from "../../components/Chip.tsx";
import { FailureMessage, FORBIDDEN_MESSAGE } from "../../components/LoadStatus.tsx";
import {
  countryName,
  DECLINE_LABEL,
  GROUP_TITLES,
  labelOf,
  optionLabel,
  questionsIn,
  type Group,
  type Question,
} from "./answerQuestions.ts";
import { answersDraft, countriesOf, keyOf } from "./answersDraft.ts";

// One row: the question and what is saved for it, as plain text.
function Row({
  question,
  country,
  entry,
}: {
  readonly question: Question;
  readonly country: CountryCode | null;
  readonly entry: AnswerEntry | undefined;
}) {
  const reply = entry?.reply;
  const chips = question.kind === "many" || question.kind === "list";
  return (
    <div className={chips && reply?.state === "answered" ? "wide" : undefined}>
      <dt>{labelOf(question.id, country)}</dt>
      <dd className="plain">
        {reply === undefined ? (
          <span className="small">Not answered yet</span>
        ) : reply.state === "declined" ? (
          DECLINE_LABEL
        ) : chips ? (
          <span className="row wrap">
            {reply.values.map((value) => (
              <Chip key={value} label={question.kind === "many" ? optionLabel(value) : value} tone="gray" />
            ))}
          </span>
        ) : (
          <b>{question.kind === "one" ? optionLabel(reply.values[0] ?? "") : reply.values[0]}</b>
        )}
      </dd>
    </div>
  );
}

// The saved answers, read-only, in the page's two columns.
export function SavedAnswers({ entries }: { readonly entries: readonly AnswerEntry[] }) {
  const found = new Map(entries.map((entry) => [keyOf(entry.question, entry.country), entry]));
  const countries = countriesOf(entries);
  const rows = (group: Group, country: CountryCode | null) => (
    <dl className="values answers-values">
      {questionsIn(group).map((question) => (
        <Row key={question.id} question={question} country={country} entry={found.get(keyOf(question.id, country))} />
      ))}
    </dl>
  );
  const card = (group: Group, country: CountryCode | null) => (
    <section className="stack answers-group" aria-label={GROUP_TITLES[group]}>
      <h3 className="h">{GROUP_TITLES[group]}</h3>
      <div className="card list">{rows(group, country)}</div>
    </section>
  );
  return (
    <div className="two">
      <div className="stack">
        <section className="stack answers-group" aria-label={GROUP_TITLES.country}>
          <h3 className="h">{GROUP_TITLES.country}</h3>
          {countries.length === 0 ? <p className="card cardp small">No countries added yet</p> : null}
          {countries.map((country) => (
            <div key={country} className="card list" role="group" aria-label={countryName(country)}>
              <div><h4 className="country">{countryName(country)}</h4></div>
              {rows("country", country)}
            </div>
          ))}
        </section>
        {card("voluntary", "US")}
      </div>
      <div className="stack">
        {card("work", null)}
        {card("jobs", null)}
      </div>
    </div>
  );
}

// The section below the saved profile. A load that failed is said, and never shown as an empty section.
export function AnswersSection() {
  const view = useSyncExternalStore(answersDraft.subscribe, answersDraft.get, answersDraft.get);

  useEffect(() => {
    answersDraft.open();
    return () => { answersDraft.leave(); };
  }, []);

  // However the form is left, and after Retry, the page comes back to this section and not to the top of the profile.
  // While the answers load it is only brought into view; then the focus goes to its button, Edit answers or Retry.
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (view.step === "form") return;
    const settled = view.step !== "load";
    if (!(settled ? answersDraft.takeReturn() : answersDraft.returning())) return;
    // A control you have moved to since keeps the focus.
    const active = document.activeElement;
    if (active !== document.body && active?.id !== "view-heading") return;
    section.current?.scrollIntoView({ block: "start" });
    if (settled) section.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [view.step]);

  return (
    <section ref={section} className="stack answers-section" aria-labelledby="answers-title">
      <div className="row wrap">
        <h2 className="answers-title" id="answers-title">Application answers</h2>
        {view.step === "saved" ? (
          <button type="button" className="btn sec" onClick={() => { answersDraft.edit(); }}>
            Edit answers
          </button>
        ) : null}
      </div>
      {view.step === "load" ? <p className="small">Loading your answers</p> : null}
      {view.step === "load-failed" ? (
        <FailureMessage
          message={view.failure === "forbidden" ? FORBIDDEN_MESSAGE : "Couldn't load your answers."}
          onRetry={() => { answersDraft.reload(); }}
        />
      ) : null}
      {view.step === "saved" ? <SavedAnswers entries={view.entries} /> : null}
    </section>
  );
}
