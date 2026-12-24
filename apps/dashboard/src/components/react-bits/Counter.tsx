// Adapted from React Bits, Counter-TS-CSS (https://reactbits.dev/r/Counter-TS-CSS.json).
// MIT + Commons Clause, Copyright (c) 2026 David Haz. See LICENSE.md in this folder for the text and the changes.
import { useEffect, useState } from "react";
import "./Counter.css";

const ROLL_MS = 400;

// A whole number that is plain text at rest. When it changes, the digits that differ roll to their new values once.
export function Counter({ value }: { readonly value: number }) {
  const [state, setState] = useState<{ readonly value: number; readonly from?: number }>({ value });
  if (state.value !== value) setState({ value, from: state.value });
  const from = state.from;

  useEffect(() => {
    if (from === undefined) return undefined;
    const timer = window.setTimeout(() => { setState({ value }); }, ROLL_MS);
    return () => { window.clearTimeout(timer); };
  }, [from, value]);

  if (from === undefined) return <>{value}</>;
  const digits = String(value).split("");
  const before = String(from).padStart(digits.length, " ").slice(-digits.length);
  return (
    <span className={value > from ? "counter counter--up" : "counter counter--down"}>
      <span className="counter__sr">{value}</span>
      <span className="counter__row" aria-hidden="true">
        {digits.map((digit, index) => {
          const old = before.charAt(index);
          const place = digits.length - index;
          return (
            <span key={`${String(place)}-${String(from)}-${String(value)}`} className="counter__digit">
              <span className={old === digit ? "counter__strip" : "counter__strip counter__strip--roll"}>
                {old === digit ? null : <span className="counter__old">{old}</span>}
                {digit}
              </span>
            </span>
          );
        })}
      </span>
    </span>
  );
}
