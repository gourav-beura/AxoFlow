import { useEffect, useRef, useState, type SyntheticEvent, type HTMLInputTypeAttribute } from "react";
import { logIn, resetPassword, signUp, type AccountOutcome } from "../../api/client.ts";
import type { Session } from "../../api/types.ts";
import { Axolotl } from "../../components/Axolotl.tsx";
import { SpotlightCard } from "../../components/react-bits/SpotlightCard.tsx";
import { problemOf, type FieldName, type Problem } from "./problem.ts";

type Mode = "log-in" | "sign-up" | "reset";

const MODES: { readonly [mode in Mode]: { readonly title: string; readonly submit: string; readonly busy: string } } = {
  "log-in": { title: "Log in", submit: "Log in", busy: "Logging in" },
  "sign-up": { title: "Create an account", submit: "Create account", busy: "Creating your account" },
  reset: { title: "Use a reset code", submit: "Set new password", busy: "Setting your password" },
};

const MISSING: { readonly [field in FieldName]: string } = {
  email: "Enter your email.",
  code: "Enter the code.",
  password: "Enter a password.",
};

type Values = { readonly [field in FieldName]: string };

function send(mode: Mode, values: Values, signal: AbortSignal): Promise<AccountOutcome> {
  const { email, code, password } = values;
  if (mode === "reset") return resetPassword({ email, code, password }, { signal });
  return (mode === "sign-up" ? signUp : logIn)({ email, password }, { signal });
}

function Field({
  name,
  label,
  type,
  autoComplete,
  value,
  hint,
  problem,
  busy,
  onChange,
}: {
  readonly name: FieldName;
  readonly label: string;
  readonly type: HTMLInputTypeAttribute;
  readonly autoComplete: string;
  readonly value: string;
  readonly hint?: string;
  readonly problem: (Problem & { readonly attempt: number }) | undefined;
  readonly busy: boolean;
  readonly onChange: (value: string) => void;
}) {
  const id = `account-${name}`;
  const wrong = problem?.field === name ? problem : undefined;
  const described = [hint === undefined ? "" : `${id}-hint`, wrong === undefined ? "" : `${id}-error`].join(" ").trim();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        name={name}
        className="inp"
        type={type}
        autoComplete={autoComplete}
        autoCapitalize="none"
        spellCheck={false}
        value={value}
        readOnly={busy}
        aria-invalid={wrong === undefined ? undefined : true}
        aria-describedby={described === "" ? undefined : described}
        onChange={(event) => { onChange(event.target.value); }}
      />
      {hint === undefined ? null : <p id={`${id}-hint`} className="small">{hint}</p>}
      {wrong === undefined ? null : (
        <p key={wrong.attempt} id={`${id}-error`} role="alert" className="bad again">{wrong.message}</p>
      )}
    </div>
  );
}

// The screen of a browser with no session: one card, with one of the three forms on it.
export function AccountScreen({
  ended,
  onSignedIn,
}: {
  readonly ended: boolean;
  readonly onSignedIn: (session: Session) => void;
}) {
  const [mode, setMode] = useState<Mode>("log-in");
  const [values, setValues] = useState<Values>({ email: "", code: "", password: "" });
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  // Counted, so that the same problem twice is said twice and takes the focus again.
  const [problem, setProblem] = useState<(Problem & { readonly attempt: number }) | undefined>(undefined);
  const attempts = useRef(0);
  const running = useRef<AbortController | undefined>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  const { title, submit, busy: busyText } = MODES[mode];

  useEffect(() => () => { running.current?.abort(); }, []);

  useEffect(() => {
    document.title = `${title} · AxoFlow`;
    heading.current?.focus();
  }, [title]);

  // The focus goes to the field at fault, or to the message when no field is.
  useEffect(() => {
    if (problem === undefined) return;
    if (problem.field === undefined) alert.current?.focus();
    else document.getElementById(`account-${problem.field}`)?.focus();
  }, [problem]);

  const refuse = (next: Problem): void => {
    attempts.current += 1;
    setProblem({ ...next, attempt: attempts.current });
  };

  const change = (field: FieldName) => (value: string): void => {
    setValues((now) => ({ ...now, [field]: value }));
  };

  const open = (next: Mode): void => {
    if (busy) return;
    setMode(next);
    setValues((now) => ({ email: now.email, code: "", password: "" }));
    setShown(false);
    setProblem(undefined);
  };

  const enter = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    const needed: readonly FieldName[] = mode === "reset" ? ["email", "code", "password"] : ["email", "password"];
    // A password is sent as typed; an email or a code of spaces only is none.
    const missing = needed.find((field) => (field === "password" ? values[field] : values[field].trim()) === "");
    if (missing !== undefined) {
      refuse({ field: missing, message: MISSING[missing] });
      return;
    }
    setProblem(undefined);
    setBusy(true);
    running.current = new AbortController();
    const { signal } = running.current;
    const outcome = await send(mode, values, signal);
    if (signal.aborted) return;
    setBusy(false);
    if (outcome.ok) onSignedIn(outcome.value);
    else refuse(problemOf(outcome));
  };

  const link = (next: Mode, label: string) => (
    <button type="button" className="btn ghost" aria-disabled={busy} onClick={() => { open(next); }}>{label}</button>
  );

  return (
    <main className="account">
      <div className="account-column">
        <Axolotl state={busy ? "work" : "idle"} size={88} />
        <p className="account-name">AxoFlow</p>
        <SpotlightCard className="card cardp stack account-card" aria-labelledby="account-title">
          <h1
            id="account-title"
            className="ttl"
            tabIndex={-1}
            ref={heading}
            aria-describedby={ended ? "account-ended" : undefined}
          >
            {title}
          </h1>
          {ended ? (
            <p id="account-ended" className="small">
              Your session ended. Log in to the same account to keep your unsaved changes.
            </p>
          ) : null}
          {mode === "reset" ? (
            <p className="small">Ask the owner for a code. It works once, for 1 hour.</p>
          ) : null}
          {problem !== undefined && problem.field === undefined ? (
            <p key={problem.attempt} ref={alert} tabIndex={-1} role="alert" className="bad again">{problem.message}</p>
          ) : null}
          <form key={mode} className="stack again" noValidate onSubmit={(event) => { void enter(event); }}>
            <Field
              name="email"
              label="Email"
              type="email"
              autoComplete="username"
              value={values.email}
              problem={problem}
              busy={busy}
              onChange={change("email")}
            />
            {mode === "reset" ? (
              <Field
                name="code"
                label="Reset code"
                type="text"
                autoComplete="one-time-code"
                value={values.code}
                problem={problem}
                busy={busy}
                onChange={change("code")}
              />
            ) : null}
            <Field
              name="password"
              label={mode === "reset" ? "New password" : "Password"}
              type={shown ? "text" : "password"}
              autoComplete={mode === "log-in" ? "current-password" : "new-password"}
              value={values.password}
              {...(mode === "log-in" ? {} : { hint: "At least 15 characters. Any characters will do." })}
              problem={problem}
              busy={busy}
              onChange={change("password")}
            />
            <div className="row wrap">
              <button type="submit" className="btn pri" aria-disabled={busy}>{submit}</button>
              <button type="button" className="btn sec" onClick={() => { setShown((now) => !now); }}>
                {shown ? "Hide password" : "Show password"}
              </button>
            </div>
          </form>
          <p role="status" className="small account-status">{busy ? busyText : ""}</p>
          <div className="row wrap">
            {mode === "log-in" ? (
              <>
                {link("sign-up", "Create an account")}
                {link("reset", "Use a reset code")}
              </>
            ) : link("log-in", "Back to log in")}
          </div>
        </SpotlightCard>
      </div>
    </main>
  );
}
