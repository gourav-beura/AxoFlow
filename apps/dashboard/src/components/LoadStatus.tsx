import { createContext, useContext, useLayoutEffect } from "react";
import { Axolotl } from "./Axolotl.tsx";
import { ShinyText } from "./react-bits/ShinyText.tsx";
import { formatLoadedAt, type LoadState } from "./refresh.ts";

export const FORBIDDEN_MESSAGE =
  "This login or address is not allowed to use the dashboard.";

const LOADING_TEXT = "Loading jobs";
export const LOADING_PROFILE_TEXT = "Loading your profile";

// The status of a résumé being read. It is the one status that shines, because it can stay for minutes.
export const READING_TEXT = "Reading your résumé. This can take a minute or two.";

// The mascot beside a status that says something is running, as the prototype's thinking row has it.
function thinking(text: string | undefined): "recall" | "work" | undefined {
  if (text === LOADING_TEXT || text === LOADING_PROFILE_TEXT) return "recall";
  return text === READING_TEXT ? "work" : undefined;
}

// The shell's one polite status line. It stays in the page while its text changes, so a screen reader announces each
// change after moves inside the app. On a page opened by its address the first text arrives with the region itself. With no text it is empty and takes no space (see .status:empty in app.css).
export function StatusLine({ text }: { readonly text: string | undefined }) {
  const busy = thinking(text);
  return (
    <div className={busy === undefined ? undefined : "think"}>
      {busy === undefined ? null : <Axolotl state={busy} size={72} />}
      <p role="status" className="status small">
        {text === READING_TEXT ? <ShinyText text={text} /> : (text ?? "")}
      </p>
    </div>
  );
}

export function refreshText(loadedAt: number): string {
  return `Couldn't refresh, last updated at ${formatLoadedAt(loadedAt)}`;
}

// The status text for a page's load state: "Loading jobs" while the first load runs, and the refresh line after a
// failed refresh. Loaded data with no failed refresh has no status text.
export function loadStatusText<T, F extends string>(
  state: LoadState<T, F>,
): string | undefined {
  if (state.status === "loading") return LOADING_TEXT;
  if (state.status === "ready" && state.refreshFailed) return refreshText(state.loadedAt);
  return undefined;
}

// A page reports its status text to the shell, which owns the one status line. The report carries no route, so the
// shell drops it when the route changes and the new page reports its own.
type StatusReport = (text: string | undefined) => void;

export const PageStatusContext = createContext<StatusReport>(() => undefined);

export function usePageStatus(text: string | undefined): void {
  const report = useContext(PageStatusContext);
  useLayoutEffect(() => {
    report(text);
    return () => { report(undefined); };
  }, [text, report]);
}

// Retry takes the focus to the toolbar heading, which stays in the page while the data loads, so focus does not fall
// to the page body when the button goes.
export function focusPageHeading(): void {
  document.getElementById("view-heading")?.focus({ preventScroll: true });
}

// Whether a blur means the focus really left the element: it went to another control, or to nowhere from an element
// still in the page. A switch to another window blurs the element but leaves it the active one, and a removed element
// is detached, so neither counts.
export function focusLeft(event: {
  readonly target: EventTarget;
  readonly relatedTarget: EventTarget | null;
}): boolean {
  if (event.relatedTarget !== null) return true;
  return event.target instanceof Node && event.target.isConnected && document.activeElement !== event.target;
}

export function FailureMessage({
  message,
  onRetry,
}: {
  readonly message: string;
  readonly onRetry: () => void;
}) {
  return (
    <div role="alert" className="stack">
      <p>{message}</p>
      <div className="row wrap">
        <button
          type="button"
          className="btn ghost"
          onClick={() => {
            focusPageHeading();
            onRetry();
          }}
        >
          Retry
        </button>
      </div>
    </div>
  );
}
