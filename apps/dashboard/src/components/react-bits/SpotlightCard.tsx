// Adapted from React Bits, SpotlightCard-TS-CSS (https://reactbits.dev/r/SpotlightCard-TS-CSS.json).
// MIT + Commons Clause, Copyright (c) 2026 David Haz. See LICENSE.md in this folder for the text and the changes.
import type { HTMLAttributes, PointerEvent } from "react";
import "./SpotlightCard.css";

// A card lit by a soft spotlight that follows the pointer. It draws no surface of its own: the classes it is given do.
export function SpotlightCard({ className = "", children, onPointerMove, ...rest }: HTMLAttributes<HTMLElement>) {
  const follow = (event: PointerEvent<HTMLElement>): void => {
    onPointerMove?.(event);
    const box = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty("--spot-x", `${String(event.clientX - box.left)}px`);
    event.currentTarget.style.setProperty("--spot-y", `${String(event.clientY - box.top)}px`);
  };
  return (
    <section {...rest} className={`spotlight-card ${className}`.trimEnd()} onPointerMove={follow}>
      <span className="spotlight-card__light" aria-hidden="true" />
      {children}
    </section>
  );
}
