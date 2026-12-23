import { type ReactNode, useEffect, useRef } from "react";
import { focusPageHeading } from "./LoadStatus.tsx";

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
  const inside = useRef(false);

  useEffect(() => {
    if (ready && inside.current && document.activeElement === document.body) focusPageHeading();
  }, [ready]);

  return (
    <div
      style={{ display: "contents" }}
      onFocus={() => { inside.current = true; }}
      onBlur={(event) => {
        // A focus that moves to another control or the page body stays where it went. A focus lost because its element
        // was removed has no related target and a detached target.
        if (event.relatedTarget !== null || (event.target instanceof Node && event.target.isConnected)) {
          inside.current = false;
        }
      }}
    >
      {children}
    </div>
  );
}
