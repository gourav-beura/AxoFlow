// The Profile page's state. It lives as long as the tab, not as long as the page, so a visit to Jobs and back loses
// nothing that was typed. Nothing is written to browser storage.
import {
  getProfile,
  readResume,
  saveProfile,
  SAVE_TIMEOUT_MS,
  type ReadFailure,
} from "../../api/client.ts";
import type { ProfileResponse, ResumeReading } from "../../api/types.ts";
import {
  emptyForm,
  entryGone,
  fieldError,
  isBlank,
  tieToEntry,
  toDetails,
  toForm,
  type FieldError,
  type FormValues,
} from "./formValues.ts";
import { fileProblem, MAX_NAME_PROBLEM, NOT_PDF_PROBLEM, startsAsPdf, toBase64, type ChosenFile } from "./readFile.ts";

export type Form = {
  readonly values: FormValues;
  // The values as they were when the form opened, to tell whether anything would be lost.
  readonly opened: string;
  readonly baseVersion: number | null;
  readonly resumeId: string | null;
  // The file the person just chose, to preview it while the details are checked. It goes nowhere from here.
  readonly file?: ChosenFile;
  readonly notices: ResumeReading["notices"];
  readonly saving: boolean;
  readonly problem?: "changed" | "file-gone" | "forbidden" | "failed" | "invalid";
  // Another save replaced the profile this form opened on, so the one held here is out of date.
  readonly stale?: boolean;
  readonly error?: FieldError;
  readonly message?: string;
};

export type View =
  | { readonly step: "load" }
  | { readonly step: "load-failed"; readonly failure: "forbidden" | "not-found" | "failed" }
  | { readonly step: "saved"; readonly justSaved: boolean }
  | { readonly step: "upload"; readonly problem?: string; readonly attempt?: number }
  | { readonly step: "reading"; readonly file: ChosenFile }
  | { readonly step: "read-failed"; readonly file: ChosenFile; readonly failure: ReadFailure }
  | { readonly step: "nothing-found"; readonly reading: ResumeReading; readonly file: ChosenFile }
  | { readonly step: "form"; readonly form: Form };

export type State = { readonly server: ProfileResponse | undefined; readonly view: View };

const START: State = { server: undefined, view: { step: "load" } };

let state = START;
const listeners = new Set<() => void>();
// The request that is running, if one is. A new one, or leaving, ends it.
let running: AbortController | undefined;
let warning = false;
// Counts refused files, so that the same problem twice is said twice.
let attempts = 0;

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

function refuseFile(file: ChosenFile, problem: string): void {
  attempts += 1;
  // A name that is itself the problem is too long to repeat.
  const said = problem === MAX_NAME_PROBLEM ? problem : `${file.name}: ${problem}`;
  show({ step: "upload", problem: said, attempt: attempts });
}

function begin(): AbortSignal {
  running?.abort();
  running = new AbortController();
  return running.signal;
}

// Asked again after each await, where the answer may have changed.
const ended = (signal: AbortSignal): boolean => signal.aborted;

function form(
  values: FormValues,
  resumeId: string | null,
  notices: ResumeReading["notices"],
  file?: ChosenFile,
): View {
  return {
    step: "form",
    form: {
      values,
      opened: JSON.stringify(toDetails(values)),
      baseVersion: state.server?.profile?.version ?? null,
      resumeId,
      ...(file ? { file } : {}),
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
    refuseFile(file, problem);
    return;
  }
  const signal = begin();
  show({ step: "reading", file });
  let contentBase64: string;
  try {
    const isPdf = await startsAsPdf(file);
    if (ended(signal)) return;
    if (!isPdf) {
      refuseFile(file, NOT_PDF_PROBLEM);
      return;
    }
    contentBase64 = await toBase64(file);
  } catch {
    if (!ended(signal)) refuseFile(file, "This file could not be opened. Choose it again.");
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
      ? { step: "nothing-found", reading, file }
      : form(toForm(reading.details), reading.resumeId, reading.notices, file),
  );
}

// A stale answer, made into what the page can offer. The same version means that a later upload removed the file this
// form was read from: the form lets go of the file, keeps what was typed and can be saved.
async function changed(form: Form, signal: AbortSignal): Promise<Form> {
  const stale: Form = { ...form, problem: "changed", stale: true };
  if (form.resumeId === null) return stale;
  const fresh = await getProfile({ signal: AbortSignal.any([signal, AbortSignal.timeout(SAVE_TIMEOUT_MS)]) });
  if (ended(signal) || !fresh.ok || (fresh.value.profile?.version ?? null) !== form.baseVersion) return stale;
  set({ ...state, server: fresh.value });
  // Nothing typed is saved yet, so leaving the tab still asks.
  return { ...form, problem: "file-gone", resumeId: null, opened: "" };
}

async function save(): Promise<void> {
  if (state.view.step !== "form" || state.view.form.saving) return;
  const { values, opened, baseVersion, resumeId, file, notices, stale } = state.view.form;
  // Without the last attempt's error.
  const current: Form = {
    values,
    opened,
    baseVersion,
    resumeId,
    notices,
    saving: false,
    ...(file ? { file } : {}),
    ...(stale ? { stale } : {}),
  };
  const signal = begin();
  show({ step: "form", form: { ...current, saving: true } });
  // The form takes no change while this runs, so the answer is about the values it shows.
  const outcome = await saveProfile(
    { version: current.baseVersion, resumeId: current.resumeId, details: toDetails(current.values) },
    { signal },
  );
  if (ended(signal)) return;
  if (outcome.ok) {
    set({
      server: { profile: outcome.value, resumeReading: state.server?.resumeReading ?? "not_set_up" },
      view: { step: "saved", justSaved: true },
    });
    return;
  }
  if (outcome.failure === "changed") {
    const next = await changed(current, signal);
    if (!ended(signal)) show({ step: "form", form: next });
    return;
  }
  if (outcome.failure !== "invalid") {
    show({ step: "form", form: { ...current, problem: outcome.failure } });
    return;
  }
  const found = fieldError(outcome.message);
  const error = found ? tieToEntry(found, current.values) : undefined;
  show({
    step: "form",
    form: { ...current, problem: "invalid", message: outcome.message, ...(error ? { error } : {}) },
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
  useReading(reading: ResumeReading, file: ChosenFile): void {
    show(form(toForm(reading.details), reading.resumeId, reading.notices, file));
  },
  upload(): void { show({ step: "upload" }); },
  edit(): void {
    const profile = state.server?.profile;
    if (profile) show(form(toForm(profile.details), null, []));
  },
  cancel(): void {
    // After a stale save the profile held here is old, so it is asked for again.
    if (state.view.step === "form" && state.view.form.stale) {
      void load();
      return;
    }
    running?.abort();
    show(home());
  },
  change(update: (values: FormValues) => FormValues): void {
    if (state.view.step !== "form" || state.view.form.saving) return;
    const { error, message, problem, ...rest } = state.view.form;
    const values = update(rest.values);
    // A refused entry that is removed takes its message with it.
    const form: Form = entryGone(error, values)
      ? { ...rest, values }
      : {
          ...rest,
          values,
          ...(error ? { error } : {}),
          ...(message === undefined ? {} : { message }),
          ...(problem === undefined ? {} : { problem }),
        };
    show({ step: "form", form });
  },
  save(): void { void save(); },
  // "Profile saved" has been said, so it is not said again when something else gives the page back.
  settle(): void {
    if (state.view.step === "saved" && state.view.justSaved) show({ step: "saved", justSaved: false });
  },
  reset(): void {
    running?.abort();
    set(START);
  },
};
