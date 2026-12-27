// The worker's words, as its HTTP API uses them (docs/adr/0062-live-filling.md).

export type State = "opening" | "filling" | "pausing" | "paused" | "needs_you" | "done" | "ended";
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
export type Action = "pause" | "continue" | "carry_on" | "stop";
export type Kind = "text" | "email" | "tel" | "url" | "long_text" | "choice" | "file" | "other";
export type Status = "waiting" | "typing" | "filled" | "already_there" | "left_for_you" | "could_not_fill";
export type Note = "choice" | "file" | "question" | "not_in_profile" | "name_unclear" | "has_other_text";
export type Compare = "exact" | "digits";

export interface Field {
  key: string;
  domId: string | null;
  label: string;
  kind: Kind;
  required: boolean;
  status: Status;
  note: Note | null;
}

export interface Report {
  id: string;
  state: State;
  reason: Reason | null;
  formVersion: number;
  fields: Field[];
}

export interface Value {
  key: string;
  value: string;
  compare: Compare;
}

export interface Plan {
  formVersion: number;
  values: Value[];
  left: { key: string; note: Note }[];
}

export interface Frame {
  number: number;
  jpeg: Uint8Array;
}
