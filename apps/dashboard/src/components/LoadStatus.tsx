import { createContext, useContext, useLayoutEffect } from "react";
import { formatLoadedAt, type LoadState } from "./refresh.ts";

export const FORBIDDEN_MESSAGE =
  "This login or address is not allowed to use the dashboard.";

const LOADING_TEXT = "Loading jobs";

// The shell's one polite status line. It is in the page from the first render and stays there while its text changes,
// so a screen reader announces each change. With no text it is empty and takes no space (see .status:empty in app.css).
export function StatusLine({ text }: { readonly text: string | undefined }) {
  return (
    <p role="status" className="status small">
      {text ?? ""}
    </p>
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
