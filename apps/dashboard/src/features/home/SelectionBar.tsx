import type { RefObject } from "react";
import { BATCH_CAP } from "./selection.ts";

export function hiddenText(hiddenCount: number): string {
  return hiddenCount === 1
    ? "1 selected job is hidden by filters"
    : `${String(hiddenCount)} selected jobs are hidden by filters`;
}

export function capText(selectedCount: number): string {
  return `Apply to at most ${String(BATCH_CAP)} jobs at once. Clear ${String(selectedCount - BATCH_CAP)} to continue.`;
}

// Always on the page while Home can select, so a screen reader hears each change of the selection and the cap.
export function SelectionAnnouncer({
  selectedCount,
  hiddenCount,
}: {
  readonly selectedCount: number;
  readonly hiddenCount: number;
}) {
  const parts = selectedCount === 0 ? [] : [`${String(selectedCount)} selected`];
  if (selectedCount > 0 && hiddenCount > 0) parts.push(hiddenText(hiddenCount));
  return (
    <>
      <p className="sr" data-sel-live aria-live="polite" aria-atomic="true">{parts.join(", ")}</p>
      <p className="sr" id="sel-cap-live" data-sel-cap aria-live="polite" aria-atomic="true">
        {selectedCount > BATCH_CAP ? capText(selectedCount) : ""}
      </p>
    </>
  );
}

export function SelectionBar({
  selectedCount,
  hiddenCount,
  batching,
  progress,
  applyButtonRef,
  onClear,
  onApply,
}: {
  readonly selectedCount: number;
  readonly hiddenCount: number;
  readonly batching: boolean;
  readonly progress: { readonly done: number; readonly total: number } | undefined;
  readonly applyButtonRef: RefObject<HTMLButtonElement | null>;
  readonly onClear: () => void;
  readonly onApply: () => void;
}) {
  if (selectedCount === 0) return null;
  const overCap = selectedCount > BATCH_CAP;
  const disabled = overCap || batching;
  const label = batching
    ? progress === undefined
      ? `Applying to ${String(selectedCount)}…`
      : `Queuing ${String(progress.done)} of ${String(progress.total)}…`
    : `Apply to selected (${String(selectedCount)})`;

  return (
    <div className="selbar" role="region" aria-label="Selected jobs">
      <span className="seln" aria-hidden="true">
        <b>{selectedCount}</b> selected
      </span>
      {hiddenCount > 0 ? <span className="small sel-hidden" aria-hidden="true">{hiddenText(hiddenCount)}</span> : null}
      {overCap ? <span className="small sel-cap">{capText(selectedCount)}</span> : null}
      <span className="sp sel-acts">
        <button
          type="button"
          className="btn ghost"
          aria-disabled={batching}
          onClick={() => {
            if (!batching) onClear();
          }}
        >
          Clear selection
        </button>
        <button
          ref={applyButtonRef}
          type="button"
          className="btn pri"
          aria-disabled={disabled}
          aria-describedby={overCap ? "sel-cap-live" : undefined}
          onClick={() => {
            if (!disabled) onApply();
          }}
        >
          {label}
        </button>
      </span>
    </div>
  );
}
