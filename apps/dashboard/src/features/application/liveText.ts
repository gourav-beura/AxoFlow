// What the Live tab says about a fill, from what the API answered (docs/adr/0062-live-filling.md).
import type { FillField, FillSession, FillState } from "../../api/types.ts";
import { ordinal } from "../../components/fills.ts";
import { STEPS } from "../../components/fillSteps.ts";

export type Press = "fill" | "pause" | "continue" | "carry_on" | "stop";

type Reason = NonNullable<FillSession["reason"]>;
type Note = NonNullable<FillField["note"]>;

const STATES: { readonly [state in FillState]: string } = {
  waiting: "Waiting",
  opening: "Opening the form",
  filling: "Filling the form",
  pausing: "Pausing after this field",
  paused: "Paused",
  needs_you: "Needs you",
  done: "Filled",
  taken_over: "You took over this form",
  ended: "Stopped filling",
};

// The state line. `position` is the place in the waiting list, when it is known.
export function stateText(
  { state, step, round, verdict }: Pick<FillSession, "state" | "step" | "round" | "verdict">,
  position: number | null,
): string {
  if ((state === "filling" || state === "opening") && step !== null) {
    return `${STEPS[step] ?? STATES[state]}, round ${String(round)} of 2`;
  }
  if (state === "done" && verdict !== null) {
    if (verdict === "complete") return "The form is complete";
    return verdict === "approved" ? "Filled and approved" : "Needs you";
  }
  return state === "waiting" && position !== null ? `${STATES[state]}, ${ordinal(position)} in line` : STATES[state];
}

// What the line says between a press and the answer to it.
export function pressedText(press: Press, reason: FillSession["reason"]): string {
  if (press === "pause") return "Pausing after this field";
  if (press === "continue") return "Continuing";
  if (press === "stop") return "Stopping";
  if (press === "fill") return "Starting";
  return reason === "unknown_page" ? "Reading the page again" : "Carrying on";
}

export type PrimaryButton = { readonly press: Press; readonly label: string };

// The button beside Stop, for the states that have one. `again` says whether the job can still be filled.
export function primaryButton(session: FillSession, again: boolean): PrimaryButton | undefined {
  if (session.state === "filling") {
    // Only typing can pause: a reading or a check runs on.
    return session.step === null || session.step === "filling" ? { press: "pause", label: "Pause" } : undefined;
  }
  if (session.state === "paused") return { press: "continue", label: "Continue" };
  if (session.state === "needs_you") {
    return { press: "carry_on", label: session.reason === "unknown_page" ? "Read it again" : "Carry on anyway" };
  }
  return (session.state === "done" || session.state === "ended") && again
    ? { press: "fill", label: "Fill again" }
    : undefined;
}

// The second sentence of a note while the browser is held, so that you can take the form over.
export const HELD_NEEDS: { readonly [reason: string]: string | undefined } = {
  captcha: "AxoFlow never does that for you. Submit it myself and do the check yourself, or carry on if you see no check.",
  unknown_page: "Look at the page below. Submit it myself to finish it yourself, or try reading it again.",
};

// The bold sentence and the rest of the note shown while a fill needs you.
export const NEEDS: { readonly [reason: string]: readonly [string, string] | undefined } = {
  captcha: [
    "This page wants to check that you are human.",
    "AxoFlow never does that for you. Apply in your own browser, or carry on if you see no check.",
  ],
  check_blocked: [
    "This page can't be finished here.",
    "It needs a check that this browser doesn't load. Apply in your own browser.",
  ],
  unknown_page: [
    "This isn't a form AxoFlow knows.",
    "Look at the page below. Apply in your own browser, or try reading it again.",
  ],
};

const ENDED: { readonly [reason in Reason]?: string } = {
  stopped: "You stopped this one.",
  job_changed: "You took the job back, so filling stopped.",
  parked: "It waited for you and was closed.",
  time_limit: "It took more than 20 minutes and was closed.",
  restarted: "The server restarted, so the page was lost.",
  not_open: "The form's page did not load.",
  closed: "The posting has closed.",
  browser_unavailable: "The browser could not start.",
  browser_crashed: "The browser stopped during the fill.",
};

export const endedText = (reason: FillSession["reason"]): string =>
  (reason === null ? undefined : ENDED[reason]) ?? "Filling ended.";

export const refusesBrowsers = (reason: FillSession["reason"]): boolean =>
  reason === "not_open" || reason === "browser_unavailable";

const inForm = (field: FillField): boolean => field.status === "filled" || field.status === "already_there";

// A follow-up box that does not apply is in neither count: it is not asked for.
const asked = (field: FillField): boolean => field.note !== "not_needed";

export const filledCount = (fields: readonly FillField[]): string =>
  `${String(fields.filter((field) => asked(field) && inForm(field)).length)} of ${String(fields.filter(asked).length)} filled`;

const PROBLEMS: { readonly [problem in NonNullable<FillSession["problem"]>]: string } = {
  no_key: "The form wasn't checked, because this server has no Claude key.",
  limit_reached: "The form wasn't checked, because today's writing limit is reached.",
  model_failed: "The form wasn't checked, because Claude didn't answer.",
  too_many_fields: "The form has more fields than AxoFlow reads.",
  keeps_changing: "The form kept showing new fields, so AxoFlow stopped.",
};

// A filled field that failed the check is left for you too, with its reason.
const failed = (field: FillField): boolean => inForm(field) && field.reason !== null;

// The fields left for you: not in the form, or filled but failed the check.
export function leftCount(fields: readonly FillField[]): number {
  return fields.filter((field) => asked(field) && (!inForm(field) || failed(field))).length;
}

export function doneText({ fields, verdict, problem }: Pick<FillSession, "fields" | "verdict" | "problem">): string {
  const left = leftCount(fields);
  const failing = fields.filter(failed).length;
  return [
    verdict === "complete" ? "The form is complete." : verdict === "approved" ? "Every filled field was checked and approved." : undefined,
    problem === null ? undefined : PROBLEMS[problem],
    failing === 0
      ? undefined
      : `${String(failing)} filled ${failing === 1 ? "field did" : "fields did"} not pass the check.`,
    "Nothing was sent.",
    left === 0 ? undefined : `${String(left)} ${left === 1 ? "field is" : "fields are"} left for you.`,
  ].filter((sentence) => sentence !== undefined).join(" ");
}

const SOURCES: { readonly [source in NonNullable<FillField["source"]>]: string } = {
  profile: "Your profile",
  saved_answer: "Your saved answer",
  write: "Written by Claude",
  resume: "Your résumé",
  rule: "AxoFlow's rule",
  you: "For you to answer",
};

// Where a field's answer comes from, and in which round. Nothing before the form has been read.
export function sourceText({ source, round, status }: FillField): string | undefined {
  if (source === null) return undefined;
  const words = source === "you" && (status === "filled" || status === "already_there")
    ? "You answered"
    : SOURCES[source];
  return round === null ? words : `${words}, round ${String(round)}`;
}

// The fields that keep a finished form from being approved come first. The others keep the page's order.
export const failedFirst = (fields: readonly FillField[]): readonly FillField[] => [
  ...fields.filter((field) => field.reason !== null),
  ...fields.filter((field) => field.reason === null),
];

// The notes whose reason the API sends as a sentence of its own, under the field: the state then says only that it is
// left. Without that sentence (before the check, in a second round, or when the fill ends without a check), the state
// says the reason itself.
type Reasoned = "no_match" | "several_matches" | "no_result_in_time" | "school" | "school_several";
const reasoned = (note: Note): note is Reasoned =>
  ["no_match", "several_matches", "no_result_in_time", "school", "school_several"].includes(note);

const REASONS: { readonly [note in Reasoned]: string } = {
  no_match: "no search result is your city, region and country",
  several_matches: "more than one search result is your city, region and country",
  no_result_in_time: "the search gave no result in time",
  school: "no school in the list has exactly your school's name",
  school_several: "more than one school in the list has exactly your school's name",
};

const NOTES: { readonly [note in Exclude<Note, Reasoned>]: string } = {
  choice: "a menu or a choice",
  file: "a file",
  question: "a question for you",
  not_in_profile: "not in your profile",
  name_unclear: "your name isn't two words",
  has_other_text: "the box has other text",
  not_needed: "not needed",
};

// `over` says that the fill is done or ended: a status from its last report then no longer goes on.
export function fieldText({ status, note, reason }: FillField, over: boolean): string {
  if (status === "filled") return "Filled";
  if (status === "already_there") return "Already there";
  if (status === "could_not_fill") return "Couldn't fill";
  if (over && (status === "typing" || status === "waiting")) return "Not filled";
  if (status === "typing") return "Typing";
  if (status === "waiting") return "Waiting";
  if (note === "not_needed") return "Not needed";
  if (note === null) return "Left for you";
  if (reasoned(note)) return reason === null ? `Left for you: ${REASONS[note]}` : "Left for you";
  return `Left for you: ${NOTES[note]}`;
}
