// Keeps the keyboard's place when a press takes away the button that had it.
import { useLayoutEffect, useRef, type FocusEvent } from "react";
import { focusLeft } from "./LoadStatus.tsx";

// Put `ref`, `onFocus` and `onBlur` on the element around the buttons. After a render that removed the focused one,
// `next` says where the focus goes.
export function useKeptPress<E extends HTMLElement>(next: (root: E, gone: Element) => Element | null | undefined) {
  const ref = useRef<E>(null);
  const last = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const gone = last.current;
    if (gone === null || gone.isConnected) return;
    last.current = null;
    if (ref.current === null) return;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    const to = next(ref.current, gone);
    if (to instanceof HTMLElement) to.focus({ preventScroll: true });
  });
  return {
    ref,
    onFocus: (event: FocusEvent) => { last.current = event.target; },
    onBlur: (event: FocusEvent) => {
      if (focusLeft(event)) last.current = null;
    },
  };
}
