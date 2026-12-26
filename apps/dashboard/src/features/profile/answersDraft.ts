// The state of the application answers. Like the profile's, it lives as long as the tab, so a visit to Jobs and back
// loses nothing that was typed. Nothing is written to browser storage.
import { getAnswers, saveAnswers } from "../../api/client.ts";
import type { AnswerChange, AnswerEntry, AnswerReply, CountryCode } from "../../api/types.ts";
import { QUESTIONS, questionsIn, type Question } from "./answerQuestions.ts";

// What one question's controls hold. The typed text is kept while "Prefer not to say" hides it.
export type Slot = { readonly text: string; readonly choice: readonly string[]; readonly declined: boolean };

export const BLANK: Slot = { text: "", choice: [], declined: false };

export type Values = {
  // Every country with a place in the form, in order.
  readonly countries: readonly CountryCode[];
  // Those taken off and not yet saved. Each keeps its place and what was typed, so that it can be put back.
  readonly removed: readonly CountryCode[];
  readonly slots: { readonly [key: string]: Slot };
};

export const keyOf = (question: string, country: CountryCode | null): string =>
  country === null ? question : `${question}.${country}`;

type Shown = { readonly question: Question; readonly country: CountryCode | null; readonly key: string };

const shownAs = (question: Question, country: CountryCode | null): Shown => ({
  question,
  country,
  key: keyOf(question.id, country),
});

export const keptCountries = (values: Values): readonly CountryCode[] =>
  values.countries.filter((country) => !values.removed.includes(country));

// Every question the form shows, in its order: each country's, then the rest, with the voluntary ones last.
export function shownQuestions(countries: readonly CountryCode[]): readonly Shown[] {
  return [
    ...countries.flatMap((country) => questionsIn("country").map((question) => shownAs(question, country))),
    ...[...questionsIn("work"), ...questionsIn("jobs")].map((question) => shownAs(question, null)),
    ...questionsIn("voluntary").map((question) => shownAs(question, "US")),
  ];
}

// The reply the controls hold, or null when the question is not answered.
export function replyOf(question: Question, slot: Slot): AnswerReply | null {
  if (slot.declined) return { state: "declined" };
  let values: readonly string[];
  if (question.kind === "one" || question.kind === "many") {
    values = question.options.filter((option) => slot.choice.includes(option));
  } else {
    const lines = question.kind === "list" ? slot.text.split("\n") : [slot.text];
    values = [...new Set(lines.map((line) => line.trim()).filter((line) => line !== ""))];
  }
  return values.length === 0 ? null : { state: "answered", values };
}

function slotOf(question: Question, reply: AnswerReply): Slot {
  if (reply.state === "declined") return { ...BLANK, declined: true };
  return question.kind === "one" || question.kind === "many"
    ? { ...BLANK, choice: reply.values }
    : { ...BLANK, text: reply.values.join("\n") };
}

// The countries with an answer about working there, by code.
export function countriesOf(entries: readonly AnswerEntry[]): readonly CountryCode[] {
  const inGroup = new Set<string>(questionsIn("country").map((question) => question.id));
  const found = entries.flatMap((entry) => (inGroup.has(entry.question) && entry.country !== null ? [entry.country] : []));
  return [...new Set(found)].sort();
}

export function toValues(entries: readonly AnswerEntry[]): Values {
  const slots: { [key: string]: Slot } = {};
  for (const entry of entries) {
    const question = QUESTIONS.find((item) => item.id === entry.question);
    if (question !== undefined) slots[keyOf(entry.question, entry.country)] = slotOf(question, entry.reply);
  }
  return { countries: countriesOf(entries), removed: [], slots };
}

const same = (a: AnswerReply | null, b: AnswerReply | null): boolean =>
  JSON.stringify(a === null ? null : [a.state, a.state === "answered" ? a.values : []]) ===
  JSON.stringify(b === null ? null : [b.state, b.state === "answered" ? b.values : []]);

// What a save would change. A loaded answer that is no longer shown, as for a removed country, is cleared.
export function changesOf(entries: readonly AnswerEntry[], values: Values): readonly AnswerChange[] {
  const loaded = new Map(entries.map((entry) => [keyOf(entry.question, entry.country), entry]));
  const changes: AnswerChange[] = [];
  for (const { question, country, key } of shownQuestions(keptCountries(values))) {
    const from = loaded.get(key)?.reply ?? null;
    loaded.delete(key);
    const to = replyOf(question, values.slots[key] ?? BLANK);
    if (!same(from, to)) changes.push({ question: question.id, country, from, to });
  }
  for (const { question, country, reply } of loaded.values()) {
    changes.push({ question, country, from: reply, to: null });
  }
  return changes;
}

export function countsOf(values: Values): { answered: number; declined: number; blank: number } {
  const counts = { answered: 0, declined: 0, blank: 0 };
  for (const { question, key } of shownQuestions(keptCountries(values))) {
    const reply = replyOf(question, values.slots[key] ?? BLANK);
    counts[reply === null ? "blank" : reply.state] += 1;
  }
  return counts;
}

export type AnswersForm = {
  // The answers as they were when the form opened.
  readonly loaded: readonly AnswerEntry[];
  readonly values: Values;
  readonly saving: boolean;
  readonly problem?: "changed" | "forbidden" | "failed" | "invalid";
  // What is stored may differ from what this form opened on: another save changed it, or a save got no answer that
  // says whether it was kept.
  readonly stale?: boolean;
  // A refused save: the question it names, if it names one, and the server's sentence.
  readonly error?: { readonly key: string | undefined; readonly sentence: string };
};

export type AnswersView =
  | { readonly step: "load" }
  | { readonly step: "load-failed"; readonly failure: "forbidden" | "not-found" | "failed" }
  | { readonly step: "saved"; readonly justSaved: boolean; readonly entries: readonly AnswerEntry[] }
  | { readonly step: "form"; readonly form: AnswersForm };

const START: AnswersView = { step: "load" };

let view: AnswersView = START;
const listeners = new Set<() => void>();
let running: AbortController | undefined;
// The form has closed or Retry was pressed, and the section has not yet taken the focus back.
let returning = false;
// The section is gone, unless it opens again before the next microtask.
let leaving = false;
let warning = false;

const warn = (event: BeforeUnloadEvent): void => { event.preventDefault(); };

export const hasChanges = (form: AnswersForm): boolean => changesOf(form.loaded, form.values).length > 0;

function show(next: AnswersView): void {
  // However the form is left, the page comes back to the answers section.
  if (view.step === "form" && next.step !== "form") returning = true;
  view = next;
  const needed = view.step === "form" && hasChanges(view.form);
  if (needed !== warning) {
    warning = needed;
    if (needed) window.addEventListener("beforeunload", warn);
    else window.removeEventListener("beforeunload", warn);
  }
  for (const listener of listeners) listener();
}

function begin(): AbortSignal {
  running?.abort();
  running = new AbortController();
  return running.signal;
}

async function load(): Promise<void> {
  const signal = begin();
  show({ step: "load" });
  const outcome = await getAnswers({ signal });
  if (signal.aborted) return;
  show(
    outcome.ok
      ? { step: "saved", justSaved: false, entries: outcome.value.answers }
      : { step: "load-failed", failure: outcome.failure },
  );
}

// `field: sentence`, where the field is a question, with its country if it has one.
function refusalOf(message: string): { key: string | undefined; sentence: string } {
  const match = /^([a-z_]+(?:\.[A-Z]{2})?): (.+)$/.exec(message);
  const field = match?.[1];
  const known = field !== undefined && QUESTIONS.some((item) => item.id === field.split(".")[0]);
  return { key: known ? field : undefined, sentence: match?.[2] ?? message };
}

async function save(): Promise<void> {
  if (view.step !== "form" || view.form.saving) return;
  const { loaded, values, stale } = view.form;
  // Without the last attempt's error.
  const current: AnswersForm = { loaded, values, saving: false, ...(stale ? { stale } : {}) };
  const changes = changesOf(loaded, values);
  if (changes.length === 0) {
    // Nothing to send. After a stale save the answers held here are old, so they are asked for again.
    if (stale) void load();
    else show({ step: "saved", justSaved: false, entries: loaded });
    return;
  }
  const signal = begin();
  show({ step: "form", form: { ...current, saving: true } });
  // The form takes no change while this runs, so the answer is about the values it shows.
  const outcome = await saveAnswers({ changes }, { signal });
  if (signal.aborted) return;
  if (outcome.ok) {
    show({ step: "saved", justSaved: true, entries: outcome.value.answers });
    return;
  }
  if (outcome.failure === "invalid") {
    show({ step: "form", form: { ...current, problem: "invalid", error: refusalOf(outcome.message) } });
    return;
  }
  const unsure = outcome.failure === "changed" || outcome.failure === "failed";
  show({ step: "form", form: { ...current, problem: outcome.failure, ...(unsure ? { stale: true } : {}) } });
}

export const answersDraft = {
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  get: (): AnswersView => view,
  editing: (): boolean => view.step === "form",
  // The section is shown.
  // A load that the form's own buttons started is not started again.
  open(): void {
    leaving = false;
    if (view.step === "load" && running?.signal.aborted !== false) void load();
  },
  // The section is gone. A form that was left is still there; anything else is asked for again.
  // React's StrictMode takes a new section away and puts it back at once, so this waits to see that it stays gone.
  leave(): void {
    if (view.step === "form") return;
    leaving = true;
    queueMicrotask(() => {
      if (!leaving) return;
      leaving = false;
      running?.abort();
      show(START);
      returning = false;
    });
  },
  // Another page sends you to this section: when it shows, the page brings it into view and focuses its button.
  showNext(): void { returning = true; },
  // Retry, or Load the saved answers.
  reload(): void {
    returning = true;
    void load();
  },
  edit(): void {
    if (view.step === "saved") {
      show({ step: "form", form: { loaded: view.entries, values: toValues(view.entries), saving: false } });
    }
  },
  cancel(): void {
    if (view.step !== "form") return;
    if (view.form.stale) {
      void load();
      return;
    }
    running?.abort();
    show({ step: "saved", justSaved: false, entries: view.form.loaded });
  },
  change(update: (values: Values) => Values): void {
    if (view.step !== "form" || view.form.saving) return;
    show({ step: "form", form: { ...view.form, values: update(view.form.values) } });
  },
  save(): void { void save(); },
  // Whether the section is to take the page back. `takeReturn` says so once.
  returning: (): boolean => returning,
  takeReturn(): boolean {
    const was = returning;
    returning = false;
    return was;
  },
  reset(): void {
    leaving = false;
    running?.abort();
    show(START);
    returning = false;
  },
};
