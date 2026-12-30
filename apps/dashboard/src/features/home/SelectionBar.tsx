import type { RefObject } from "react";
import { BATCH_CAP } from "./selection.ts";

export function SelectionBar({
  selectedCount,
  hiddenCount,
  batching,
  applyButtonRef,
  onClear,
  onApply,
}: {
  readonly selectedCount: number;
  readonly hiddenCount: number;
  readonly batching: boolean;
  readonly applyButtonRef: RefObject<HTMLButtonElement | null>;
  readonly onClear: () => void;
  readonly onApply: () => void;
}) {
  if (selectedCount === 0) return null;
  const overCap = selectedCount > BATCH_CAP;
  const disabled = overCap || batching;
  const hiddenText =
    hiddenCount === 1
      ? "1 selected job is hidden by filters"
      : `${String(hiddenCount)} selected jobs are hidden by filters`;

  return (
    <div className="selbar" role="region" aria-label="Selected jobs">
      <span className="seln">
        <b>{selectedCount}</b> selected
      </span>
      {hiddenCount > 0 ? <span className="small sel-hidden">{hiddenText}</span> : null}
      {overCap ? (
        <span className="small sel-cap" role="status">
          Apply to at most {BATCH_CAP} jobs at once. Clear {selectedCount - BATCH_CAP} to continue.
        </span>
      ) : null}
      <span className="sp sel-acts">
        <button type="button" className="btn ghost" onClick={onClear}>
          Clear selection
        </button>
        <button
          ref={applyButtonRef}
          type="button"
          className="btn pri"
          aria-disabled={disabled}
          onClick={() => {
            if (!disabled) onApply();
          }}
        >
          {batching ? `Applying to ${String(selectedCount)}…` : `Apply to selected (${String(selectedCount)})`}
        </button>
      </span>
    </div>
  );
}
