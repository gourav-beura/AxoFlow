// What the Live tab says about a fill, from what the API answered (docs/adr/0062-live-filling.md).
import type { FillField, FillSession, FillState } from "../../api/types.ts";
import { ordinal } from "../../components/fills.ts";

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
  done: "Contact details in",
  ended: "Stopped filling",
};

// The state line. `position` is the place in the waiting list, when it is known.
export function stateText(state: FillState, position: number | null): string {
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
  if (session.state === "filling") return { press: "pause", label: "Pause" };
  if (session.state === "paused") return { press: "continue", label: "Continue" };
  if (session.state === "needs_you") {
    return { press: "carry_on", label: session.reason === "unknown_page" ? "Read it again" : "Carry on anyway" };
  }
  return (session.state === "done" || session.state === "ended") && again
    ? { press: "fill", label: "Fill again" }
    : undefined;
}

// The bold sentence and the rest of the note shown while a fill needs you.
export const NEEDS: { readonly [reason: string]: readonly [string, string] | undefined } = {
  captcha: [
    "This page wants to check that you are human.",
    "AxoFlow never does that for you, and you can't do it here yet. Apply in your own browser, or carry on if you see no check.",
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

export const filledCount = (fields: readonly FillField[]): string =>
  `${String(fields.filter(inForm).length)} of ${String(fields.length)} filled`;

export function doneText(fields: readonly FillField[]): string {
  const left = fields.filter((field) => !inForm(field)).length;
  const fieldsLeft = left === 0 ? "" : ` ${String(left)} ${left === 1 ? "field is" : "fields are"} left for you.`;
  return `Your contact details are in. Nothing was sent.${fieldsLeft}`;
}

const NOTES: { readonly [note in Note]: string } = {
  choice: "a menu or a choice",
  file: "a file",
  question: "a question for you",
  not_in_profile: "not in your profile",
  name_unclear: "your name isn't two words",
  has_other_text: "the box has other text",
};

// `over` says that the fill is done or ended: a status from its last report then no longer goes on.
export function fieldText({ status, note }: FillField, over: boolean): string {
  if (status === "filled") return "Filled";
  if (status === "already_there") return "Already there";
  if (status === "could_not_fill") return "Couldn't fill";
  if (over && (status === "typing" || status === "waiting")) return "Not filled";
  if (status === "typing") return "Typing";
  if (status === "waiting") return "Waiting";
  return note === null ? "Left for you" : `Left for you: ${NOTES[note]}`;
}
