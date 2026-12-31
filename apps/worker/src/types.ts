// The worker's words, as its HTTP API uses them (docs/adr/0062-live-filling.md).

export type State = "opening" | "filling" | "pausing" | "paused" | "needs_you" | "filled" | "done" | "taken_over" | "ended";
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
export type Note =
  | "choice"
  | "file"
  | "question"
  | "not_in_profile"
  | "name_unclear"
  | "has_other_text"
  | "no_match"
  | "several_matches"
  | "no_result_in_time"
  | "school"
  | "school_several"
  | "not_needed";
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
  /** Null until the user takes over. It stays after the fill ends. */
  takeOver: { connected: boolean; sends: "none" | "sent" | "failed"; blocked: string | null } | null;
  /** True once the worker has finished the first read of the page. */
  formRead: boolean;
  /** Set while the person has shared control. Blocks stay on. */
  share: { connected: boolean } | null;
  /** Field keys the person changed or cleared during this fill. Never a typed value. */
  personEdits: string[];
}

/**
 * What goes into one field: a text, options to choose, a search, an exact search or the file. A search types `query`,
 * chooses the one result that passes `matches`, and when none passes or none comes in time types `retry` once. An exact
 * search types `query` and chooses the one result whose whole text is `name`.
 */
export type Value = { key: string } & (
  | { value: string; compare: Compare }
  | { choose: string[] }
  | { search: { query: string; retry: string | null; matches: string[][] } }
  | { exact: { query: string; name: string } }
  | { pick: { query: string; text: string } }
  | { file: { name: string; data: string } }
);

export interface Plan {
  formVersion: number;
  values: Value[];
  left: { key: string; note: Note }[];
  /** Read the form again after filling and wait for a review, rather than finish. */
  hold?: boolean;
}

/** The person's answers for a held finished form. A search pick names the query and the option text. */
export interface PersonPlan {
  formVersion: number;
  values: Value[];
}

/** What Show matches returns: the option texts, or why none came. */
export interface Matches {
  options: string[];
  reason: "no_match" | "no_result_in_time" | null;
}

export interface Frame {
  number: number;
  jpeg: Uint8Array;
}
