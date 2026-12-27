import { type ReactNode, useEffect, useRef } from "react";
import { focusLeft, focusPageHeading } from "./LoadStatus.tsx";

// Keeps keyboard focus on the page when the data arrives and replaces the loading or failure view. A focused element
// that is removed leaves the focus on the body with no event, so when the focus was inside and the body has it now, the
// toolbar heading takes it. The wrapper has no box of its own.
export function KeepFocus({
  ready,
  children,
}: {
  readonly ready: boolean;
  readonly children: ReactNode;
}) {
  // The element that had the focus inside the page, until the focus leaves it.
  const inside = useRef<Element | null>(null);

  // After each render, not only when the page is ready: a button that a press removes (Apply, then Take back) leaves
  // the focus on the body with no event, and the heading takes it. Only a render that removed that element moves the
  // focus, so the heading's later loss of focus is left alone.
  useEffect(() => {
    const gone = inside.current;
    if (!ready || gone === null || gone.isConnected) return;
    inside.current = null;
    if (document.activeElement === document.body) focusPageHeading();
  });

  return (
    <div
      style={{ display: "contents" }}
      onFocus={(event) => { inside.current = event.target; }}
      onBlur={(event) => {
        if (focusLeft(event)) inside.current = null;
      }}
    >
      {children}
    </div>
  );
}
