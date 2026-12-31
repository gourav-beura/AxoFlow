import type { ReactNode } from "react";
import { FailureMessage, FORBIDDEN_MESSAGE } from "./LoadStatus.tsx";
import "./PreviewFrame.css";

export const PREVIEW_LABEL = "Preview, sample data";

export function PreviewFrame({
  children,
  failed,
  forbidden = false,
  onRetry,
}: {
  readonly children: ReactNode;
  readonly failed?: boolean;
  readonly forbidden?: boolean;
  readonly onRetry?: () => void;
}) {
  return (
    <div className="pad stack preview-frame">
      <p className="preview-label">{PREVIEW_LABEL}</p>
      {failed === true && onRetry !== undefined ? (
        <FailureMessage
          message={forbidden ? FORBIDDEN_MESSAGE : "Couldn't load this page."}
          onRetry={onRetry}
        />
      ) : (
        children
      )}
    </div>
  );
}

export function PreviewMark({ children }: { readonly children: ReactNode }) {
  return <p className="preview-mark">{children}</p>;
}
