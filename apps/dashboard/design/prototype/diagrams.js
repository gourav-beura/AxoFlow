'use strict';
/* Three hand-drawn SVG figures for the "How it works" page. Built from small helpers so every box and arrow sits on a grid. */
const DIAGRAMS = (() => {
  const e = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const R = (x, y, w, h, c, rx = 10) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" class="${c}" stroke-width="1"/>`;
  const T = (x, y, t, c = '') => `<text x="${x}" y="${y}" class="${c}">${e(t)}</text>`;
  const box = (x, y, w, h, c, a, b, ca = 'b', cb = '') => R(x, y, w, h, c) + (b ? T(x + w / 2, y + h / 2 - 2, a, ca) + T(x + w / 2, y + h / 2 + 14, b, cb) : T(x + w / 2, y + h / 2 + 5, a, ca));
  const mk = id => `<defs><marker id="${id}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M1 1L9 5L1 9z" fill="currentColor"/></marker></defs>`;
  const line = (id, d, both) => `<path d="${d}" class="ln" marker-end="url(#${id})"${both ? ` marker-start="url(#${id})"` : ''}/>`;
  const svg = (w, h, label, inner) => `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${e(label)}">${inner}</svg>`;

  /* ---- system ---- */
  const system = (() => {
    const id = 'sa'; let s = mk(id);
    s += box(280, 12, 200, 56, 'da', 'Hermes', 'wakes on a timer or a link', 'wb', 'w');
    s += line(id, 'M380 68 V108') + T(392, 94, '6 tools, nothing else', 'l lb');
    s += R(280, 112, 200, 452, 'dc', 12) + T(380, 138, 'Tools server', 'b') + T(380, 156, 'plain code', 'lb');
    ['board · step · add_job', 'note · draft_outreach', 'sync_sheet'].forEach((t, i) => { s += T(380, 192 + i * 20, t); });
    s += `<line x1="304" y1="262" x2="456" y2="262" class="dn"/>`;
    ['Stage rules', 'Submit gate', 'Draft-only mail', 'Daily cap'].forEach((t, i) => { s += T(380, 292 + i * 22, t, 'b'); });
    s += T(380, 400, 'Hermes has no mailbox,', 'lb') + T(380, 418, 'database or shell.', 'lb');
    const left = [['Job boards', 'Greenhouse, Ashby, …', 'feeds', 130], ['A link you paste', 'dashboard or chat', 'add_job', 230], ['Dashboard', 'you approve here only', 'you approve', 330], ['Outlook', 'read-only', 'read-only', 430]];
    left.forEach(([a, b, l, y], i) => { s += box(16, y, 176, 60, 'dc', a, b, 'b', 'lb') + line(id, `M192 ${y + 30} H276`) + T(234, y + 22, l, 'lb'); });
    const G = (y, h, title, items, x = 570, w = 374, cols = 2) => {
      let o = R(x, y, w, h, 'band', 12) + T(x + 12, y + 20, title, 'l b');
      items.forEach(([n, m], i) => { const cw = cols === 2 ? 175 : w - 16, cx = x + 8 + (cols === 2 ? (i % 2) * 183 : 0), cy = y + 30 + (cols === 2 ? Math.floor(i / 2) : i) * 28; o += R(cx, cy, cw, 22, m ? 'pill' : 'dc', 6) + T(cx + cw / 2, cy + 15, n + (m ? ' (model)' : ' (code)')); });
      return o;
    };
    const g1 = [['Ingest', 0], ['Posting check', 0], ['Screen', 0], ['Scout', 1], ['Page reader', 1]], g2 = [['Form reader', 0], ['Writer', 1], ['Fact check', 1], ['Reviewer', 1]];
    s += G(112, 118, 'Find and judge', g1) + G(242, 90, 'Prepare', g2);
    s += G(344, 118, 'Apply', [['Filler', 0], ['Gate', 0], ['Code lookup', 0]], 570, 170, 1).replace(/\(code\)/g, '(code)');
    s += G(474, 90, 'Follow up', [['Reply watch', 1], ['Outreach writer', 1], ['Tracker', 0]]);
    [[171, 'one station'], [287, ''], [403, ''], [519, '']].forEach(([y, l]) => { s += line(id, `M480 ${y} H566`); if (l) { s += T(523, y - 14, l, 'lb') + T(523, y + 20, 'per step', 'lb'); } });
    s += box(790, 374, 154, 60, 'dc', 'CloakBrowser', 'one session', 'b', 'lb') + line(id, 'M740 404 H786', true) + T(763, 396, 'drives', 'lb');
    s += box(16, 608, 176, 56, 'dc', 'Google Sheet', 'tracker, written by code', 'b', 'lb') + line(id, 'M300 564 V586 H104 V604') + T(206, 580, 'sync_sheet', 'lb');
    s += box(280, 608, 200, 56, 'dd', 'Postgres', 'jobs, stages, briefs, events', 'wb', 'w') + line(id, 'M380 564 V604') + T(392, 590, 'stage moves, only here', 'l lb');
    s += box(570, 608, 200, 56, 'dc', 'Outlook drafts', 'AxoFlow cannot send', 'b', 'lb') + line(id, 'M660 564 V604') + T(672, 590, 'drafts only', 'l lb');
    return svg(960, 680, 'Hermes calls six tools on a tools server. The server runs one station per step, moves stages, holds the submit gate and writes to Postgres, the Sheet and Outlook drafts.', s);
  })();

  /* ---- journey ---- */
  const journey = (() => {
    const id = 'ja'; let s = mk(id);
    const cols = [
      ['Found', ['Found', 'Screened', 'Scored']], ['Preparing', ['Shortlisted', 'Drafted']], ['Needs you', ['Awaiting approval', 'Question for you', 'With you (guided)']],
      ['Ready', ['Ready', 'Waiting for code']], ['Applied', ['Submitted', 'Confirmed']], ['Replies', ['Interview', 'Offer', 'Rejected']],
    ];
    cols.forEach(([t, st], i) => {
      const x = 16 + i * 158; s += R(x, 16, 150, 192, 'band', 12) + T(x + 75, 40, t, 'b');
      st.forEach((n, j) => { s += R(x + 8, 54 + j * 44, 134, 34, /Waiting|Question|With you/.test(n) ? 'dn' : 'dc', 8) + T(x + 75, 76 + j * 44, n); });
    });
    const mv = ['Screen, Scout', 'Writer, Reviewer', 'you approve', 'Filler, Gate', 'Reply watch'];
    mv.forEach((m, i) => { const x1 = 16 + i * 158 + 75 + 14, x2 = x1 + 158 - 28; s += line(id, `M${x1} 252 H${x2}`) + T((x1 + x2) / 2, 240, m, 'lb'); });
    s += T(16, 284, 'Who moves a job to the next column', 'l lb');
    const ex = [['Skipped', 'A rule or the Scout said no.', 'You can restore it any time.'], ['Guided', 'No filler for the site, so you fill it', 'and press Mark submitted.'], ['Waiting for code', 'The form asked for an email code.', 'Code lookup reads your mail.']];
    ex.forEach(([a, b, c], i) => { const x = 16 + i * 320; s += R(x, 300, 296, 82, 'dn', 12) + T(x + 148, 326, a, 'b') + T(x + 148, 346, b, 'lb') + T(x + 148, 364, c, 'lb'); });
    return svg(960, 398, 'A job moves through six Kanban columns, each move made by a named station or by you. Skipped, guided and waiting-for-code are side paths.', s);
  })();

  /* ---- day ---- */
  const day = (() => {
    const id = 'da'; let s = mk(id);
    const X0 = 170, PX = 43, hx = h => X0 + (h - 6) * PX;
    s += R(X0, 16, 18 * PX, 272, 'band', 10);
    for (let h = 6; h <= 24; h += 2) { s += T(hx(h), 308, h === 24 ? '12 AM' : h === 12 ? '12 PM' : h < 12 ? h + ' AM' : (h - 12) + ' PM', 'tick'); s += `<line x1="${hx(h)}" y1="16" x2="${hx(h)}" y2="288" class="dn" style="stroke-dasharray:2 6"/>`; }
    const lanes = ['Ingest', 'Prepare', 'Daily apply', 'Digest', 'Follow-up', 'A link you send'];
    lanes.forEach((l, i) => { s += T(16, 54 + i * 44 + 5, l, 'l b'); });
    const y = i => 54 + i * 44;
    [6, 12, 18].forEach(h => { s += `<circle cx="${hx(h)}" cy="${y(0)}" r="7" class="acc"/>` + T(hx(h) + 14, y(0) + 4, 'script', 'l lb'); });
    s += R(hx(6), y(1) - 9, 18 * PX, 18, 'pill', 9) + T(hx(15), y(1) + 4, 'every 10 minutes: Scout, Writer, Reviewer');
    s += R(hx(9), y(2) - 12, 2.5 * PX, 24, 'acc', 8) + T(hx(9) + 2.5 * PX + 10, y(2) + 4, 'starts at 9:00, stops at the cap or an empty queue', 'l lb');
    s += `<circle cx="${hx(12)}" cy="${y(3)}" r="7" class="acc"/>` + T(hx(12) + 14, y(3) + 4, 'after the run: where the search stands', 'l lb');
    for (let h = 7; h <= 23; h++) s += `<rect x="${hx(h) - 2}" y="${y(4) - 7}" width="4" height="14" rx="2" class="tk"/>`;
    s += T(hx(15), y(4) + 26, 'hourly: Reply watch, follow-ups', 'lb');
    s += `<rect x="${hx(6)}" y="${y(5) - 10}" width="${18 * PX}" height="20" rx="10" class="dn"/>` + `<circle cx="${hx(14.5)}" cy="${y(5)}" r="7" class="acc"/>` + T(hx(14.5) + 14, y(5) + 4, 'starts at once, ahead of the queue', 'l lb');
    return svg(960, 322, 'A day: ingest three times, prepare every ten minutes, the daily apply run at the start time, a digest after it, hourly follow-up, and any link you send is handled at once.', s);
  })();
  return { system, journey, day };
})();
