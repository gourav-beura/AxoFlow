// Adapted from React Bits, ShinyText-TS-CSS (https://reactbits.dev/r/ShinyText-TS-CSS.json).
// MIT + Commons Clause, Copyright (c) 2026 David Haz. See LICENSE.md in this folder for the text and the changes.
import "./ShinyText.css";

// Text with a band of light that sweeps across it.
export function ShinyText({ text }: { readonly text: string }) {
  return <span className="shiny-text">{text}</span>;
}
