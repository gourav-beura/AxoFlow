import type { CSSProperties } from "react";
import { percent } from "./matchText.ts";

// The prototype's ring, still, with the match as a percentage inside. The arc is the score out of 5.
// A card's ring is larger and says "match" under the number.
export function ScoreRing({ score, card = false }: { readonly score: number; readonly card?: boolean }) {
  const said = percent(score);
  // React's style type has no custom properties.
  const style = { "--p": String(said) } as CSSProperties;
  return (
    <span className={card ? "ring card-ring" : "ring"} style={style} role="img" aria-label={`Match ${String(said)} percent`}>
      <span aria-hidden="true">
        {said}%{card ? <small>match</small> : null}
      </span>
    </span>
  );
}
