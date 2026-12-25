import { sendReport } from "../api/client.ts";
import type { ErrorName, ReportFrame } from "../api/types.ts";
import { pageName } from "./pageName.ts";

// Reports the errors nothing caught, as their kind and place only: the error's kind, the page, and each script's file
// name, line and position. A message is never read into a report, since it can hold what a person typed.

// The most reports one page load sends.
const MAX_REPORTS = 20;
const MAX_FRAMES = 10;
const MAX_PLACE = 10_000_000;

const NAMES: readonly ErrorName[] = [
  "Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError", "EvalError", "AggregateError",
  "DOMException",
];

const SCRIPT = /^[A-Za-z0-9_.-]{1,80}\.m?js$/;
// The end of a stack line, in Chrome's form (`at f (url:1:2)`) and Safari's and Firefox's (`f@url:1:2`).
const PLACE = /([a-z][a-z0-9+.-]*:\/\/[^\s()]+):(\d+):(\d+)\)?\s*$/i;

// An error's own getters can throw, so each read is on its own.
function textOf(read: () => unknown): string {
  try {
    const value = read();
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

// The places a stack names, the throwing one first: those of our own scripts, and whether it names any other.
function placesOf(stack: string, origin: string): { readonly frames: readonly ReportFrame[]; readonly foreign: boolean } {
  const frames: ReportFrame[] = [];
  let ours = false;
  let others = false;
  for (const text of stack.split("\n")) {
    if (!/^\s*at\s|@/.test(text)) continue;
    const found = PLACE.exec(text);
    if (found === null) continue;
    const [, address = "", line, position] = found;
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      continue;
    }
    if (url.origin !== origin) {
      others = true;
      continue;
    }
    ours = true;
    const file = url.pathname.slice(url.pathname.lastIndexOf("/") + 1);
    const frame = { file, line: Number(line), position: Number(position) };
    const placed = [frame.line, frame.position].every((number) => number >= 1 && number <= MAX_PLACE);
    if (SCRIPT.test(file) && placed && frames.length < MAX_FRAMES) frames.push(frame);
  }
  return { frames, foreign: others && !ours };
}

// Chrome starts a stack with `Name: message`. It is taken off before the places are read, so that an address inside a
// message is never read as a place.
function withoutHead(stack: string, message: string): string {
  if (message === "") return stack;
  const head = `: ${message}`;
  const at = stack.indexOf(head);
  return at < 0 || stack.slice(0, at).includes("\n") ? stack : stack.slice(at + head.length);
}

// What is sent of a thrown value, or undefined when it is not sent: an aborted request, or an error that only code of
// another origin, such as a browser extension, is in.
function errorOf(value: unknown, origin: string): { name: ErrorName; frames: readonly ReportFrame[] } | undefined {
  let isError = false;
  try {
    isError = value instanceof Error;
  } catch {
    // Something that cannot even be asked is not an Error.
  }
  const thrown = value as { readonly name?: unknown; readonly message?: unknown; readonly stack?: unknown };
  const name = typeof value === "object" && value !== null ? textOf(() => thrown.name) : "";
  if (name === "AbortError") return undefined;
  if (!isError) return { name: "Other", frames: [] };
  const stack = withoutHead(textOf(() => thrown.stack), textOf(() => thrown.message));
  const { frames, foreign } = placesOf(stack, origin);
  if (foreign) return undefined;
  return { name: NAMES.find((known) => known === name) ?? "Other", frames };
}

// Listens for what nothing caught. It never calls preventDefault, so the console shows what it did before. `base` is the
// site's base path. Returns what stops listening.
export function startErrorReports(target: Window, base: string): () => void {
  const sent = new Set<string>();

  const report = (value: unknown): void => {
    try {
      if (sent.size >= MAX_REPORTS) return;
      const error = errorOf(value, target.location.origin);
      if (error === undefined) return;
      const first = error.frames[0];
      const key = `${error.name} ${first === undefined ? "" : [first.file, first.line, first.position].join(":")}`;
      if (sent.has(key)) return;
      const root = base.replace(/\/+$/, "");
      const path = target.location.pathname;
      const page = pageName(path.startsWith(root) ? path.slice(root.length) : path);
      if (sendReport({ kind: "error", page, name: error.name, frames: error.frames })) sent.add(key);
    } catch {
      // Reporting an error never raises one.
    }
  };

  // `Script error.` and the ResizeObserver notice have no error object, and are not sent.
  const onError = (event: ErrorEvent): void => {
    if (event.error !== undefined && event.error !== null) report(event.error);
  };
  const onRejection = (event: PromiseRejectionEvent): void => { report(event.reason); };

  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  return () => {
    target.removeEventListener("error", onError);
    target.removeEventListener("unhandledrejection", onRejection);
  };
}
