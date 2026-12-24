// The Profile page's state. It lives as long as the tab, not as long as the page, so a visit to Jobs and back loses
// nothing that was typed. Nothing is written to browser storage.
import {
  getProfile,
  readResume,
  saveProfile,
  type ReadFailure,
} from "../../api/client.ts";
import type { ProfileResponse, ResumeReading } from "../../api/types.ts";
import {
  emptyForm,
  fieldError,
  isBlank,
  toDetails,
  toForm,
  type FieldError,
  type FormValues,
} from "./formValues.ts";
import { fileProblem, toBase64, type ChosenFile } from "./readFile.ts";

export type Form = {
  readonly values: FormValues;
  // The values as they were when the form opened, to tell whether anything would be lost.
  readonly opened: string;
  readonly baseVersion: number | null;
  readonly resumeId: string | null;
  readonly notices: ResumeReading["notices"];
  readonly saving: boolean;
  readonly problem?: "changed" | "forbidden" | "failed" | "invalid";
  readonly error?: FieldError;
  readonly message?: string;
};

export type View =
  | { readonly step: "load" }
  | { readonly step: "load-failed"; readonly failure: "forbidden" | "not-found" | "failed" }
  | { readonly step: "saved"; readonly justSaved: boolean }
  | { readonly step: "upload"; readonly problem?: string }
  | { readonly step: "reading"; readonly file: ChosenFile }
  | { readonly step: "read-failed"; readonly file: ChosenFile; readonly failure: ReadFailure }
  | { readonly step: "nothing-found"; readonly reading: ResumeReading }
  | { readonly step: "form"; readonly form: Form };

export type State = { readonly server: ProfileResponse | undefined; readonly view: View };

const START: State = { server: undefined, view: { step: "load" } };

let state = START;
const listeners = new Set<() => void>();
// The request that is running, if one is. A new one, or leaving, ends it.
let running: AbortController | undefined;
let warning = false;

const warn = (event: BeforeUnloadEvent): void => { event.preventDefault(); };

function unsaved(view: View): boolean {
  // A reading is unsaved as soon as it arrives: it was paid for.
  return view.step === "form" && (view.form.resumeId !== null || JSON.stringify(toDetails(view.form.values)) !== view.form.opened);
}

function set(next: State): void {
  state = next;
  const needed = unsaved(state.view);
  if (needed !== warning) {
    warning = needed;
    if (needed) window.addEventListener("beforeunload", warn);
    else window.removeEventListener("beforeunload", warn);
  }
  for (const listener of listeners) listener();
}

const show = (view: View): void => { set({ ...state, view }); };

function begin(): AbortSignal {
  running?.abort();
  running = new AbortController();
  return running.signal;
}

// Asked again after each await, where the answer may have changed.
const ended = (signal: AbortSignal): boolean => signal.aborted;

function form(values: FormValues, resumeId: string | null, notices: ResumeReading["notices"]): View {
  return {
    step: "form",
    form: {
      values,
      opened: JSON.stringify(toDetails(values)),
      baseVersion: state.server?.profile?.version ?? null,
      resumeId,
      notices,
      saving: false,
    },
  };
}

// Where Cancel leads: the saved profile when there is one, and the upload step when there is not.
const home = (): View => (state.server?.profile ? { step: "saved", justSaved: false } : { step: "upload" });

async function load(): Promise<void> {
  const signal = begin();
  show({ step: "load" });
  const outcome = await getProfile({ signal });
  if (ended(signal)) return;
  if (!outcome.ok) {
    show({ step: "load-failed", failure: outcome.failure });
    return;
  }
  set({
    server: outcome.value,
    view: outcome.value.profile ? { step: "saved", justSaved: false } : { step: "upload" },
  });
}

async function read(file: ChosenFile): Promise<void> {
  const problem = fileProblem(file);
  if (problem !== undefined) {
    show({ step: "upload", problem });
    return;
  }
  const signal = begin();
  show({ step: "reading", file });
  let contentBase64: string;
  try {
    contentBase64 = await toBase64(file);
  } catch {
    if (!ended(signal)) show({ step: "upload", problem: "This file could not be opened. Choose it again." });
    return;
  }
  if (ended(signal)) return;
  const outcome = await readResume({ fileName: file.name, contentBase64 }, { signal });
  if (ended(signal)) return;
  if (!outcome.ok) {
    show({ step: "read-failed", file, failure: outcome.failure });
    return;
  }
  const reading = outcome.value;
  show(
    isBlank(reading.details) && reading.notices.length === 0
      ? { step: "nothing-found", reading }
      : form(toForm(reading.details), reading.resumeId, reading.notices),
  );
}

async function save(): Promise<void> {
  if (state.view.step !== "form" || state.view.form.saving) return;
  const { values, opened, baseVersion, resumeId, notices } = state.view.form;
  // Without the last attempt's error.
  const current: Form = { values, opened, baseVersion, resumeId, notices, saving: false };
  const signal = begin();
  show({ step: "form", form: { ...current, saving: true } });
  const outcome = await saveProfile(
    { version: current.baseVersion, resumeId: current.resumeId, details: toDetails(current.values) },
    { signal },
  );
  // Typing may have gone on while the request ran, so the answer is applied to the form as it is now.
  const now = draft.get().view;
  if (ended(signal) || now.step !== "form") return;
  const latest = { ...now.form, saving: false };
  if (outcome.ok) {
    set({
      server: { profile: outcome.value, resumeReading: state.server?.resumeReading ?? "not_set_up" },
      view: { step: "saved", justSaved: true },
    });
    return;
  }
  if (outcome.failure !== "invalid") {
    show({ step: "form", form: { ...latest, problem: outcome.failure } });
    return;
  }
  const error = fieldError(outcome.message);
  show({
    step: "form",
    form: { ...latest, problem: "invalid", message: outcome.message, ...(error ? { error } : {}) },
  });
}

export const draft = {
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  get: (): State => state,
  // The page is shown. A form that was left is still there; anything else is asked for again.
  open(): void {
    if (state.view.step === "load") void load();
  },
  // The page is left. A request is cancelled, except a save, which finishes. Unsaved values stay.
  leave(): void {
    if (state.view.step === "form") return;
    running?.abort();
    set(START);
  },
  reload(): void { void load(); },
  choose(file: ChosenFile): void { void read(file); },
  cancelReading(): void {
    running?.abort();
    show({ step: "upload" });
  },
  byHand(): void { show(form(emptyForm(), null, [])); },
  // A reading that found nothing, taken to the form all the same, so that the file stays with the profile.
  useReading(reading: ResumeReading): void {
    show(form(toForm(reading.details), reading.resumeId, reading.notices));
  },
  upload(): void { show({ step: "upload" }); },
  edit(): void {
    const profile = state.server?.profile;
    if (profile) show(form(toForm(profile.details), null, []));
  },
  cancel(): void {
    running?.abort();
    show(home());
  },
  change(update: (values: FormValues) => FormValues): void {
    if (state.view.step !== "form") return;
    show({ step: "form", form: { ...state.view.form, values: update(state.view.form.values) } });
  },
  save(): void { void save(); },
  reset(): void {
    running?.abort();
    set(START);
  },
};
