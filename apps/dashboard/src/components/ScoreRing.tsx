import type { CSSProperties } from "react";

// The prototype's 30px ring: a score from 1.0 to 5.0, still, with the number inside.
export function ScoreRing({ score }: { readonly score: number }) {
  const said = score.toFixed(1);
  // React's style type has no custom properties.
  const style = { "--p": String(score * 20) } as CSSProperties;
  return (
    <span className="ring" style={style} role="img" aria-label={`Match ${said} out of 5`}>
      <span aria-hidden="true">{said}</span>
    </span>
  );
}
