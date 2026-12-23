import { formatLoadedAt } from "./refresh.ts";

export const FORBIDDEN_MESSAGE =
  "This login or address is not allowed to use the dashboard.";

// The page's one polite status line. It stays in the page while its text changes, so a screen reader announces the
// change. With no text it is empty and takes no space (see .status:empty in app.css).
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
