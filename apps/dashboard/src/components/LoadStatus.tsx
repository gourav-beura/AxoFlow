import type { ReactNode } from "react";
import { formatLoadedAt } from "./refresh.ts";

export const FORBIDDEN_MESSAGE =
  "This login or address is not allowed to use the dashboard.";

// Polite, so a screen reader hears it without the focus moving.
export function LoadingLine({ text }: { readonly text: string }) {
  return (
    <p role="status" className="small">
      {text}
    </p>
  );
}

export function FailureMessage({
  message,
  onRetry,
  children,
}: {
  readonly message: string;
  readonly onRetry: () => void;
  readonly children?: ReactNode;
}) {
  return (
    <div role="alert" className="stack">
      <p>{message}</p>
      <div className="row wrap">
        <button type="button" className="btn ghost" onClick={onRetry}>
          Retry
        </button>
        {children}
      </div>
    </div>
  );
}

export function RefreshLine({ loadedAt }: { readonly loadedAt: number }) {
  return (
    <p role="status" className="small">
      {`Couldn't refresh, last updated at ${formatLoadedAt(loadedAt)}`}
    </p>
  );
}
