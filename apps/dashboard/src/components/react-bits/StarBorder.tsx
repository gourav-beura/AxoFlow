// Adapted from React Bits, StarBorder-TS-CSS (https://reactbits.dev/r/StarBorder-TS-CSS.json).
// MIT + Commons Clause, Copyright (c) 2026 David Haz. See LICENSE.md in this folder for the text and the changes.
import type { ReactNode } from "react";
import "./StarBorder.css";

// One soft light that travels around the border of what it wraps. It draws no surface and takes no space of its own.
export function StarBorder({ children }: { readonly children: ReactNode }) {
  return (
    <div className="star-border">
      {children}
      <span className="star-border__light" aria-hidden="true" />
    </div>
  );
}
