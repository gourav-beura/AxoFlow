// The worker's words, as its HTTP API uses them (docs/adr/0062-live-filling.md).

export type State = "opening" | "filling" | "pausing" | "paused" | "needs_you" | "filled" | "done" | "ended";
export type Reason =
  | "captcha"
  | "check_blocked"
  | "unknown_page"
  | "stopped"
  | "job_changed"
  | "parked"
  | "time_limit"
  | "not_open"
  | "closed"
  | "browser_unavailable"
  | "browser_crashed";
export type EndReason = "stopped" | "job_changed" | "parked" | "time_limit" | "finished";
export type Action = "pause" | "continue" | "carry_on" | "stop" | "finish";
export type Kind = "text" | "email" | "tel" | "url" | "long_text" | "choice" | "file" | "other";
export type Status = "waiting" | "typing" | "filled" | "already_there" | "left_for_you" | "could_not_fill";
export type Note = "choice" | "file" | "question" | "not_in_profile" | "name_unclear" | "has_other_text";
export type Compare = "exact" | "digits";
export type Control = "input" | "textarea" | "select" | "radio" | "checkbox" | "combobox" | "file";

export interface Field {
  key: string;
  domId: string | null;
  label: string;
  kind: Kind;
  required: boolean;
  status: Status;
  note: Note | null;
  control: Control;
  /** The texts of the options, read from the page. A menu that searches as you type has none. */
  options: string[];
  maxLength: number | null;
  multiple: boolean;
  /** False when a file box takes no PDF. */
  acceptsPdf: boolean;
}

export interface Report {
  id: string;
  state: State;
  reason: Reason | null;
  formVersion: number;
  fields: Field[];
}

/** What goes into one field: a text, options to choose, a search, or the file. */
export type Value = { key: string } & (
  | { value: string; compare: Compare }
  | { choose: string[] }
  | { search: { query: string; matches: string[][] } }
  | { file: { name: string; data: string } }
);

export interface Plan {
  formVersion: number;
  values: Value[];
  left: { key: string; note: Note }[];
  /** Read the form again after filling and wait for a review, rather than finish. */
  hold?: boolean;
}

export interface Frame {
  number: number;
  jpeg: Uint8Array;
}
