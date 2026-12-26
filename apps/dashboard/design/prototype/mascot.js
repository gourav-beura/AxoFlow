/* The AxoFlow axolotl as a vector, so its parts can move. States: idle, listen, work (typing on a laptop), recall (memory cards), talk. */
const AXO_CSS = `
.axo{display:block;overflow:visible}
.axo .g,.axo .head,.axo .eyes,.axo .mouth,.axo .open,.axo .dots circle{transform-box:view-box}
.axo .g{animation:axo-sway 3.2s ease-in-out infinite}
.axo .g.r{animation-name:axo-sway-r}
.axo .g2{animation-delay:-.4s}.axo .g3{animation-delay:-.8s}
.axo .head{animation:axo-float 3.6s ease-in-out infinite}
.axo .eyes{transform-origin:60px 66px;animation:axo-blink 4.5s infinite}
.axo .open,.axo .laptop,.axo .memory{display:none}
.axo.listen .g{animation-duration:1.4s}
.axo.listen .eyes ellipse{ry:8px}
.axo .lap,.axo .hand,.axo .code path,.axo .card,.axo .head-in{transform-box:view-box}
.axo.work .g{animation-duration:1.1s}
.axo.work .laptop{display:block}
.axo.work .lap{transform-origin:60px 118px;animation:axo-pop .45s cubic-bezier(.3,1.5,.6,1) both}
.axo.work .hand{animation:axo-type .28s ease-in-out infinite}
.axo.work .hand.h2{animation-delay:.14s}
.axo.work .eyes{animation:axo-read 1.6s ease-in-out infinite}
.axo.work .code path{animation:axo-code 1.5s linear infinite}
.axo.work .code path:nth-child(2){animation-delay:.5s}.axo.work .code path:nth-child(3){animation-delay:1s}
.axo.recall .memory{display:block}
.axo.recall .card{transform-origin:60px 60px;animation:axo-orbit 3s linear infinite,axo-fade 3s ease-in-out infinite}
.axo.recall .card.c2{animation-delay:-1s}.axo.recall .card.c3{animation-delay:-2s}
.axo.recall .upright{transform-box:fill-box;transform-origin:center;animation:axo-unorbit 3s linear infinite}
.axo.recall .c2 .upright{animation-delay:-1s}.axo.recall .c3 .upright{animation-delay:-2s}
.axo.recall .head-in{transform-origin:60px 90px;animation:axo-tilt 3s ease-in-out infinite}
.axo.recall .eyes{animation:axo-remember 3s ease-in-out infinite}
.axo.talk .mouth{display:none}
.axo.talk .open{display:block;transform-origin:60px 78px;animation:axo-talk .32s ease-in-out infinite}
.axo.talk .g{animation-duration:1.1s}
@keyframes axo-sway{0%,100%{transform:rotate(-5deg)}50%{transform:rotate(6deg)}}
@keyframes axo-sway-r{0%,100%{transform:rotate(5deg)}50%{transform:rotate(-6deg)}}
@keyframes axo-float{0%,100%{transform:translateY(0)}50%{transform:translateY(-2.5px)}}
@keyframes axo-blink{0%,92%,100%{transform:scaleY(1)}95%{transform:scaleY(.1)}}
@keyframes axo-talk{0%,100%{transform:scaleY(.35)}50%{transform:scaleY(1)}}
@keyframes axo-pop{0%{transform:translateY(22px) scale(.3);opacity:0}100%{transform:none;opacity:1}}
@keyframes axo-type{0%,100%{transform:translateY(0)}50%{transform:translateY(-4px)}}
@keyframes axo-read{0%,100%{transform:translate(-3px,3px)}50%{transform:translate(3px,3px)}}
@keyframes axo-code{0%{transform:translateY(6px);opacity:0}30%{opacity:1}100%{transform:translateY(-20px);opacity:0}}
@keyframes axo-orbit{from{transform:rotate(0)}to{transform:rotate(360deg)}}
@keyframes axo-unorbit{from{transform:rotate(0)}to{transform:rotate(-360deg)}}
@keyframes axo-fade{0%,100%{opacity:1}50%{opacity:.55}}
@keyframes axo-tilt{0%,100%{transform:rotate(-6deg)}50%{transform:rotate(6deg)}}
@keyframes axo-remember{0%,100%{transform:translate(-3px,-4px)}50%{transform:translate(3px,-4px)}}
@media (prefers-reduced-motion:reduce){.axo *{animation:none!important}}
`;
function axo(state = 'idle', size = 40) {
  // one gill: a stem from (x,y) to (tx,ty) with soft fringe along it
  const gill = (cls, x, y, tx, ty) => {
    let hairs = '';
    for (let i = 1; i <= 5; i++) {
      const t = .25 + i * .14, px = x + (tx - x) * t, py = y + (ty - y) * t, dx = tx - x, dy = ty - y, n = Math.hypot(dx, dy), ux = dx / n, uy = dy / n, len = 9 - i * .8;
      for (const s of [1, -1]) hairs += `M${px.toFixed(1)} ${py.toFixed(1)}l${((ux * .6 - uy * s * .8) * len).toFixed(1)} ${((uy * .6 + ux * s * .8) * len).toFixed(1)}`;
    }
    return `<g class="g ${cls}" style="transform-origin:${x}px ${y}px"><path d="${hairs}" stroke="#a98ae8" stroke-width="3" stroke-linecap="round" fill="none"/><path d="M${x} ${y}L${tx} ${ty}" stroke="#7b55cf" stroke-width="7" stroke-linecap="round" fill="none"/></g>`;
  };
  return `<svg xmlns="http://www.w3.org/2000/svg" class="axo ${state}" viewBox="0 0 120 120" width="${size}" height="${size}" aria-hidden="true"><g class="head"><g class="head-in">
${gill('g1', 34, 54, 13, 34)}${gill('g2', 30, 66, 7, 62)}${gill('g3', 34, 77, 14, 88)}
${gill('r g1', 86, 54, 107, 34)}${gill('r g2', 90, 66, 113, 62)}${gill('r g3', 86, 77, 106, 88)}
<ellipse cx="60" cy="68" rx="36" ry="30" fill="#dfccfb"/>
<g fill="#b79be9"><circle cx="50" cy="46" r="1.4"/><circle cx="57" cy="43" r="1.1"/><circle cx="66" cy="45" r="1.4"/><circle cx="72" cy="49" r="1"/></g>
<g class="eyes"><g fill="#161234"><ellipse cx="45" cy="66" rx="6" ry="6.5"/><ellipse cx="75" cy="66" rx="6" ry="6.5"/></g><g fill="#fff"><circle cx="47" cy="63.5" r="2"/><circle cx="77" cy="63.5" r="2"/></g></g>
<path class="mouth" d="M51 77q9 7 18 0" stroke="#2b2156" stroke-width="2.4" fill="none" stroke-linecap="round"/>
<ellipse class="open" cx="60" cy="80" rx="6" ry="5" fill="#2b2156"/>
</g></g>
<g class="laptop"><g class="code" stroke="#7b55cf" stroke-width="3" stroke-linecap="round" fill="none"><path d="M8 100h11"/><path d="M103 102h10"/><path d="M14 110h7"/></g><g class="lap"><rect x="33" y="87" width="54" height="27" rx="4" fill="#3b3470"/><path d="M60 94l2.2 5 5 2.2-5 2.2-2.2 5-2.2-5-5-2.2 5-2.2z" fill="#c9b3ff"/><rect x="24" y="112" width="72" height="7" rx="3.5" fill="#8f88b8"/></g><g fill="#dfccfb" stroke="#7b55cf" stroke-width="1.6"><ellipse class="hand h1" cx="28" cy="110" rx="7" ry="5"/><ellipse class="hand h2" cx="92" cy="110" rx="7" ry="5"/></g></g>
<g class="memory"><g class="card c1"><g class="upright"><rect x="51" y="0" width="18" height="14" rx="3" fill="#fff" stroke="#7b55cf" stroke-width="2"/><path d="M55 5h10M55 9h7" stroke="#7b55cf" stroke-width="1.8" stroke-linecap="round"/></g></g><g class="card c2"><g class="upright"><rect x="51" y="0" width="18" height="14" rx="3" fill="#fff" stroke="#7b55cf" stroke-width="2"/><path d="M55 5h10M55 9h7" stroke="#7b55cf" stroke-width="1.8" stroke-linecap="round"/></g></g><g class="card c3"><g class="upright"><rect x="51" y="0" width="18" height="14" rx="3" fill="#fff" stroke="#7b55cf" stroke-width="2"/><path d="M55 5h10M55 9h7" stroke="#7b55cf" stroke-width="1.8" stroke-linecap="round"/></g></g></g></svg>`;
}
if (typeof document !== 'undefined') document.head.appendChild(Object.assign(document.createElement('style'), { textContent: AXO_CSS }));
if (typeof module !== 'undefined') module.exports = { axo, AXO_CSS };
