// The AxoFlow axolotl, ported from design/prototype/mascot.js: the same drawing, states, keyframes and timings, so its
// parts can move. It is decoration: whatever its state says is always also in text.
import "./Axolotl.css";
import type { Mood } from "./MoodContext.tsx";

// One gill: a stem from (x,y) to (tx,ty) with soft fringe along it.
function Gill({ name, x, y, tx, ty }: { readonly name: string; readonly x: number; readonly y: number; readonly tx: number; readonly ty: number }) {
  let hairs = "";
  for (let i = 1; i <= 5; i += 1) {
    const t = 0.25 + i * 0.14;
    const px = x + (tx - x) * t;
    const py = y + (ty - y) * t;
    const dx = tx - x;
    const dy = ty - y;
    const n = Math.hypot(dx, dy);
    const ux = dx / n;
    const uy = dy / n;
    const len = 9 - i * 0.8;
    for (const s of [1, -1]) {
      hairs += `M${px.toFixed(1)} ${py.toFixed(1)}l${((ux * 0.6 - uy * s * 0.8) * len).toFixed(1)} ${((uy * 0.6 + ux * s * 0.8) * len).toFixed(1)}`;
    }
  }
  return (
    <g className={`g ${name}`} style={{ transformOrigin: `${String(x)}px ${String(y)}px` }}>
      <path d={hairs} stroke="#a98ae8" strokeWidth="3" strokeLinecap="round" fill="none" />
      <path d={`M${String(x)} ${String(y)}L${String(tx)} ${String(ty)}`} stroke="#7b55cf" strokeWidth="7" strokeLinecap="round" fill="none" />
    </g>
  );
}

function MemoryCard({ name }: { readonly name: string }) {
  return (
    <g className={`card ${name}`}>
      <g className="upright">
        <rect x="51" y="0" width="18" height="14" rx="3" fill="#fff" stroke="#7b55cf" strokeWidth="2" />
        <path d="M55 5h10M55 9h7" stroke="#7b55cf" strokeWidth="1.8" strokeLinecap="round" />
      </g>
    </g>
  );
}

export function Axolotl({ state = "idle", size = 40 }: { readonly state?: Mood; readonly size?: number }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" className={`axo ${state}`} viewBox="0 0 120 120" width={size} height={size} aria-hidden="true">
      <g className="head">
        <g className="head-in">
          <Gill name="g1" x={34} y={54} tx={13} ty={34} />
          <Gill name="g2" x={30} y={66} tx={7} ty={62} />
          <Gill name="g3" x={34} y={77} tx={14} ty={88} />
          <Gill name="r g1" x={86} y={54} tx={107} ty={34} />
          <Gill name="r g2" x={90} y={66} tx={113} ty={62} />
          <Gill name="r g3" x={86} y={77} tx={106} ty={88} />
          <ellipse cx="60" cy="68" rx="36" ry="30" fill="#dfccfb" />
          <g fill="#b79be9">
            <circle cx="50" cy="46" r="1.4" />
            <circle cx="57" cy="43" r="1.1" />
            <circle cx="66" cy="45" r="1.4" />
            <circle cx="72" cy="49" r="1" />
          </g>
          <g className="eyes">
            <g fill="#161234">
              <ellipse cx="45" cy="66" rx="6" ry="6.5" />
              <ellipse cx="75" cy="66" rx="6" ry="6.5" />
            </g>
            <g fill="#fff">
              <circle cx="47" cy="63.5" r="2" />
              <circle cx="77" cy="63.5" r="2" />
            </g>
          </g>
          <path className="mouth" d="M51 77q9 7 18 0" stroke="#2b2156" strokeWidth="2.4" fill="none" strokeLinecap="round" />
          <ellipse className="open" cx="60" cy="80" rx="6" ry="5" fill="#2b2156" />
        </g>
      </g>
      <g className="laptop">
        <g className="code" stroke="#7b55cf" strokeWidth="3" strokeLinecap="round" fill="none">
          <path d="M8 100h11" />
          <path d="M103 102h10" />
          <path d="M14 110h7" />
        </g>
        <g className="lap">
          <rect x="33" y="87" width="54" height="27" rx="4" fill="#3b3470" />
          <path d="M60 94l2.2 5 5 2.2-5 2.2-2.2 5-2.2-5-5-2.2 5-2.2z" fill="#c9b3ff" />
          <rect x="24" y="112" width="72" height="7" rx="3.5" fill="#8f88b8" />
        </g>
        <g fill="#dfccfb" stroke="#7b55cf" strokeWidth="1.6">
          <ellipse className="hand h1" cx="28" cy="110" rx="7" ry="5" />
          <ellipse className="hand h2" cx="92" cy="110" rx="7" ry="5" />
        </g>
      </g>
      <g className="memory">
        <MemoryCard name="c1" />
        <MemoryCard name="c2" />
        <MemoryCard name="c3" />
      </g>
    </svg>
  );
}
