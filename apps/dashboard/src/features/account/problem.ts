// What went wrong on an account form, and the field it belongs to.
import type { AccountOutcome } from "../../api/client.ts";
import { FORBIDDEN_MESSAGE } from "../../components/LoadStatus.tsx";

export type FieldName = "email" | "code" | "password";

export type Problem = {
  // None for what no field is at fault for.
  readonly field: FieldName | undefined;
  readonly message: string;
};

const PROBLEMS = {
  "wrong-login": { field: "password", message: "The email or the password is wrong." },
  locked: { field: "email", message: "Too many failed tries. Wait 15 minutes." },
  "email-taken": { field: "email", message: "An account with this email exists. Log in instead." },
  "first-account-needed": { field: undefined, message: "The owner must create the first account." },
  "code-invalid": { field: "code", message: "This code does not work. Ask the owner for a new one." },
  forbidden: { field: undefined, message: FORBIDDEN_MESSAGE },
  failed: { field: undefined, message: "Something went wrong. Try again." },
} as const satisfies Record<string, Problem>;

export function problemOf(outcome: Exclude<AccountOutcome, { readonly ok: true }>): Problem {
  if (outcome.failure !== "invalid") return PROBLEMS[outcome.failure];
  // The server's words are `field: sentence`.
  const match = /^(email|password): (.+)$/.exec(outcome.message);
  return match === null
    ? { field: undefined, message: outcome.message }
    : { field: match[1] as FieldName, message: match[2] ?? outcome.message };
}
