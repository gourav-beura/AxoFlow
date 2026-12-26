'use strict';
/* AxoFlow prototype. Everything here is simulated in the browser: no network, sample data only. */
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ICONS = {
  chart: '<path d="M5 20V11M12 20V4M19 20v-6"/>',
  home: '<path d="M4 11l8-7 8 7"/><path d="M6 10v10h12V10"/><path d="M10 20v-5h4v5"/>',
  board: '<rect x="3" y="4" width="5" height="16" rx="1.5"/><rect x="10" y="4" width="5" height="10" rx="1.5"/><rect x="17" y="4" width="4" height="13" rx="1.5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.4 1.4M18.4 5.6L17 7M7 17l-1.4 1.4"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 7l8.5 6 8.5-6"/>',
  send: '<path d="M21 3L3 10l7 4 4 7z"/><path d="M21 3L10 14"/>',
  sliders: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  play: '<path d="M7 5l12 7-12 7z"/>', pause: '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.2-4.2"/>', check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>',
  cursor: '<path d="M5 3l14 7-6 2-2 6z"/>', alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17.5v.01"/>',
  back: '<path d="M15 6l-6 6 6 6"/>', lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>', x: '<path d="M6 6l12 12M18 6L6 18"/>',
  flow: '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="12" r="2.5"/><circle cx="6" cy="18" r="2.5"/><path d="M8 7l8 4M8 17l8-4"/>',
  wave: '<path d="M3 14c3-6 6-6 9 0s6 6 9 0"/>', minus: '<path d="M5 12h14"/>', plus: '<path d="M12 5v14M5 12h14"/>',
  moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>',
  chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>',
  db: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14-4M4 4v4h4M4 13a8 8 0 0 0 14 4M20 20v-4h-4"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>', down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
};
const ic = (n, s = 16, sw = 1.8) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n]}</svg>`;
const chip = (t, tone = 'gray', o = {}) => `<span class="chip ${tone}">${o.dot ? '<i class="dot"></i>' : ''}${o.icon ? ic(o.icon, 12, 2.2) : ''}${t}</span>`;
const btn = (label, act, kind = 'sec', o = {}) => `<button type="button" class="btn ${kind}" data-act="${act}"${o.id ? ` data-id="${o.id}"` : ''}${o.to ? ` data-to="${o.to}"` : ''}${o.dis ? ' disabled' : ''}${o.aria ? ` aria-label="${o.aria}"` : ''}>${o.icon ? ic(o.icon, 14, 2) : ''}${label}</button>`;
const clock = () => { const t = S.t, h = Math.floor(t / 60) % 24, m = Math.floor(t % 60); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const fmtT = v => { const [h, m] = v.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

/* ---------- helpers for avatars, rings and sample details ---------- */
const hash = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
const av = (co, sz = '', n) => `<span class="av a${n != null ? n % 5 : hash(co) % 5} ${sz}" aria-hidden="true">${esc(String(co).trim()[0] || '?')}</span>`;
const ring = score => score ? `<span class="ring" style="--p:${Math.round(score / 5 * 100)}" role="img" aria-label="Match ${score.toFixed(1)} out of 5"><span>${score.toFixed(1)}</span></span>` : '';
const DAYS = ['Tue 15', 'Wed 16', 'Thu 17', 'Fri 18', 'Sat 19', 'Sun 20', 'Mon 21'];
const LOCS = [['Remote, US', '$150k–$185k'], ['Austin, TX', '$160k–$190k'], ['New York, NY', '$175k–$210k'], ['Denver, CO', '$155k–$185k'], ['Seattle, WA', '$170k–$205k'], ['Remote, Canada', '$140k–$170k']];
const meta = j => LOCS[hash(j.id) % LOCS.length];
const sTone = j => ({ found: 'gray', prep: 'blue', needs: 'orange', ready: 'gray', applied: 'green', replies: j.act.tone, skipped: 'gray', saved: 'gray' }[j.col]);
const sName = j => ({ found: 'Found', prep: 'Preparing', needs: 'Needs you', ready: 'Ready', applied: 'Applied', replies: 'Replied', skipped: 'Skipped', saved: 'Saved' }[j.col]);

/* ---------- theme ---------- */
const root = document.documentElement, hostTheme = root.getAttribute('data-theme'), darkMq = matchMedia('(prefers-color-scheme: dark)');
let theme = 'system';
try { theme = localStorage.getItem('axoflow-theme') || 'system'; } catch (e) {}
const isDark = () => theme === 'dark' || (theme === 'system' && (root.getAttribute('data-theme') || (darkMq.matches ? 'dark' : 'light')) === 'dark');
function applyTheme() { const v = theme === 'system' ? hostTheme : theme; if (v) root.setAttribute('data-theme', v); else root.removeAttribute('data-theme'); }
function setTheme(v) { theme = v; try { localStorage.setItem('axoflow-theme', v); } catch (e) {} applyTheme(); }
applyTheme();
const themeBtn = () => { const l = isDark() ? 'Switch to light theme' : 'Switch to dark theme'; return `<button type="button" class="ibtn" data-act="theme" aria-label="${l}" title="${l}">${ic(isDark() ? 'sun' : 'moon', 16, 2)}</button>`; };

/* ---------- data ---------- */
const SUPPORTED = ['Greenhouse', 'Ashby'];
const A = (t, tone = 'gray', icon = 'clock') => ({ t, tone, icon });
const mk = (id, co, role, plat, score, col, act, x = {}) => ({ id, co, role, plat, score, col, act, guided: !SUPPORTED.includes(plat), m: 0, ev: [], copied: {}, ...x });
const FIELDS = [
  { l: 'First name', v: 'Alex', d: 1, src: 'Profile' }, { l: 'Last name', v: 'Morgan', d: 1, src: 'Profile' },
  { l: 'Email', v: 'alex.morgan@example.com', d: 1, src: 'Profile' }, { l: 'Phone', v: '+1 555 0100', d: 1, src: 'Profile' },
  { l: 'Resume', v: 'resume-alex-morgan.pdf', d: 2, t: 'file', src: 'Profile' }, { l: 'LinkedIn profile', v: 'linkedin.example/in/alex-morgan', d: 1, src: 'Profile' },
  { l: 'Current company', v: 'Northgate Software', d: 1, src: 'Profile' }, { l: 'Location', v: 'Austin, Texas', d: 1, src: 'Profile' },
  { l: 'Authorized to work in the US?', v: 'Yes', d: 1, src: 'Answer bank' }, { l: 'Need visa sponsorship?', v: 'No', d: 1, src: 'Answer bank' },
  { l: 'Years with distributed systems', v: '6', d: 1, src: 'Profile' }, { l: 'Why do you want to work here?', v: '', d: 5, t: 'long', src: 'Drafted' },
  { l: 'How soon could you start?', v: 'Two weeks after an offer', d: 1, src: 'Answer bank' }, { l: 'How did you hear about us?', v: 'Your careers page', d: 1, src: 'Answer bank' },
];
let acc = 0; FIELDS.forEach(f => { f.s = acc; acc += f.d; f.e = acc; }); const TOTAL = acc;
const whyText = j => `I have spent six years building and running distributed services, and ${j.co}'s work is the kind of problem I want to keep solving. At my current company I moved batch jobs to a streaming pipeline, which cut report delays from hours to minutes.`;
const COLS = [['found', 'Found'], ['prep', 'Preparing'], ['needs', 'Needs you'], ['ready', 'Ready'], ['applied', 'Applied'], ['replies', 'Replies']];
const FSEQ = ['Checking the posting', 'Screening', 'Scout is scoring'];
const PSEQ = ['Reading the form', 'Writing answers', 'Fact check', 'Reviewer is checking'];
const SAMPLE_PROFILE = 'Priya Nair — Engineering Manager at Kestrel Data\nLeads the platform team (12 engineers) building real-time data infrastructure. Previously a staff engineer at a payments company. Writes about reliability and on-call culture. Based in Denver.';

function initial() {
  const jobs = [
    mk('lumen', 'Lumen Works', 'Backend Engineer', 'Greenhouse', null, 'found', A('Checking the posting'), { ps: 4.2 }),
    mk('ferngate', 'Ferngate', 'Full Stack Engineer', 'Ashby', null, 'found', A('Scout is scoring'), { ps: 3.9, m: 2 }),
    mk('orchard', 'Orchard Labs', 'Software Engineer', 'Greenhouse', null, 'found', A('Screening'), { ps: 4.1, m: 1 }),
    mk('pavilion', 'Pavilion Cloud', 'Backend Engineer', 'Greenhouse', null, 'found', A('Checking the posting'), { ps: 2.7 }),
    mk('ravenmoor', 'Ravenmoor', 'Platform Engineer', 'Ashby', null, 'found', A('Checking the posting'), { ps: 4.0 }),
    mk('kestrel', 'Kestrel Data', 'Software Engineer, Platform', 'Ashby', 4.4, 'prep', A('Reviewer is checking', 'blue'), { m: 3 }),
    mk('halcyon', 'Halcyon Health', 'Backend Engineer', 'Greenhouse', 4.1, 'prep', A('Writing answers', 'blue'), { m: 1 }),
    mk('tallow', 'Tallow & Co', 'Platform Engineer', 'Greenhouse', 4.0, 'prep', A('Back with findings, round 2', 'orange', 'alert'), { m: 2 }),
    mk('marlow', 'Marlow AI', 'Senior Software Engineer', 'Ashby', 4.0, 'prep', A('Reading the form', 'blue'), { m: 0 }),
    mk('orbital', 'Orbital Health', 'Backend Engineer', 'Greenhouse', 4.5, 'needs', A('Approve the brief', 'orange', 'alert')),
    mk('plover', 'Plover Systems', 'Staff Engineer', 'Lever', 4.2, 'needs', A('Answer sheet ready', 'orange', 'alert')),
    mk('quill', 'Quill Labs', 'Software Engineer', 'Greenhouse', 4.0, 'needs', A('Question: notice period', 'orange', 'alert'), { question: { short: 'notice period', q: 'The form asks: "What is your notice period?" Your profile does not say.' } }),
    mk('sable', 'Sable Group', 'Backend Engineer', 'Workable', 4.1, 'needs', A('Answer sheet ready', 'orange', 'alert')),
    mk('brightloop', 'Brightloop', 'Software Engineer', 'Greenhouse', 4.6, 'ready', A('Next in the daily run', 'gray')),
    mk('cinder', 'Cinder Works', 'Backend Engineer', 'Greenhouse', 4.3, 'ready', A('Next in the daily run', 'gray')),
    mk('aldermoor', 'Aldermoor', 'Full Stack Engineer', 'Ashby', 4.2, 'ready', A('Next in the daily run', 'gray'), { needsCode: true }),
    mk('pinecrest', 'Pinecrest Labs', 'Platform Engineer', 'Greenhouse', 4.4, 'applied', A('Submitted 9:12 AM', 'green', 'check'), { at: '9:12 AM', day: 6 }),
    mk('mosaic', 'Mosaic Systems', 'Software Engineer', 'Greenhouse', 4.3, 'applied', A('Confirmed by email', 'green', 'check'), { at: '9:02 AM', day: 6 }),
    mk('harbor', 'Harbor & Pine', 'Backend Engineer', 'Ashby', 4.1, 'applied', A('Submitted 9:31 AM', 'green', 'check'), { at: '9:31 AM', day: 6 }),
    mk('fieldnote', 'Fieldnote', 'Software Engineer', 'Greenhouse', 4.2, 'applied', A('Submitted 9:47 AM', 'green', 'check'), { at: '9:47 AM', day: 6 }),
    mk('glasshouse', 'Glasshouse Ltd', 'Backend Engineer', 'Greenhouse', 4.0, 'applied', A('Submitted 8:58 AM', 'green', 'check'), { at: '8:58 AM', day: 6 }),
    mk('sundial', 'Sundial Labs', 'Full Stack Engineer', 'Ashby', 4.1, 'applied', A('Submitted 9:03 AM', 'green', 'check'), { at: '9:03 AM', day: 6 }),
    mk('meridian', 'Meridian Works', 'Software Engineer', 'Greenhouse', 4.3, 'applied', A('Submitted 9:19 AM', 'green', 'check'), { at: '9:19 AM', day: 6 }),
    mk('nightjar', 'Nightjar Software', 'Backend Engineer', 'Greenhouse', 4.3, 'applied', A('Submitted Fri 9:41 AM', 'green', 'check'), { at: 'Fri 9:41 AM', day: 3 }),
    mk('copperline', 'Copperline Data', 'Platform Engineer', 'Greenhouse', 4.0, 'applied', A('Confirmed by email', 'green', 'check'), { at: 'Thu 9:05 AM', day: 2 }),
    mk('wrenfield', 'Wrenfield', 'Software Engineer', 'Ashby', 4.2, 'applied', A('Submitted Wed 9:24 AM', 'green', 'check'), { at: 'Wed 9:24 AM', day: 1 }),
    mk('ashgrove', 'Ashgrove Labs', 'Backend Engineer', 'Greenhouse', 4.1, 'applied', A('Submitted Tue 9:10 AM', 'green', 'check'), { at: 'Tue 9:10 AM', day: 0 }),
    mk('thistle', 'Thistle & Co', 'Full Stack Engineer', 'Ashby', 4.1, 'applied', A('Submitted Sat 9:12 AM', 'green', 'check'), { at: 'Sat 9:12 AM', day: 4 }),
    mk('quarry', 'Quarry Systems', 'Software Engineer', 'Greenhouse', 4.0, 'applied', A('Submitted Sun 9:30 AM', 'green', 'check'), { at: 'Sun 9:30 AM', day: 5 }),
    mk('corvid', 'Corvid Software', 'Backend Engineer', 'Greenhouse', 4.5, 'replies', A('Interview request', 'blue', 'mail'), { at: 'Fri 9:15 AM', day: 3 }),
    mk('delphine', 'Delphine Systems', 'Software Engineer', 'Ashby', 4.2, 'replies', A('Recruiter question', 'orange', 'mail'), { at: 'Fri 9:40 AM', day: 3 }),
    mk('redwater', 'Redwater Systems', 'Platform Engineer', 'Greenhouse', 4.0, 'replies', A('Rejected', 'red', 'mail'), { at: 'Thu 9:20 AM', day: 2 }),
  ];
  const NEW = [['Amberly', 'Backend Engineer'], ['Basalt Systems', 'Software Engineer'], ['Cedarline', 'Platform Engineer'], ['Driftwood Labs', 'Backend Engineer'], ['Elmstead', 'Full Stack Engineer'], ['Fennel & Co', 'Software Engineer'], ['Granite Bay', 'Backend Engineer'], ['Hollybrook', 'Software Engineer'], ['Ironwood Data', 'Platform Engineer'], ['Juniper Works', 'Backend Engineer'], ['Kingfisher', 'Software Engineer'], ['Lindenfield', 'Full Stack Engineer'], ['Maplecrest', 'Backend Engineer'], ['Northgate Labs', 'Software Engineer'], ['Oakhurst', 'Platform Engineer'], ['Pebblestone', 'Backend Engineer'], ['Quillon', 'Software Engineer'], ['Rosewell', 'Backend Engineer'], ['Stonebridge', 'Software Engineer'], ['Thornfield', 'Full Stack Engineer'], ['Umberly', 'Backend Engineer'], ['Vantage Hill', 'Software Engineer'], ['Willowmere', 'Platform Engineer'], ['Yarrow Systems', 'Backend Engineer']];
  NEW.forEach(([co, role], i) => jobs.push(mk('q' + i, co, role, i % 3 === 2 ? 'Ashby' : 'Greenhouse', 4 + (i * 3 % 8) / 10, 'needs', A('Approve the brief', 'orange', 'alert'), i === 4 ? { flag: 'New answer: visa sponsorship wording' } : i === 11 ? { flag: 'Reviewer finding: a claim needs a check' } : i === 17 ? { score: 3.8 } : {})));
  [['Vellum Works', 'Senior Java Engineer', 'Greenhouse', 'Excluded word in title: Java'], ['Cobalt Row', 'Engineering Manager', 'Ashby', 'Excluded word in title: Manager'], ['Saltmarsh', 'Software Engineer', 'Workable', 'On-site only, outside your locations'], ['Ember & Vale', 'Backend Engineer', 'Lever', 'Requires 10+ years'], ['Tinderbox', 'Full Stack Engineer', 'Greenhouse', 'Scout scored it 2.4, below 3.0']].forEach(([co, role, plat, reason], i) => jobs.push(mk('sk' + i, co, role, plat, i === 4 ? 2.4 : null, 'skipped', A('Skipped', 'gray'), { reason })));
  jobs.forEach(seedEv);
  jobs.filter(j => j.col === 'skipped').forEach(j => { j.ev = [j.ev[0], { t: '6:04 AM', x: 'Skipped: ' + j.reason }]; });
  const pool = [
    mk('whitlock', 'Whitlock Systems', 'Software Engineer', 'Greenhouse', null, 'found', A('Checking the posting'), { ps: 4.2 }),
    mk('evergreen', 'Evergreen Data', 'Backend Engineer', 'Ashby', null, 'found', A('Checking the posting'), { ps: 4.0 }),
    mk('larkspur', 'Larkspur', 'Full Stack Engineer', 'Lever', null, 'found', A('Checking the posting'), { ps: 3.8 }),
    mk('tidewater', 'Tidewater', 'Software Engineer', 'Workday', null, 'found', A('Checking the posting'), { ps: 2.6 }),
  ];
  const replies = [
    { id: 'r1', co: 'Corvid Software', from: 'Jordan Lee', addr: 'jordan.lee@corvid.example', subject: 'Interview for Backend Engineer', time: '10:42 AM', tone: 'blue', label: 'Interview request', unread: true,
      body: ['Hi Alex,', 'Thanks for applying to the Backend Engineer role at Corvid Software. We would like to set up a 45-minute call with our engineering lead.', 'Could you share a few times that work for you on Wednesday or Thursday?', 'Best,\nJordan'] },
    { id: 'r2', co: 'Delphine Systems', from: 'Mei Tanaka', addr: 'mei.tanaka@delphine.example', subject: 'Quick question about your application', time: '9:58 AM', tone: 'orange', label: 'Question', unread: true,
      body: ['Hi Alex,', 'Thanks for your application. Before we move on, can you confirm that you could work from our Denver office two days a week?', 'Thanks,\nMei'] },
    { id: 'r3', co: 'Mosaic Systems', from: 'Careers team', addr: 'careers@mosaic.example', subject: 'We received your application', time: 'Yesterday', tone: 'green', label: 'Confirmation', unread: false,
      body: ['Hi Alex,', 'Thank you for applying to Mosaic Systems. We have received your application and will be in touch if there is a match.', 'The Mosaic hiring team'] },
    { id: 'r4', co: 'Redwater Systems', from: 'Sam Ortiz', addr: 'sam.ortiz@redwater.example', subject: 'Update on your application', time: 'Yesterday', tone: 'red', label: 'Rejected', unread: false,
      body: ['Hi Alex,', 'Thank you for your interest in Redwater Systems. We have decided to move forward with other candidates for this role.', 'We wish you the best,\nSam'] },
  ];
  return {
    screen: 'home', cov: { w: 0, d: 0, s: 'gh' }, arange: 90, abars: 7, ametric: 'applied', aday: null, hf: 'all', hsrc: '', hloc: '', hmin: 0, hrem: false, hsort: 'match', hview: 'grid', hn: 12, tab: 'live', jobId: null, jobs, pool, replies, readId: 'r1',
    drafts: [{ who: 'Priya Nair', co: 'Kestrel Data', status: 'Draft', time: 'Yesterday' }, { who: 'Marcus Webb', co: 'Ferngate', status: 'Sent by you', time: 'Friday' }, { who: 'Elena Kovacs', co: 'Halcyon Health', status: 'Replied', time: 'Thursday' }],
    t: 665, appliedToday: 7, cap: 60, start: '09:00', dry: false, modes: { Greenhouse: 'approve', Ashby: 'approve' }, streak: { Greenhouse: 23, Ashby: 8 }, batch: 15, unsel: {}, paused: false, speed: 1, q: '',
    filling: { id: 'brightloop', phase: 'fill', p: FIELDS[6].e + 0.3, q: 0, taken: false }, run: { active: true, only: null, count: 0 },
    flash: {}, n: 0, pipeN: 0, rr: { f: 0, p: 0 }, replyDone: false,
    profileText: SAMPLE_PROFILE, outJob: 'kestrel', out: { state: 'idle' }, sample: 0, draftReplies: {},
    view: 'board', sort: { k: 'match', d: -1 },
    chat: { open: false, msgs: [{ r: 'ai', t: 'I am Axo. Paste a job link and I will add it, or ask where the search stands. I cannot approve, submit or send anything. That stays with you.', tools: [], actions: [] }] },
    sources: [
      { id: 'gh', name: 'Greenhouse company boards', plat: 'Greenhouse', n: 490, unit: 'boards', fill: true, on: true, sched: '6 AM · 12 PM · 6 PM', thr: 3.0, last: '6:00 AM', found: 38, kept: 7, next: '12:00 PM' },
      { id: 'ab', name: 'Ashby company boards', plat: 'Ashby', n: 198, unit: 'boards', fill: true, on: true, sched: '6 AM · 12 PM · 6 PM', thr: 3.0, last: '6:00 AM', found: 12, kept: 3, next: '12:00 PM' },
      { id: 'lv', name: 'Lever company boards', plat: 'Lever', n: 227, unit: 'boards', fill: false, on: true, sched: '6 AM · 12 PM · 6 PM', thr: 3.5, last: '6:00 AM', found: 21, kept: 2, next: '12:00 PM' },
      { id: 'wd', name: 'Workday sites', plat: 'Workday', n: 166, unit: 'sites', fill: false, on: false, sched: 'Daily 6 AM', thr: 3.5, last: 'Dec 14', found: 0, kept: 0, next: null },
      { id: 'gs', name: 'Search across job platforms', plat: 'Web search', n: 36, unit: 'platforms', fill: false, on: true, sched: 'Daily 6 AM', thr: 3.5, last: '6:00 AM', found: 17, kept: 1, next: 'Tomorrow 6 AM' },
    ],
  };
}
function seedEv(j) {
  const d = { found: 0, prep: 1, needs: 2, ready: 3, applied: 4, replies: 4 }[j.col];
  const e = [{ t: '6:02 AM', x: 'Found by the morning ingest' }];
  if (d >= 1) e.push({ t: '6:20 AM', x: `Screen passed. Scout scored it ${j.score}.` });
  if (d >= 2) e.push({ t: '7:05 AM', x: 'Answers written. Fact check and Reviewer passed.' });
  if (d >= 3 && !j.guided) e.push({ t: '8:52 AM', x: 'You approved the brief' });
  if (d >= 4) e.push({ t: j.at || '9:10 AM', x: j.guided ? 'Submitted by you' : 'Gate passed. Submitted. Confirmation page checked.' });
  j.ev = e;
}
let S = initial();
const byCol = c => S.jobs.filter(j => j.col === c);
const jobById = id => S.jobs.find(j => j.id === id);
const ev = (j, x) => j.ev.push({ t: clock(), x });
const flash = j => { S.flash[j.id] = Date.now(); };
const detect = u => { u = u.toLowerCase(); if (/greenhouse/.test(u)) return ['Greenhouse', true]; if (/ashby/.test(u)) return ['Ashby', true]; if (/lever/.test(u)) return ['Lever', false]; if (/workable/.test(u)) return ['Workable', false]; if (/workday/.test(u)) return ['Workday', false]; if (/smartrecruiters/.test(u)) return ['SmartRecruiters', false]; if (/linkedin\./.test(u)) return ['LinkedIn', false]; return ['Other site', false]; };

/* ---------- toast and modal ---------- */
function toast(text, action) {
  const el = document.createElement('div'); el.className = 'toast'; el.setAttribute('role', 'status');
  el.innerHTML = `<span>${esc(text)}</span>${action ? `<button type="button" data-act="${action.act}" data-id="${action.id || ''}">${action.label}</button>` : ''}`;
  const box = $('#toast'); while (box.children.length >= 3) box.firstChild.remove(); box.appendChild(el); setTimeout(() => el.remove(), action ? 6000 : 3800);
}
function openModal(html) { const m = $('#modal'); m.classList.remove('side'); m.innerHTML = `<div class="dlg" role="dialog" aria-modal="true">${html}</div>`; m.classList.add('on'); const f = m.querySelector('input,button.pri'); if (f) f.focus(); }
function closeModal() { const m = $('#modal'); m.classList.remove('on', 'side'); m.innerHTML = ''; }

/* ---------- chrome ---------- */
const NAV = [['home', 'home', 'Home'], ['board', 'board', 'Jobs'], ['review', 'check', 'Review'], ['today', 'sun', 'Today'], ['activity', 'chart', 'Activity'], ['outreach', 'send', 'Outreach']];
const NAV2 = [['sources', 'db', 'Sources'], ['profile', 'user', 'Profile and criteria'], ['controls', 'sliders', 'Controls'], ['how', 'flow', 'How it works']];
const unread = () => S.replies.filter(r => r.unread).length;
const modeLabel = () => { if (S.dry) return 'Dry run'; const v = Object.values(S.modes); return v.every(m => m === 'auto') ? 'Automatic' : v.every(m => m === 'approve') ? 'Approve mode' : 'Mixed modes'; };
const flags = j => [j.question && 'A question for you', j.flag, j.score < 4 && `Lower score: ${j.score.toFixed(1)}`].filter(Boolean);
const waiting = () => S.jobs.filter(j => j.col === 'needs' && !j.guided);
const queue = () => waiting().filter(j => !flags(j).length).sort((a, b) => b.score - a.score);
const flagged = () => waiting().filter(j => flags(j).length);
function release(j, how) { j.proofFail = false; j.col = 'ready'; j.act = A('Next in the daily run'); ev(j, how); flash(j); }
function reviewInner() {
  const q = queue(), f = flagged(), batch = q.slice(0, S.batch), n = batch.filter(j => !S.unsel[j.id]).length, batches = Math.ceil(q.length / S.batch), guided = byCol('needs').filter(j => j.guided).length;
  const who = j => `${av(j.co, 'sm')}<span class="kn" style="flex:1"><b>${esc(j.co)}</b><span class="r">${esc(j.role)} · ${j.plat}</span></span>`;
  const list = batch.length ? `<section class="card"><div class="rv-h"><div><b>Batch 1 of ${batches}</b><div class="small">${q.length} clean application${q.length === 1 ? '' : 's'} waiting. Untick any you want to hold back.</div></div><span class="sp row wrap"><span class="small">Batch size</span><span class="seg" role="group" aria-label="Batch size">${[10, 15, 20].map(k => `<button type="button" data-act="batch" data-v="${k}" aria-pressed="${S.batch === k}">${k}</button>`).join('')}</span></span></div>
  <div class="rv">${batch.map(j => `<div class="rv-r"><input type="checkbox" data-pick="${j.id}" ${S.unsel[j.id] ? '' : 'checked'} aria-label="Include ${esc(j.co)}">${who(j)}${ring(j.score)}<button type="button" class="btn ghost" data-act="open" data-id="${j.id}">View brief</button></div>`).join('')}</div>
  <div class="rv-f">${btn(`Approve ${n} application${n === 1 ? '' : 's'}`, 'approvebatch', 'pri', { icon: 'check', dis: !n })}<span class="small">Fact check and reviewer passed on all of these.</span></div></section>` : `<section class="card cardp rv-empty">${axo('idle', 96)}<b>No clean applications are waiting</b><span class="small">New ones appear here as they are prepared.</span></section>`;
  const fl = f.length ? `<section class="card"><div class="rv-h"><div><b>Look at these one by one</b><div class="small">They are never part of a batch, and they wait for you in automatic mode too.</div></div></div><div class="rv">${f.map(j => `<div class="rv-r">${who(j)}<span class="rv-why">${flags(j).map(x => chip(esc(x), 'orange', { icon: 'alert' })).join('')}</span>${btn('Review', 'open', 'sec', { id: j.id })}</div>`).join('')}</div></section>` : '';
  return `${list}${fl}<div class="note">${ic('alert', 18, 2)}<div>Mode: <b>${Object.entries(S.modes).map(([k, v]) => k + ' ' + (v === 'auto' ? 'automatic' : 'approve')).join(', ')}</b>${S.dry ? ', dry run on' : ''}. ${guided ? `${guided} guided job${guided > 1 ? 's' : ''} on other platforms are filled by you from their answer sheets. ` : ''}<button type="button" class="btn ghost" data-act="nav" data-to="controls">Change mode</button></div></div>`;
}
const reviewSig = () => JSON.stringify([queue().map(j => j.id), flagged().map(j => j.id), S.batch, S.unsel, S.modes, S.dry]);
const screenReview = () => { S._rsig = reviewSig(); return `<div class="pad stack" id="rvw" style="max-width:820px">${reviewInner()}</div>`; };
function paintReview() { const el = $('#rvw'), sig = reviewSig(); if (el && sig !== S._rsig) { S._rsig = sig; el.innerHTML = reviewInner(); } }
function modeRows() {
  return Object.keys(S.modes).map(p => `<div style="align-items:flex-start;flex-wrap:wrap"><span style="flex:1 1 200px">${p}<div class="small">${S.streak[p]} approved in a row without edits${S.streak[p] >= 20 ? '' : ' (20 suggested before automatic)'}</div></span><span class="row wrap"><span class="seg" role="group" aria-label="${p} mode">${[['approve', 'Approve'], ['auto', 'Automatic']].map(([k, l]) => `<button type="button" data-act="platmode" data-p="${p}" data-v="${k}" aria-pressed="${S.modes[p] === k}">${l}</button>`).join('')}</span>${btn('Test a failed check', 'failcheck', 'ghost', { id: p })}</span></div>`).join('');
}
function setMode(p, v) {
  S.modes[p] = v; let n = 0;
  if (v === 'auto') queue().filter(j => j.plat === p).forEach(j => { release(j, 'Automatic mode: released by the rules'); j.auto = true; n++; });
  else S.jobs.filter(j => j.plat === p && j.col === 'ready' && j.auto && !(S.filling && S.filling.id === j.id)).forEach(j => { j.auto = false; j.col = 'needs'; j.act = A('Approve the brief', 'orange', 'alert'); n++; });
  return n;
}
function side() {
  const on = S.screen === 'job' ? 'board' : S.screen;
  const item = ([k, i, l]) => `<button type="button" class="nav${on === k ? ' on' : ''}" data-act="nav" data-to="${k}"${on === k ? ' aria-current="page"' : ''}>${ic(i)}<span>${l}</span>${k === 'review' && waiting().length ? `<span class="badge">${waiting().length}</span>` : ''}${k === 'today' && unread() ? `<span class="badge">${unread()}</span>` : ''}</button>`;
  if (!$('#sidebody')) $('#side').innerHTML = '<div class="brand"><span id="brandaxo"></span>AxoFlow</div><div id="sidebody"></div>';
  const bm = S.filling && !S.filling.taken && !S.paused ? 'work' : 'idle', ba = $('#brandaxo');
  if (ba.dataset.m !== bm) { ba.dataset.m = bm; ba.innerHTML = axo(bm, 44); }
  $('#sidebody').innerHTML = `<div class="navh">Pipeline</div>${NAV.map(item).join('')}<div class="navh">Setup</div>${NAV2.map(item).join('')}
  <div class="runbox"><div class="runcard"><div class="small">Next run</div><div style="font-weight:600">Tomorrow, ${fmtT(S.start)}</div><div class="bar"><i style="width:${Math.min(100, S.appliedToday / S.cap * 100)}%"></i></div><div class="small">${S.appliedToday} of ${S.cap} applied today</div><div>${chip(modeLabel(), 'gray')}</div></div><div class="small" style="padding:0 8px">Prototype with sample data</div></div>`;
  const tb = [['home', 'home', 'Home'], ['board', 'board', 'Jobs'], ['review', 'check', 'Review'], ['today', 'sun', 'Today'], ['outreach', 'send', 'Outreach'], ['controls', 'sliders', 'Controls']];
  $('#tabbar').innerHTML = tb.map(([k, i, l]) => `<button type="button" class="${on === k ? 'on' : ''}" data-act="nav" data-to="${k}" aria-label="${l}">${ic(i, 22)}<span>${l}</span></button>`).join('');
}
const dateStr = () => new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
const viewSeg = () => `<div class="seg" role="group" aria-label="View">${[['board', 'Board'], ['list', 'List'], ['timeline', 'Timeline']].map(([k, l]) => `<button type="button" data-act="view" data-v="${k}" aria-pressed="${S.view === k}">${l}</button>`).join('')}</div>`;
function toolbarHtml() {
  const s = S.screen, G = x => `<div class="grow">${x}${themeBtn()}</div>`;
  if (s === 'board') return `<span class="ttl">Jobs</span>${viewSeg()}<label class="search">${ic('search', 14, 2)}<input id="q" type="search" placeholder="Search jobs" aria-label="Search jobs" value="${esc(S.q)}"></label>${G(btn('Run now', 'run', 'sec', { icon: 'play' }) + btn('Paste a link', 'link', 'pri', { icon: 'link' }))}`;
  if (s === 'home') return `<span class="ttl">Home</span>${G(btn('Run now', 'run', 'sec', { icon: 'play' }))}`;
  if (s === 'activity') return `<span class="ttl">Activity</span>${G('')}`;
  if (s === 'review') return `<span class="ttl">Review</span>${G(btn('Run now', 'run', 'sec', { icon: 'play' }))}`;
  if (s === 'today') return `<span class="ttl">Today</span><span class="small">${dateStr()}</span>${G(btn('Run now', 'run', 'sec', { icon: 'play' }))}`;
  if (s === 'outreach') return `<span class="ttl">Outreach</span>${G('')}`;
  if (s === 'sources') return `<span class="ttl">Sources</span>${G(btn('Add a source', 'addsrc', 'pri', { icon: 'plus' }))}`;
  if (s === 'profile') return `<span class="ttl">Profile and criteria</span>${G('')}`;
  if (s === 'controls') return `<span class="ttl">Controls</span>${G('')}`;
  if (s === 'how') return `<span class="ttl">How it works</span>${G('')}`;
  const j = jobById(S.jobId), g = j.guided && j.col === 'needs';
  return `${btn('Jobs', 'nav', 'ghost', { to: 'board', icon: 'back' })}<span class="ttl">${esc(j.co)} · ${esc(j.role)}</span><span id="jstatus">${statusChip(j)}</span>${G(g ? btn('Skip this job', 'skip', 'sec', { id: j.id }) + btn('Mark submitted', 'marksub', 'pri', { id: j.id, icon: 'check' }) : btn('Open posting', 'posting', 'sec', { icon: 'link' }))}`;
}
function statusChip(j) {
  const F = S.filling;
  if (j.hold && j.col === 'ready') return chip('Paused', 'orange', { icon: 'pause' });
  if (F && F.id === j.id) return F.taken ? chip('You have control', 'orange', { dot: true }) : chip(F.phase === 'fill' ? 'Filling now' : F.phase === 'code' ? 'Waiting for the email code' : 'Gate is checking', 'blue', { dot: true });
  const name = { found: 'Found', prep: 'Preparing', needs: 'Needs you', ready: 'Ready', applied: 'Applied', replies: 'Replied', skipped: 'Skipped', saved: 'Saved' }[j.col];
  return chip(name, { found: 'gray', prep: 'blue', needs: 'orange', ready: 'gray', applied: 'green', replies: 'blue', skipped: 'gray', saved: 'gray' }[j.col]);
}
const pausedBanner = () => S.paused ? `<div class="pauseb" role="status">${ic('pause', 16, 2)}Paused. Nothing will run until you turn off Pause all in Controls.</div>` : '';

/* ---------- board ---------- */
function cardHtml(j) {
  const F = S.filling, live = F && F.id === j.id; let act;
  if (live) {
    const n = FIELDS.filter(f => F.p >= f.e).length, pct = F.phase === 'fill' ? Math.min(100, Math.round(F.p / TOTAL * 100)) : 100;
    const lab = F.taken ? chip('You have control', 'orange', { dot: true }) : chip(F.phase === 'fill' ? 'Filling now' : F.phase === 'code' ? 'Waiting for the email code' : 'Gate is checking', 'blue', { dot: true });
    act = `<div style="display:flex;flex-direction:column;gap:6px">${lab}<div class="bar"><i style="width:${pct}%"></i></div><div class="small">${F.phase === 'fill' ? `Filling ${n} of ${FIELDS.length} fields` : F.phase === 'code' ? 'Code lookup is reading your mail' : 'Comparing the form with the brief'}</div></div>`;
  } else act = `<div>${chip(esc(j.act.t), j.act.tone, { icon: j.act.icon })}</div>`;
  const recent = S.flash[j.id] > Date.now() - 1400;
  return `<button type="button" class="kc${live ? ' live' : ''}${recent ? ' flash' : ''}" style="--st:var(--dot-${live ? 'blue' : sTone(j)})" data-act="open" data-id="${j.id}"><div class="kh">${av(j.co, 'sm')}<span class="kn"><b>${esc(j.co)}</b><span class="r">${esc(j.role)}</span></span></div><div class="m"><span>${j.plat}</span>${j.guided ? chip('Guided', 'gray') : ''}${j.userSent ? chip('You sent this', 'blue') : ''}${j.score ? `<span class="sp">${ring(j.score)}</span>` : ''}</div>${act}</button>`;
}
function boardCols() {
  const q = S.q.trim().toLowerCase();
  return COLS.map(([k, name]) => {
    const all = byCol(k), list = q ? all.filter(j => (j.co + ' ' + j.role).toLowerCase().includes(q)) : all;
    return `<section class="col" aria-label="${name}"><div class="colh"><span>${name}</span><span>${all.length}</span></div><div class="cl">${list.map(cardHtml).join('') || '<div class="empty">Nothing here</div>'}</div></section>`;
  }).join('');
}
const skippedList = () => S.jobs.filter(j => j.col === 'skipped');
const qv = () => S.q.trim().toLowerCase();
const visible = () => S.jobs.filter(j => !qv() || (j.co + ' ' + j.role).toLowerCase().includes(qv()));
function stripHtml() {
  const need = byCol('needs').length, shown = S.view === 'list' ? visible().length : null;
  return `<span><b>${S.appliedToday}</b> applied today of ${S.cap}</span><span class="sep">·</span><span><b>${need}</b> need you</span><span class="sep">·</span><span><b>${S.filling ? 1 : 0}</b> filling now</span><span class="sep">·</span><span class="dim">Next run tomorrow at ${fmtT(S.start)}</span>${shown !== null ? `<span class="sep">·</span><span class="dim">Showing ${shown} of ${S.jobs.length} jobs</span>` : ''}<span class="sp">${btn(`Skipped (${skippedList().length})`, 'skipped', 'ghost')}</span>`;
}
const SORTS = { co: j => j.co.toLowerCase(), role: j => j.role.toLowerCase(), loc: j => meta(j)[0], stage: j => { const i = COLS.findIndex(c => c[0] === j.col); return i < 0 ? 9 : i; }, match: j => j.score || 0, src: j => j.plat };
function rowHtml(j) {
  const live = S.filling && S.filling.id === j.id;
  return `<tr class="trow" data-act="open" data-id="${j.id}"><td><button type="button" class="lnk" data-act="open" data-id="${j.id}">${av(j.co, 'sm')}<b>${esc(j.co)}</b></button></td><td>${esc(j.role)}</td><td>${esc(meta(j)[0])}</td><td>${live ? chip('Filling now', 'blue', { dot: true }) : chip(sName(j), sTone(j))}</td><td>${j.score ? ring(j.score) : '<span class="small">Not scored</span>'}</td><td>${j.plat}${j.guided ? ' ' + chip('Guided', 'gray') : ''}</td><td class="small">${live ? 'Filling the form' : esc(j.act.t)}</td></tr>`;
}
function listHtml() {
  const { k, d } = S.sort, f = SORTS[k];
  const rows = visible().sort((a, b) => { const x = f(a), y = f(b); return (x < y ? -1 : x > y ? 1 : 0) * d || a.co.localeCompare(b.co); });
  const th = (key, label) => `<th scope="col" aria-sort="${k === key ? (d > 0 ? 'ascending' : 'descending') : 'none'}"><button type="button" class="thb" data-act="sort" data-k="${key}">${label}${k === key ? ic(d > 0 ? 'up' : 'down', 12, 2.4) : ''}</button></th>`;
  return `<div class="card tw"><table class="tbl"><thead><tr>${th('co', 'Company')}${th('role', 'Role')}${th('loc', 'Location')}${th('stage', 'Status')}${th('match', 'Match')}${th('src', 'Source')}<th scope="col">Update</th></tr></thead><tbody>${rows.map(rowHtml).join('') || '<tr><td colspan="7" class="empty">No jobs match</td></tr>'}</tbody></table></div>`;
}
function tcard(j) {
  const t = (j.at || '').replace(/^[A-Za-z]{3} /, ''), lab = /^Submitted/.test(j.act.t) ? 'Submitted' : j.act.t;
  return `<button type="button" class="tc" style="--st:var(--dot-${sTone(j)})" data-act="open" data-id="${j.id}"><span class="kh">${av(j.co, 'sm')}<span class="kn"><b>${esc(j.co)}</b><span class="r">${esc(j.role)}</span></span></span>${chip(esc(lab), j.act.tone, { icon: j.act.icon })}<span class="small">${esc(t)}</span></button>`;
}
function timelineHtml() {
  const jobs = visible().filter(j => j.day != null && (j.col === 'applied' || j.col === 'replies'));
  return `<div class="tlw">${DAYS.map((d, i) => { const list = jobs.filter(j => j.day === i); return `<section class="tld${i === 6 ? ' today' : ''}" aria-label="${d}"><div class="tlh"><span>${d}${i === 6 ? ' · Today' : ''}</span><span>${list.length}</span></div><div class="cl">${list.map(tcard).join('') || '<div class="empty">No applications</div>'}</div></section>`; }).join('')}</div>`;
}
const viewHtml = () => S.view === 'list' ? listHtml() : S.view === 'timeline' ? timelineHtml() : `<div id="cols">${boardCols()}</div>`;
const screenBoard = () => `<div class="strip" id="strip">${stripHtml()}</div><div id="bview">${viewHtml()}</div>`;
function paintBoard(force) {
  const sig = JSON.stringify([S.view, S.sort, S.jobs.map(j => [j.id, j.col, j.act.t, j.score, S.flash[j.id] > Date.now() - 1400]), S.filling && [S.filling.id, S.filling.phase, S.filling.taken, Math.floor(S.filling.p * 2)], S.appliedToday, S.q]);
  if (!force && sig === S._bsig) return; S._bsig = sig;
  const v = $('#bview'); if (!v) return;
  const keep = [...v.querySelectorAll('#cols,.tw,.tlw,.cl')].map(e => [e.scrollLeft, e.scrollTop]);
  $('#strip').innerHTML = stripHtml(); v.innerHTML = viewHtml();
  [...v.querySelectorAll('#cols,.tw,.tlw,.cl')].forEach((e, i) => { if (keep[i]) { e.scrollLeft = keep[i][0]; e.scrollTop = keep[i][1]; } });
}

/* ---------- home ---------- */
const HF = [['all', 'All found', () => true], ['flight', 'In flight', j => ['found', 'prep', 'ready'].includes(j.col)], ['needs', 'Needs you', j => j.col === 'needs'], ['applied', 'Applied', j => j.col === 'applied' || j.col === 'replies'], ['saved', 'Saved', j => j.col === 'saved'], ['skipped', 'Skipped', j => j.col === 'skipped']];
const foundOn = j => j.day != null && j.day < 6 ? DAYS[j.day] : 'Today';
const openCol = j => ['found', 'prep', 'needs', 'ready'].includes(j.col);
const opts = (id, label, list, cur) => `<select class="fsel" data-home="${id}" aria-label="${label}">${list.map(([v, t]) => `<option value="${esc(v)}"${String(cur) === String(v) ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
function jobCard(j) {
  const live = S.filling && S.filling.id === j.id, [loc, pay] = meta(j);
  const main = j.col === 'needs' ? btn(j.guided ? 'Answer sheet' : 'Review', 'open', 'pri', { id: j.id }) : j.col === 'skipped' ? btn('Restore', 'undo', 'sec', { id: j.id }) : j.col === 'saved' ? btn('Bring back', 'unsave', 'pri', { id: j.id }) : live ? chip('Filling now', 'blue') + btn('Pause', 'holdjob', 'sec', { id: j.id }) : j.col === 'ready' && j.hold ? btn('Resume', 'resumejob', 'pri', { id: j.id }) : chip(sName(j), sTone(j));
  return `<article class="card jc"><div class="jc-top a${hash(j.co) % 5}" data-act="peek" data-id="${j.id}"><div class="jc-h"><div><b>${esc(loc)}</b><div class="small">Found ${foundOn(j).replace('Today', 'today')} · ${j.plat}</div></div>${j.score ? ring(j.score) : '<span class="small">Not scored</span>'}</div><h3>${esc(j.role)}</h3><div class="small">${pay}${j.col === 'skipped' ? ' · ' + esc(j.reason) : ''}</div><button type="button" class="btn ghost jc-d" data-act="peek" data-id="${j.id}">Read description</button></div>
  <div class="jc-f">${av(j.co)}<b class="jc-co">${esc(j.co)}</b>${(openCol(j) || j.col === 'saved') && !live ? btn('Pass', 'pass', 'sec', { id: j.id }) : ''}${openCol(j) && !live ? btn('Save', 'save', 'sec', { id: j.id, aria: 'Save ' + j.co + ' for later' }) : ''}${main}</div></article>`;
}
function homeRows() {
  const f = HF.find(x => x[0] === S.hf)[2], link = /^https?:/i.test(S.q.trim());
  return (link ? S.jobs : visible()).filter(j => f(j) && (!S.hsrc || j.plat === S.hsrc) && (!S.hloc || meta(j)[0] === S.hloc) && (j.score || 0) >= S.hmin && (!S.hrem || meta(j)[0].startsWith('Remote')))
    .sort((a, b) => S.hsort === 'new' ? (b.day ?? 6) - (a.day ?? 6) : (openCol(b) - openCol(a)) || (b.score || 0) - (a.score || 0));
}
function homeInner() {
  const all = visible(), rows = homeRows(), shown = rows.slice(0, S.hn), found = S.sources.reduce((n, x) => n + (x.on ? x.found : 0), 0), ready = byCol('ready');
  const sent = S.jobs.filter(j => j.col === 'applied').sort((a, b) => b.day - a.day).slice(0, 4);
  const mini = j => `<button type="button" class="mini" data-act="open" data-id="${j.id}">${av(j.co, 'sm')}<span class="kn"><b>${esc(j.co)}</b><span class="r">${esc(j.role)}</span></span></button>`;
  const uniq = a => [...new Set(a)].sort();
  const list = S.hview === 'list'
    ? `<div class="card tw"><table class="tbl"><thead><tr>${['Position', 'Source', 'Match', 'Status', 'Note', 'Found'].map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${shown.map(j => `<tr class="trow" data-act="open" data-id="${j.id}"><td><button type="button" class="lnk" data-act="open" data-id="${j.id}">${av(j.co, 'sm')}<span class="kn"><b>${esc(j.co)}</b><span class="r">${esc(j.role)}</span></span></button></td><td>${j.plat}</td><td>${j.score ? ring(j.score) : '<span class="small">Not scored</span>'}</td><td>${chip(sName(j), sTone(j))}</td><td class="small">${esc(j.col === 'skipped' ? j.reason : j.act.t)}</td><td class="small">${foundOn(j)}</td></tr>`).join('')}</tbody></table></div>`
    : `<div class="jg">${shown.map(jobCard).join('')}</div>`;
  return `<div class="hmain stack">
    <div class="row wrap"><span class="seg" role="group" aria-label="Filter by status">${HF.map(([k, l, g]) => `<button type="button" data-act="hf" data-v="${k}" aria-pressed="${S.hf === k}">${l} ${all.filter(g).length}</button>`).join('')}</span></div>
    <div class="row wrap">${opts('hsrc', 'Source', [['', 'All sources'], ...uniq(S.jobs.map(j => j.plat)).map(v => [v, v])], S.hsrc)}${opts('hloc', 'Location', [['', 'Anywhere'], ...uniq(S.jobs.map(j => meta(j)[0])).map(v => [v, v])], S.hloc)}${opts('hmin', 'Minimum match', [[0, 'Any match'], [3, '3.0 and up'], [4, '4.0 and up'], [4.5, '4.5 and up']], S.hmin)}
      <button type="button" class="fsel" data-act="hrem" aria-pressed="${S.hrem}">Remote only</button>
      <span class="sp row wrap">${opts('hsort', 'Sort', [['match', 'Best match'], ['new', 'Newest']], S.hsort)}<span class="seg" role="group" aria-label="Layout">${[['grid', 'Cards'], ['list', 'List']].map(([k, l]) => `<button type="button" data-act="hview" data-v="${k}" aria-pressed="${S.hview === k}">${l}</button>`).join('')}</span>${queue().length ? btn('Review next batch', 'reviewneeds', 'pri') : ''}</span></div>
    <div class="small">${rows.length} job${rows.length === 1 ? '' : 's'} shown. The last searches returned ${found} postings.</div>
    ${shown.length ? list : '<div class="card cardp rv-empty"><b>No jobs match these filters</b></div>'}
    ${rows.length > shown.length ? `<div>${btn(`Show more (${rows.length - shown.length} left)`, 'hmore', 'sec')}</div>` : ''}
  </div>
  <aside class="hrail stack" aria-label="Axo">
    <div class="card cardp stack"><div class="row">${axo(S.filling && !S.paused ? 'work' : 'idle', 48)}<div><b>Axo</b><div class="small">${S.paused ? 'Paused' : S.filling ? 'Filling a form' : 'Waiting for the next run'} · ${modeLabel()}</div></div></div><div class="row wrap">${btn('Ask Axo', 'chat', 'sec')}${btn('Activity', 'nav', 'ghost', { to: 'activity' })}${btn('Change mode', 'nav', 'ghost', { to: 'controls' })}</div></div>
    <div class="card cardp stack"><div class="h">Applied · ${S.appliedToday} today</div>${sent.map(mini).join('') || '<span class="small">Nothing sent yet</span>'}</div>
    <div class="card cardp stack"><div class="h">Up next</div>${ready.slice(0, 4).map(mini).join('') || '<span class="small">Nothing approved yet</span>'}</div>
    <div class="card cardp stack"><div class="h">Saved for later</div>${S.jobs.filter(j => j.col === 'saved').slice(0, 4).map(mini).join('') || '<span class="small">Nothing saved</span>'}</div>
    <div class="card cardp stack"><div class="h">Searches</div><span class="small">${S.sources.filter(x => x.on).length} sources on</span><div>${btn('Sources', 'nav', 'ghost', { to: 'sources' })}</div></div>
  </aside>`;
}
const DUTIES = {
  Backend: ['Design and run services that handle millions of requests a day.', 'Own the data model and keep queries fast as tables grow.', 'Write the tests and dashboards that show when something is wrong.', 'Share the on-call rota and write up what you learn from incidents.'],
  Platform: ['Run the Kubernetes clusters that product teams deploy to.', 'Make builds and releases faster and safer.', 'Set up the logging, metrics and alerts other teams rely on.', 'Share the on-call rota and write up what you learn from incidents.'],
  'Full Stack': ['Build features from the database to the screen.', 'Work with design on React and TypeScript interfaces.', 'Keep the API contracts between front end and back end clear.', 'Review code and help the team ship in small steps.'],
  '': ['Build and ship features from design to production.', 'Review code and keep the codebase easy to change.', 'Fix problems reported by customers and find their cause.', 'Write down decisions so the next person understands them.'],
};
const jd = j => {
  const kind = Object.keys(DUTIES).find(k => j.role.includes(k)), yrs = 3 + hash(j.co) % 4;
  return { yrs, about: `${j.co} is a software company of about ${50 + hash(j.co) % 9 * 50} people. The team is small, and engineers own what they build.`,
    intro: `We are hiring a ${j.role} to join the team that keeps our product fast and dependable.`, duties: DUTIES[kind],
    must: [`${yrs}+ years of software engineering experience.`, 'Strong in Go, Java or a similar language.', 'Comfortable with PostgreSQL or another relational database.', 'Clear written communication.'],
    nice: ['Experience with Kafka or another streaming system.', 'Kubernetes in production.'],
    perks: ['Health, dental and vision cover.', '20 days of paid leave, plus public holidays.', 'A yearly learning budget.'] };
};
function jdHtml(j) {
  const d = jd(j), [loc, pay] = meta(j), ul = l => `<ul>${l.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`, h = (t, body) => `<div class="h">${t}</div>${body}`;
  return `<div class="jd stack"><div class="row wrap">${[loc, loc.startsWith('Remote') ? 'Remote' : 'Hybrid', 'Full-time', d.yrs + '+ years', pay].map(x => chip(esc(x), 'gray')).join('')}</div>
  ${h('Why this match', `<div>${j.col === 'skipped' ? esc('Skipped: ' + j.reason) : j.score ? `Scored ${j.score.toFixed(1)} of 5 against your criteria.` : 'Not scored yet.'}</div>`)}
  ${h('About ' + esc(j.co), `<div>${esc(d.about)}</div>`)}
  ${h('The role', `<div>${esc(d.intro)}</div>`)}
  ${h('What you will do', ul(d.duties))}
  ${h('What you need', ul(d.must))}
  ${h('Nice to have', ul(d.nice))}
  ${h('What they offer', ul(d.perks))}
  <div class="small">Sample description. The real one is saved from the posting when the job is found, so you can still read it after the posting closes.</div></div>`;
}
function peek(j) {
  const busy = S.filling && S.filling.id === j.id;
  openModal(`<div class="row peek-h">${av(j.co)}<div style="flex:1;min-width:0"><h2>${esc(j.role)}</h2><div class="small">${esc(j.co)} · ${j.plat} · found ${foundOn(j).replace('Today', 'today')} · ${sName(j)}</div></div>${btn('Close', 'closemodal', 'ghost')}</div>
  <div class="peek-b">${jdHtml(j)}</div>
  <div class="row wrap peek-f">${btn('Open job', 'peekopen', 'pri', { id: j.id })}${openCol(j) && !busy ? btn('Save for later', 'save', 'sec', { id: j.id }) + btn('Pass', 'peekpass', 'sec', { id: j.id }) : ''}${j.col === 'saved' ? btn('Bring back', 'unsave', 'sec', { id: j.id }) : ''}${btn('Original posting', 'posting', 'ghost', { icon: 'link' })}</div>`);
  $('#modal').classList.add('side');
}
const homeSig = () => JSON.stringify([S.hf, S.q, S.hsrc, S.hloc, S.hmin, S.hrem, S.hsort, S.hview, S.hn, S.paused, !!S.filling, S.modes, S.dry, S.jobs.map(j => [j.id, j.col, j.act.t, j.score]), S.sources.map(x => [x.on, x.found])]);
const screenHome = () => { S._hsig = homeSig(); return `<div class="pad stack"><div class="row wrap hbar"><label class="search big">${ic('search', 18, 2)}<input id="q" type="search" placeholder="Search by title or company, or paste a job link" aria-label="Search jobs or paste a link" value="${esc(S.q)}"></label>${btn('Add your own job', 'addjob', 'sec', { icon: 'plus' })}</div><div id="home" class="hgrid">${homeInner()}</div></div>`; };
function paintHome() {
  const el = $('#home'), sig = homeSig(), a = document.activeElement; if (!el || sig === S._hsig || (a && a.tagName === 'SELECT' && el.contains(a))) return; S._hsig = sig;
  el.innerHTML = homeInner();
}

/* ---------- activity ---------- */
const DAY = 864e5, TODAY = Date.UTC(2026, 11, 21), DF = { timeZone: 'UTC' };
const dfmt = (t, o) => new Date(t).toLocaleDateString('en-US', { ...DF, ...o });
function history(n) {
  return Array.from({ length: n }, (_, i) => {
    const t = TODAY - (n - 1 - i) * DAY, h = hash('d' + t), age = (TODAY - t) / DAY, wd = new Date(t).getUTCDay(), weekend = wd === 0 || wd === 6;
    const cap = age > 90 ? 5 : age > 70 ? 15 : age > 45 ? 30 : 60, found = (weekend ? 30 : age > 45 ? 80 : 150) + h % (weekend ? 25 : 70), kept = Math.round(found * (.3 + h % 17 / 100));
    let applied = h % 13 === 0 ? 0 : Math.min(cap, Math.round(kept * (.7 + h % 29 / 100) * (weekend ? .6 : 1)));
    if (age === 0) applied = S.appliedToday;
    const replies = age < 3 ? 0 : Math.round(applied * (.05 + (h >> 3) % 7 / 100)), interviews = age < 6 ? 0 : Math.floor(replies * (.25 + (h >> 5) % 3 / 10));
    return { t, found, kept, applied, replies, interviews };
  });
}
const sum = (a, k) => a.reduce((n, d) => n + d[k], 0);
const pct = (a, b) => b ? (a / b * 100).toFixed(a / b < .1 ? 1 : 0) + '%' : '–';
const METRICS = [['applied', 'Applied'], ['found', 'Found'], ['replies', 'Replies']];
const dayLine = d => `${d.found} found · ${d.kept} kept · ${d.applied} applied · ${d.replies} ${d.replies === 1 ? 'reply' : 'replies'}`;
function calendar(days) {
  const m = S.ametric, max = Math.max(1, ...days.map(d => d[m])), lead = (new Date(days[0].t).getUTCDay() + 6) % 7;
  const cells = Array(lead).fill('<i></i>').concat(days.map(d => { const lv = d[m] ? Math.ceil(d[m] / max * 4) : 0, l = `${dfmt(d.t, { weekday: 'short', month: 'short', day: 'numeric' })}: ${dayLine(d)}`; return `<button type="button" class="cc l${lv}" data-act="aday" data-t="${d.t}" aria-pressed="${S.aday === d.t}" aria-label="${l}" title="${l}"></button>`; }));
  const weeks = Math.ceil(cells.length / 7), start = days[0].t - lead * DAY;
  let last = -1; const months = Array.from({ length: weeks }, (_, w) => { const t = start + w * 7 * DAY + 6 * DAY, mo = new Date(t).getUTCMonth(), lab = mo !== last && w < weeks - 1 ? dfmt(t, { month: 'short' }) : ''; last = mo; return `<span>${lab}</span>`; }).join('');
  return `<div class="calw"><div class="cald" aria-hidden="true"><span>Mon</span><span></span><span>Wed</span><span></span><span>Fri</span><span></span><span></span></div><div class="calx"><div class="calm" aria-hidden="true">${months}</div><div class="cal">${cells.join('')}</div></div></div>
  <div class="row small legend"><span>Less</span>${[0, 1, 2, 3, 4].map(i => `<i class="cc l${i}"></i>`).join('')}<span>More</span><span class="sp">Busiest day: ${max} ${METRICS.find(x => x[0] === m)[1].toLowerCase()}</span></div>`;
}
const GOAL = 50;
function goalCard(year) {
  const month = year.filter(d => new Date(d.t).getUTCMonth() === 11), lead = (new Date(month[0].t).getUTCDay() + 6) % 7;
  let cur = 0, best = 0, run = 0; year.forEach((d, i) => { if (d.applied >= GOAL) { run++; best = Math.max(best, run); } else if (i < year.length - 1) run = 0; }); cur = run;
  const cells = Array(lead).fill('<span></span>').concat(Array.from({ length: 31 }, (_, i) => { const d = month[i]; return d ? `<button type="button" class="gd" data-act="aday" data-t="${d.t}" aria-pressed="${S.aday === d.t}" aria-label="December ${i + 1}: ${d.applied} of ${GOAL} applied" title="December ${i + 1}: ${d.applied} of ${GOAL}"><span>${i + 1}</span><i style="--p:${Math.min(100, Math.round(d.applied / GOAL * 100))}"></i></button>` : `<span class="gd off"><span>${i + 1}</span><i style="--p:0"></i></span>`; }));
  const stat = (v, l) => `<div><b>${v}</b><span class="small">${l}</span></div>`;
  return `<section class="card cardp stack"><div class="row"><b>Daily goal</b><span class="sp small">${GOAL} applications · December</span></div><div class="gstats">${stat(cur, 'day streak')}${stat(best, 'best streak')}${stat(month.filter(d => d.applied >= GOAL).length, 'goal days')}</div><div class="gcal">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(x => `<span class="gw" aria-hidden="true">${x}</span>`).join('')}${cells.join('')}</div></section>`;
}
function bars(year) {
  const days = year.slice(-S.abars), max = Math.max(GOAL, ...days.map(d => d.applied));
  return `<section class="card cardp stack"><div class="row wrap"><b>Applied per day</b><span class="sp seg" role="group" aria-label="Days shown">${[7, 30].map(n => `<button type="button" data-act="abars" data-v="${n}" aria-pressed="${S.abars === n}">${n} days</button>`).join('')}</span></div>
  <div class="bars" style="--goal:${GOAL / max * 100}%">${days.map((d, i) => { const l = `${dfmt(d.t, { month: 'short', day: 'numeric' })}: ${d.applied} applied`; return `<button type="button" data-act="aday" data-t="${d.t}" aria-label="${l}" title="${l}"><i style="height:${d.applied / max * 100}%"></i>${S.abars === 7 ? `<span>${dfmt(d.t, { weekday: 'short' })} · ${d.applied}</span>` : i % 5 === 0 ? `<span>${dfmt(d.t, { day: 'numeric' })}</span>` : ''}</button>`; }).join('')}</div><div class="small">Dashed line: the goal of ${GOAL}.</div></section>`;
}
function screenActivity() {
  const year = history(355), days = year.slice(-S.arange), sel = year.find(d => d.t === S.aday) || year[year.length - 1];
  const t = Object.fromEntries(['found', 'kept', 'applied', 'replies', 'interviews'].map(k => [k, sum(days, k)]));
  let streak = 0; for (let i = days.length - 1; i >= 0 && days[i].applied; i--) streak++;
  const active = days.filter(d => d.applied).length;
  requestAnimationFrame(() => { const x = $('.calx'); if (x) x.scrollLeft = x.scrollWidth; });
  const dayNote = `<div class="note" aria-live="polite">${ic('clock', 18, 2)}<div><b>${dfmt(sel.t, { weekday: 'long', month: 'long', day: 'numeric' })}</b><br>${dayLine(sel)}</div></div>`;
  const tile = (l, v, n) => `<div class="card cardp tile"><div class="small">${l}</div><b>${v}</b><div class="small">${n}</div></div>`;
  const funnel = [['Found', t.found, null], ['Passed screening', t.kept, t.found], ['Applied', t.applied, t.kept], ['Replied', t.replies, t.applied], ['Interview', t.interviews, t.replies]];
  const share = [['Greenhouse', .56, 1.1], ['Ashby', .2, 1.3], ['Lever (by hand)', .13, .7], ['Web search', .11, .6]];
  const weeks = []; for (let i = days.length; i > 0; i -= 7) weeks.push(days.slice(Math.max(0, i - 7), i));
  const table = (head, rows) => `<div class="card tw atw"><table class="tbl"><thead><tr>${head.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  return `<div class="pad stack" style="max-width:1180px">
  <section class="card cardp stack"><div class="row wrap"><b>Activity calendar 2026</b><span class="sp seg" role="group" aria-label="Calendar shows">${METRICS.map(([k, l]) => `<button type="button" data-act="ametric" data-v="${k}" aria-pressed="${S.ametric === k}">${l}</button>`).join('')}</span></div>${calendar(year)}${dayNote}</section>
  <div class="agrid">${bars(year)}${goalCard(year)}</div>
  <div class="row wrap"><span class="seg" role="group" aria-label="Date range">${[[30, '30 days'], [90, '90 days'], [355, 'This year']].map(([v, l]) => `<button type="button" data-act="arange" data-v="${v}" aria-pressed="${S.arange === v}">${l}</button>`).join('')}</span><span class="sp small">Sample history</span></div>
  <div class="tiles">${tile('Applied', t.applied.toLocaleString('en-US'), `${Math.round(t.applied / Math.max(1, active))} a day on ${active} active days`)}${tile('Reply rate', pct(t.replies, t.applied), `${t.replies} replies`)}${tile('Interview rate', pct(t.interviews, t.applied), `${t.interviews} interviews`)}${tile('Current streak', streak + (streak === 1 ? ' day' : ' days'), 'in a row with an application')}</div>
  <section class="card cardp stack"><b>From found to interview</b>${funnel.map(([l, v, of]) => `<div class="fun"><span>${l}</span><span class="funb"><i style="width:${Math.max(.6, v / t.found * 100)}%"></i></span><b>${v.toLocaleString('en-US')}</b><span class="small">${of == null ? '' : pct(v, of) + ' of previous'}</span></div>`).join('')}<div class="small">Replies arrive days later, so the most recent applications pull these rates down.</div></section>
  ${outcomesHtml()}
  <div class="h">By source</div>${table(['Source', 'Found', 'Applied', 'Replies', 'Reply rate'], share.map(([n, f, r]) => { const a = Math.round(t.applied * f), rp = Math.round(t.replies * f * r); return [n, Math.round(t.found * f).toLocaleString('en-US'), a.toLocaleString('en-US'), rp, pct(rp, a)]; }))}
  <div class="h">By week</div>${table(['Week of', 'Found', 'Kept', 'Applied', 'Replies', 'Interviews'], weeks.map(w => [dfmt(w[0].t, { month: 'short', day: 'numeric' }), sum(w, 'found'), sum(w, 'kept'), sum(w, 'applied'), sum(w, 'replies'), sum(w, 'interviews')]))}
  </div>`;
}
const keepScroll = () => { const c = $('#content'), y = c.scrollTop; render(); c.scrollTop = y; };

/* ---------- job ---------- */
function steps(j) {
  const F = S.filling, live = F && F.id === j.id, g = j.guided;
  const names = g ? ['Posting is still open', 'Screen and Scout', 'Answers written', 'Fact check', 'Reviewer', 'You fill the form', 'You press Mark submitted']
    : ['Posting is still open', 'Screen and Scout', 'Answers written', 'Fact check', 'Reviewer', 'You approved', 'Filling the form', 'Gate checks the form', 'Submit'];
  const depth = { found: 1, prep: 2, needs: 5, ready: g ? 5 : 6, applied: names.length, replies: names.length, skipped: 0, saved: 0 }[j.col];
  let cur = depth; if (live) cur = F.phase === 'fill' ? 6 : 7;
  return names.map((n, i) => {
    const st = i < cur ? 'done' : i === cur ? 'now' : 'todo';
    let sub = '';
    if (i === 1 && j.score && st === 'done') sub = `Match ${j.score}`;
    if (st === 'now' && live && F.phase === 'fill') sub = `${FIELDS.filter(f => F.p >= f.e).length} of ${FIELDS.length} fields`;
    else if (st === 'now' && !live && (j.col === 'found' || j.col === 'prep')) sub = j.act.t;
    else if (st === 'now' && j.col === 'needs') sub = 'Waiting for you';
    const ico = st === 'done' ? `<span class="si done">${ic('check', 12, 2.6)}</span>` : st === 'now' ? `<span class="si now"><i></i></span>` : '<span class="si todo"></span>';
    return `<div>${ico}<div style="${st === 'now' ? 'font-weight:600' : st === 'todo' ? 'color:var(--sec)' : ''}">${n}${sub ? `<div class="small" style="font-weight:400">${esc(sub)}</div>` : ''}</div></div>`;
  }).join('');
}
function formHtml(j, mode) {
  const F = S.filling && S.filling.id === j.id ? S.filling : null, why = whyText(j);
  const cells = FIELDS.map((f, i) => {
    const st = mode === 'done' ? 'done' : F ? (F.p >= f.e ? 'done' : F.p >= f.s ? 'now' : 'todo') : 'todo';
    let val = f.t === 'long' ? esc(why) : esc(f.v);
    if (f.t === 'long' && st === 'now') val = esc(why.slice(0, Math.max(1, Math.floor(why.length * (F.p - f.s) / (f.e - f.s))))) + '<i class="caret"></i>';
    if (f.t === 'file') val = `<span style="display:flex;align-items:center;gap:6px">${ic('file', 14, 2)}${val}</span>`;
    if (st === 'todo') val = 'Not filled yet';
    return `<div${f.t === 'long' ? ' class="full"' : ''}><div class="fl">${esc(f.l)}</div><div class="fv ${st}"><span>${val}</span>${st === 'done' ? `<span style="color:#1a6b34">${ic('check', 14, 2.4)}</span>` : ''}</div></div>`;
  }).join('');
  const go = mode === 'done' || (F && F.phase === 'gate');
  return `<div class="form"><div class="full"><div style="font-size:20px;line-height:25px;font-weight:600;letter-spacing:-.01em">${esc(j.role)}</div><div style="color:#5f5f64">${esc(j.co)} · Remote, United States</div></div>${cells}<div class="full" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><span class="sbtn${go ? ' go' : ''}">Submit application</span><span class="small" style="color:#5f5f64">${mode === 'done' ? 'Submitted. The confirmation page was checked.' : S.dry ? 'Dry run: the gate will not click Submit.' : 'The gate checks the form against the approved brief first.'}</span></div></div>`;
}
function browser(j, mode) {
  return `<div class="browser"><div class="btitle"><div class="lights"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i></div><div class="url"><span>${ic('lock', 12, 2)}jobs.example/${esc(j.co.toLowerCase().replace(/[^a-z0-9]+/g, '-'))}/apply</span></div>${chip(mode === 'done' ? 'Saved view' : 'Live', mode === 'done' ? 'gray' : 'blue', { dot: mode !== 'done' })}</div><div class="bbody">${formHtml(j, mode)}</div></div>`;
}
function liveHtml(j) {
  const F = S.filling && S.filling.id === j.id ? S.filling : null;
  if (F) return `<div class="row wrap" style="margin-bottom:12px">${btn('Pause this job', 'holdjob', 'sec', { id: j.id, icon: 'pause' })}<span class="small">Stops before Submit. Other jobs carry on.</span></div>${F.taken ? `<div class="note" style="margin-bottom:12px">${ic('cursor', 18, 2)}<div style="flex:1"><b>You have control.</b> The worker is paused and the browser lease is yours. Give it back to continue.</div>${btn('Give back', 'giveback', 'pri')}</div>` : `<div class="row" style="margin-bottom:12px"><span class="small" style="flex:1">One browser session, shown live. The worker fills only what the approved brief holds.</span>${btn('Take over', 'takeover', 'sec', { icon: 'cursor' })}</div>`}${browser(j, 'fill')}`;
  if (j.col === 'ready' && j.hold) return `<section class="card cardp stack"><div class="h">Paused</div><div>You paused this application. Nothing was sent.</div><div class="small">Resume fills the form again from the start, after checking the posting is still open.</div><div>${btn('Resume', 'resumejob', 'pri', { id: j.id, icon: 'play' })}</div></section>`;
  if (j.col === 'applied' || j.col === 'replies') return `<div class="note" style="margin-bottom:12px;background:var(--green-bg);border-color:transparent;color:var(--green-fg)">${ic('check', 18, 2.4)}<div><b>Submitted.</b> ${esc(j.act.t)}. This is the saved view of the filled form.</div></div>${browser(j, 'done')}`;
  const why = { saved: 'You saved this for later. Nothing is prepared or sent until you bring it back.', found: 'It is still being checked. Nothing is filled until you approve a brief.', prep: 'The Writer and Reviewer are preparing answers. Nothing is filled until you approve.', needs: j.guided ? `We cannot fill ${j.plat} forms yet. Open the Answer sheet tab and fill the form yourself.` : 'Waiting for you to approve the brief. Then it joins the daily run.', ready: j.dry ? 'It was filled in a dry run. Nothing was sent.' : `Approved. It waits for the daily run, tomorrow at ${fmtT(S.start)}, or press Run now.`, skipped: 'This job was skipped.' }[j.col];
  return `<section class="card cardp stack"><div class="h">Live view</div><div>Nothing is being filled for this job right now.</div><div class="small">${esc(why)}</div></section>`;
}
function briefHtml(j) {
  const q = j.question ? `<section class="card cardp stack"><div class="row">${chip('Needs your answer', 'orange', { icon: 'alert' })}</div><div>${esc(j.question.q)}</div><div class="row wrap"><input class="inp" id="qa" style="flex:1 1 220px" placeholder="Type your answer" aria-label="Your answer"><button type="button" class="btn sec" data-act="qchip" data-v="Two weeks">Two weeks</button><button type="button" class="btn sec" data-act="qchip" data-v="One month">One month</button>${btn('Send to the Writer', 'answerq', 'pri', { id: j.id })}</div><div class="small">Your answer goes into the answer bank so it is reused.</div></section>` : '';
  const rows = FIELDS.map(f => `<div class="r"><div class="q">${esc(f.l)}</div><div class="a">${esc(f.t === 'long' ? whyText(j) : f.v)}</div><div>${chip(f.src, 'gray')}</div></div>`).join('');
  const actions = j.col === 'needs' && !j.question ? `<section class="card cardp stack"><div class="row wrap">${btn('Approve the brief', 'approve', 'pri', { id: j.id, icon: 'check' })}<input class="inp" id="cm" style="flex:1 1 200px;width:auto" placeholder="Or send it back with a comment" aria-label="Comment for the Writer">${btn('Send back', 'sendback', 'sec', { id: j.id })}${btn('Skip', 'skip', 'sec', { id: j.id })}</div><div class="small">Only you can approve. ${S.dry ? 'Dry run is on, so approved jobs are filled but never sent.' : 'The worker fills only what this brief holds.'}</div></section>` : j.col === 'needs' ? '' : j.col === 'saved' ? `<div class="row wrap">${btn('Bring back', 'unsave', 'pri', { id: j.id })}<span class="small">Saved for later.</span></div>` : `<div class="small">${j.col === 'prep' || j.col === 'found' ? 'The brief is not ready yet.' : 'You approved this brief.'}</div>`;
  return `<div class="stack">${q}<section class="card"><div class="row" style="padding:12px 14px;border-bottom:1px solid var(--line)"><b>Brief</b><span class="sp row wrap">${flags(j).length ? flags(j).map(x => chip(esc(x), 'orange', { icon: 'alert' })).join('') : chip('Fact check: pass', 'green', { icon: 'check' }) + chip('Reviewer: pass', 'green', { icon: 'check' })}</span></div><div class="sheet">${rows}</div></section>${resumeCard(j)}${actions}</div>`;
}
const RESUME = {
  Skills: ['Java', 'Go', 'PostgreSQL', 'Kafka', 'Kubernetes', 'React', 'TypeScript', 'AWS'],
  'Experience at Northgate Software': ['Built internal dashboards in React and TypeScript.', 'Moved batch jobs to a streaming pipeline, cutting report delays from hours to minutes.', 'Ran services on Kubernetes and shared the on-call rota.', 'Designed PostgreSQL schemas for the billing service.'],
};
const FOCUS = [['Platform', /Kubernetes|AWS|Go$|on-call|streaming/], ['Full Stack', /React|TypeScript|dashboards/], ['Backend', /Go$|PostgreSQL|Kafka|streaming|schemas/], ['', /Go$|PostgreSQL|streaming/]];
const tailor = j => { const re = FOCUS.find(f => j.role.includes(f[0]))[1]; return Object.fromEntries(Object.entries(RESUME).map(([k, l]) => [k, [...l].sort((a, b) => re.test(b) - re.test(a))])); };
function resumeCard(j) {
  const t = S.origResume ? RESUME : tailor(j), same = Object.entries(RESUME).every(([k, l]) => [...l].sort().join('|') === [...tailor(j)[k]].sort().join('|'));
  const moved = (k, x, i) => !S.origResume && RESUME[k].indexOf(x) > i ? `<span class="rmv">${ic('up', 12, 2.4)}moved up</span>` : '';
  return `<section class="card"><div class="row wrap" style="padding:12px 14px;border-bottom:1px solid var(--line)"><b>Résumé for this job</b><span class="sp row wrap">${same ? chip('Same lines, new order', 'green', { icon: 'check' }) : chip('Order check failed', 'red', { icon: 'x' })}<button type="button" class="btn ghost" data-act="origresume" aria-pressed="${!!S.origResume}">${S.origResume ? 'Show tailored order' : 'Show original order'}</button></span></div>
  <div class="cardp stack">${Object.entries(t).map(([k, l]) => `<div class="h">${k}</div><ol class="rlist${k === 'Skills' ? ' inline' : ''}">${l.map((x, i) => `<li>${esc(x)}${moved(k, x, i)}</li>`).join('')}</ol>`).join('')}<div class="small">Nothing is added, removed or reworded.</div></div></section>`;
}
const GSHEET = j => [
  ['Full name', 'Alex Morgan', 'Profile'], ['Email', 'alex.morgan@example.com', 'Profile'], ['Phone', '+1 555 0100', 'Profile'], ['Resume', 'resume-alex-morgan.pdf', 'Profile', 'file'],
  ['LinkedIn URL', 'linkedin.example/in/alex-morgan', 'Profile'], ['Current company', 'Northgate Software', 'Profile'], ['Years with distributed systems', '6', 'Profile'],
  ['Authorized to work in the US?', 'Yes', 'Answer bank'], ['Need visa sponsorship?', 'No', 'Answer bank'], [`Why ${j.co}?`, whyText(j), 'Drafted'],
];
function sheetHtml(j) {
  const rows = GSHEET(j), done = rows.filter((r, i) => j.copied[i]).length;
  const body = rows.map((r, i) => `<div class="r"><div class="q">${esc(r[0])}</div><div class="a">${esc(r[1])}</div><div>${chip(r[2], 'gray')}</div>${j.copied[i] ? `<span class="copied">${ic('check', 13, 2.4)}Copied</span>` : `<span style="min-width:64px;display:flex;justify-content:flex-end"><button type="button" class="ibtn" data-act="copy" data-id="${j.id}" data-k="${i}" aria-label="Copy ${esc(r[0])}">${ic(r[3] || 'copy', 15, 2)}</button></span>`}</div>`).join('');
  return `<div class="stack"><div class="note">${ic('alert', 18, 2)}<div style="flex:1"><b>We cannot fill ${j.plat} forms yet, so you fill this one.</b><br>Open the form, then copy each answer below. Every answer comes from your profile or answer bank.</div>${btn('Open application page', 'posting', 'sec', { icon: 'link' })}</div>
  <section class="card"><div class="row" style="padding:12px 14px;border-bottom:1px solid var(--line)"><b>Answer sheet</b><span class="sp small">${done} of ${rows.length} copied</span></div><div class="sheet">${body}<div class="r" style="align-items:center"><div class="q">Expected salary</div><div class="a"><input class="inp warn" placeholder="Type a number, or leave it blank" aria-label="Expected salary"></div><div>${chip('Not in your profile', 'orange', { icon: 'alert' })}</div><span style="min-width:64px"></span></div></div></section>
  ${resumeCard(j)}<div class="small">After you submit the form yourself, press Mark submitted. The Tracker then looks for the confirmation email.</div></div>`;
}
function mailHtml(r) {
  return `<div class="stack mail"><div><div style="font-size:15px;font-weight:600;line-height:20px">${esc(r.subject)}</div><div class="small">${esc(r.from)} · ${esc(r.addr)} · ${esc(r.time)}</div></div><div class="row wrap">${chip('Tracker: ' + r.label.toLowerCase(), r.tone)}</div><div>${r.body.map(p => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('')}</div>${r.tone === 'red' ? '' : `<div class="row wrap">${S.draftReplies[r.id] ? chip('Draft saved in Outlook', 'green', { icon: 'check' }) : btn('Draft a reply', 'draftreply', 'pri', { id: r.id, icon: 'send' })}</div><div class="small">The draft is saved in Outlook. AxoFlow cannot send email, so you send it.</div>`}</div>`;
}
function repliesTab(j) {
  const rs = S.replies.filter(r => r.co === j.co);
  return rs.length ? `<div class="stack">${rs.map(r => `<section class="card cardp">${mailHtml(r)}</section>`).join('')}</div>` : `<section class="card cardp stack"><div class="h">Replies</div><div>No replies for this application yet.</div><div class="small">Reply watch reads your mailbox, read-only, and attaches matching mail here.</div></section>`;
}
const histTab = j => `<section class="card list">${j.ev.map(e => `<div><span class="small" style="flex:0 0 74px">${esc(e.t)}</span><span>${esc(e.x)}</span></div>`).join('')}</section>`;
function jobBody(j) {
  if (S.tab === 'live') return liveHtml(j);
  if (S.tab === 'brief') return j.guided ? sheetHtml(j) : briefHtml(j);
  if (S.tab === 'post') return `<section class="card cardp">${jdHtml(j)}</section>`;
  if (S.tab === 'replies') return repliesTab(j);
  if (S.tab === 'proof') return proofHtml(j);
  return histTab(j);
}
function detailsHtml(j) {
  const m = meta(j), rp = S.replies.find(r => r.co === j.co), row = (k, v) => `<div><span class="small">${k}</span><span>${v}</span></div>`;
  return `<section class="card cardp"><div class="h" style="margin-bottom:4px">Details</div><div class="dl">${row('Source', j.plat + (j.guided ? ' · guided' : ''))}${row('Location', esc(m[0]))}${row('Pay range', esc(m[1]))}${row('Applied', j.day != null ? DAYS[j.day] + (j.at ? ', ' + esc(j.at.replace(/^[A-Za-z]{3} /, '')) : '') : 'Not yet')}${row('Resume', 'Reordered for this job')}${row('Contact', rp ? esc(rp.from) : 'None yet')}${sentJob(j) ? row('Outcome', outSelect(j)) : ''}</div></section>`;
}
function sideHtml(j) {
  const src = j.guided ? '<div>7 from your profile, 2 from your answer bank, 1 drafted for this job.</div>' : '<div>9 from your profile, 4 from your answer bank, 1 drafted for this job.</div>';
  return `<section class="card cardp"><div class="h">Progress</div><div class="steps" id="jsteps">${steps(j)}</div></section>${detailsHtml(j)}<section class="card cardp stack"><div class="h">Answers used</div>${src}</section>${j.guided ? '' : `<section class="card cardp stack"><div class="h">If something goes wrong</div><div class="small" style="font-size:13px;line-height:18px">A CAPTCHA, or a question the brief does not cover, pauses this job and asks you. You can take over at any time.</div></section>`}`;
}
function screenJob() {
  const j = jobById(S.jobId), t = j.guided ? 'Answer sheet' : 'Brief';
  const tabs = [['live', 'Live'], ['brief', t], ['post', 'Job description'], ['replies', 'Replies'], ['proof', 'Proof'], ['hist', 'History']];
  return `<div class="pad stack" style="flex:1;min-height:0"><div><div class="seg" role="group" aria-label="Job sections">${tabs.map(([k, l]) => `<button type="button" data-act="tab" data-t="${k}" aria-pressed="${S.tab === k}">${l}</button>`).join('')}</div></div><div class="jgrid"><div class="jmain" id="jbody">${jobBody(j)}</div><div class="jside" id="jside">${sideHtml(j)}</div></div></div>`;
}
function paintJob(force) {
  const j = jobById(S.jobId), F = S.filling;
  const sig = JSON.stringify([j.col, j.act.t, j.score, F && F.id === j.id ? [F.phase, F.taken, Math.floor(F.p * 2)] : (F ? 'other' : 0), S.dry]);
  if (!force && sig === S._jsig) return; S._jsig = sig;
  const st = $('#jstatus'); if (st) st.innerHTML = statusChip(j);
  const sd = $('#jside'); if (sd) sd.innerHTML = sideHtml(j);
  if (S.tab === 'proof') $('#jbody').innerHTML = proofHtml(j);
  if (S.tab === 'live') { const b = $('#jbody'), bb = b.querySelector('.bbody'), top = bb ? bb.scrollTop : 0; b.innerHTML = liveHtml(j); const nb = b.querySelector('.bbody'); if (nb) nb.scrollTop = top; }
}

/* ---------- today ---------- */
function digestText() {
  const need = byCol('needs'), brief = need.filter(j => !j.guided && !j.question).length, sheets = need.filter(j => j.guided).length, qs = need.filter(j => j.question).length;
  const un = S.replies.filter(r => r.unread), F = S.filling, parts = [];
  if (brief) parts.push(`${brief} brief${brief > 1 ? 's' : ''} to approve`); if (sheets) parts.push(`${sheets} answer sheet${sheets > 1 ? 's' : ''} to fill`); if (qs) parts.push(`${qs} question${qs > 1 ? 's' : ''} from the Writer`);
  let t = `The ${fmtT(S.start)} run has applied to ${S.appliedToday} of ${S.cap} jobs${F ? `, and ${jobById(F.id).co} is being filled now` : ''}.`;
  t += un.length ? ` ${un.length === 1 ? '1 reply needs' : un.length + ' replies need'} reading: ${un.map(r => `${r.co} (${r.label.toLowerCase()})`).join(' and ')}.` : ' There are no new replies.';
  t += parts.length ? ` Waiting on you: ${parts.join(', ')}.` : ' Nothing is waiting on you.';
  return t + ` Next run: tomorrow at ${fmtT(S.start)}.`;
}
function funnel() {
  const total = S.jobs.length, c = k => byCol(k).length;
  const rows = [['Found', total], ['Shortlisted', total - c('found') - c('skipped')], ['Approved', c('ready') + c('applied') + c('replies')], ['Applied', c('applied') + c('replies')], ['Replies', c('replies')]];
  return `<div class="fun">${rows.map(([l, n]) => `<span>${l}</span><div class="bar" role="img" aria-label="${l}: ${n}"><i style="width:${Math.max(2, n / total * 100)}%"></i></div><b>${n}</b>`).join('')}</div>`;
}
function replyList() {
  return S.replies.map(r => `<button type="button" data-act="read" data-id="${r.id}" class="${S.readId === r.id ? 'on' : ''}">${r.unread ? '<i class="ud" aria-label="Unread"></i>' : '<i style="width:8px"></i>'}<span class="who"><b>${esc(r.co)}</b><span class="small">${esc(r.subject)}</span></span><span class="small">${esc(r.time)}</span>${chip(r.label, r.tone)}</button>`).join('');
}
function weekCounts() { return DAYS.map((d, i) => i === 6 ? S.appliedToday : S.jobs.filter(j => j.day === i && (j.col === 'applied' || j.col === 'replies')).length); }
function kpiInner() {
  const v = weekCounts(), tot = v.reduce((a, b) => a + b, 0), iv = S.jobs.filter(j => j.col === 'replies' && /Interview/.test(j.act.t)).length, rj = S.jobs.filter(j => j.col === 'replies' && /Rejected/.test(j.act.t)).length;
  const k = (l, n, sub) => `<div class="card cardp kpi"><div class="small">${l}</div><div class="kn2">${n}</div><div class="small">${sub}</div></div>`;
  return k('Applied this week', tot, `${S.appliedToday} today`) + k('Employer emails', S.replies.length, `${unread()} to read`) + k('Interviews', iv, iv ? 'Reply to schedule' : 'None yet') + k('Rejected', rj, 'Closed out');
}
function goalInner() {
  const v = weekCounts(), mx = Math.max(10, ...v), pct = Math.min(100, Math.round(S.appliedToday / S.cap * 100));
  return `<div class="h" style="margin-bottom:10px">Applications</div><div class="goal"><div class="goalr"><span class="ring xl" style="--p:${pct}" role="img" aria-label="${S.appliedToday} of ${S.cap} applied today"><span><b>${S.appliedToday}</b><small>of ${S.cap}</small></span></span><span class="small">Applied today</span></div><div class="goalb"><div class="bars" role="img" aria-label="Applications per day: ${v.map((n, i) => DAYS[i] + ' ' + n).join(', ')}">${v.map((n, i) => `<div class="bc"><span class="bv">${n}</span><div class="bt"><i style="height:${Math.max(3, n / mx * 100)}%"></i></div><span class="bl${i === 6 ? ' td' : ''}">${DAYS[i].split(' ')[0]}</span></div>`).join('')}</div></div></div>`;
}
const BOTS = [['Axo', 0, /^$/, 'Runs the loops'], ['Scout', 140, /Scout|Screening|Checking the posting/, 'Judges new jobs'], ['Writer', -60, /Writing|Reading the form|findings/, 'Drafts answers'], ['Reviewer', -130, /Reviewer|Fact check/, 'Checks each brief'], ['Tracker', 60, /^$/, 'Follows replies'], ['Outreach', 100, /^$/, 'Drafts cold emails']];
function botsInner() {
  return BOTS.map(([name, hue, re, does]) => {
    const n = name === 'Axo' ? (S.filling || S.chat.busy ? 1 : 0) : S.jobs.filter(j => (j.col === 'found' || j.col === 'prep') && re.test(j.act.t)).length;
    return `<div class="bot"><span style="filter:hue-rotate(${hue}deg)">${axo(n ? (name === 'Tracker' ? 'recall' : 'work') : 'idle', 72)}</span><b>${name}</b><span class="small">${n ? (name === 'Axo' ? 'Working' : n + ' in progress') : does}</span></div>`;
  }).join('');
}
function screenToday() {
  const need = byCol('needs').length, r = S.replies.find(x => x.id === S.readId) || S.replies[0];
  return `<div class="pad stack"><div class="kpis" id="kpis">${kpiInner()}</div><section class="card cardp"><div class="h" style="margin-bottom:6px">Your bots</div><div class="bots" id="bots">${botsInner()}</div></section><div class="two"><div class="l stack"><section class="card cardp stack"><div class="row"><img class="mark" src="assets/icon.png" alt=""><b>Daily digest</b><span class="sp small">${clock()}</span></div><div class="digest" id="digest">${esc(digestText())}</div><div class="row wrap">${btn(`Review jobs that need you`, 'reviewneeds', 'pri', { dis: !need })}${btn('Read replies', 'read', 'sec', { id: (S.replies.find(x => x.unread) || r).id })}</div></section>
  <section class="card cardp" id="goal">${goalInner()}</section>
  <section class="card cardp stack"><div class="h">Pipeline right now</div><div id="fun">${funnel()}</div></section></div>
  <div class="r stack"><section class="card"><div class="row" style="padding:12px 14px;border-bottom:1px solid var(--line)"><b>Replies</b><span class="sp" id="runread">${unread() ? chip(unread() + ' new', 'blue') : ''}</span></div><div class="rl" id="rlist">${replyList()}</div></section><section class="card cardp" id="rpane">${mailHtml(r)}</section></div></div></div>`;
}
function paintToday() {
  const d = $('#digest'); if (d) d.textContent = digestText();
  const f = $('#fun'); if (f) f.innerHTML = funnel();
  const k = $('#kpis'); if (k) k.innerHTML = kpiInner();
  const g = $('#goal'); if (g) g.innerHTML = goalInner();
  const b = $('#bots'); if (b) { const h = botsInner(); if (b.dataset.h !== h) { b.dataset.h = h; b.innerHTML = h; } }
}

/* ---------- outreach ---------- */
const an = w => (/^[aeiou]/i.test(w) ? 'an ' : 'a ') + w;
function genDraft() {
  const first = S.profileText.split('\n')[0], m = first.match(/^\s*(.+?)\s*[—–-]\s*(.+?)\s+at\s+(.+?)\s*$/);
  const name = m ? m[1] : 'there', title = m ? m[2] : null, co = m ? m[3] : 'your company', fn = name === 'there' ? 'there' : name.split(' ')[0];
  let job = S.outJob ? jobById(S.outJob) : null, note = '';
  if (job && job.co.toLowerCase() !== co.toLowerCase()) { note = `${job.co} is not ${co}, so the draft leaves that job out.`; job = null; }
  const applied = job && (job.col === 'applied' || job.col === 'replies');
  const claims = [['Six years of backend experience', 'Profile › Experience'], ['Currently at Northgate Software', 'Profile › Work history'], ['Moved batch jobs to a streaming pipeline, hours to minutes', 'Profile › Achievements']];
  let ask = 'Would you have 15 minutes this week for a quick chat?';
  if (job) { ask = applied ? `I applied for the ${job.role} role through your careers page, and I would welcome 15 minutes this week to talk about the team.` : `I am interested in the ${job.role} role. Would you have 15 minutes this week for a quick chat about the team?`; if (applied) claims.push([`You applied for ${job.role} at ${job.co}`, 'Application record']); }
  const body = `Hi ${fn},\n\nI saw that you are ${title ? an(title.toLowerCase()) + ' at ' + co : 'at ' + co}. I am a backend engineer with six years of experience building and running distributed services, most recently at Northgate Software.\n\nAt Northgate I moved our batch jobs to a streaming pipeline, which cut report delays from hours to minutes. ${co}'s work looks like the same kind of problem at a larger scale.\n\n${ask}\n\nThanks,\nAlex`;
  return { name, co, note, subject: job ? `${job.role} at ${co}: a quick question` : `A backend engineer interested in ${co}`, body, claims };
}
function draftPane() {
  const o = S.out;
  if (o.state === 'idle') return `<section class="card cardp stack"><div class="h">Draft</div><div>Paste a profile and press Draft email. The draft appears here.</div><div class="small">AxoFlow never opens LinkedIn. You paste the text of the profile.</div></section>`;
  if (o.state === 'writing') return `<section class="card cardp stack"><div class="h">Draft</div><div class="row">${chip('Writing', 'blue', { dot: true })}<span class="small">The Outreach writer is drafting, then Fact check runs.</span></div></section>`;
  const d = o.draft;
  return `<section class="card draft"><div class="f"><span class="k">To</span><span>${esc(d.name)}</span><span class="sp">${chip('No address yet', 'orange', { icon: 'alert' })}</span></div><div class="f"><span class="k">Subject</span><b>${esc(d.subject)}</b></div><pre>${esc(d.body)}</pre><div class="row wrap" style="padding:0 14px 14px">${btn('Save to Outlook drafts', 'savedraft', 'pri', { icon: 'send' })}${btn('Copy', 'copydraft', 'sec', { icon: 'copy' })}</div></section>
  <section class="card cardp stack" style="margin-top:12px"><div class="row">${chip(`Fact check: ${d.claims.length} claims, ${d.claims.length} found in your profile`, 'green', { icon: 'check' })}</div><div class="claims">${d.claims.map(c => `<div>${ic('check', 14, 2.4)}<span>${esc(c[0])}<span class="small"> · ${esc(c[1])}</span></span></div>`).join('')}</div>${d.note ? `<div class="row">${chip('Note', 'orange', { icon: 'alert' })}<span class="small" style="font-size:13px">${esc(d.note)}</span></div>` : ''}</section>`;
}
function screenOutreach() {
  const opts = ['<option value="">No job</option>'].concat(S.jobs.filter(j => !['skipped', 'found'].includes(j.col)).map(j => `<option value="${j.id}"${S.outJob === j.id ? ' selected' : ''}>${esc(j.co)} · ${esc(j.role)}</option>`)).join('');
  const dr = S.drafts.map(d => `<div><span class="stack" style="gap:0;flex:1;min-width:0"><b>${esc(d.who)}</b><span class="small">${esc(d.co)} · ${esc(d.time)}</span></span>${d.status === 'Draft' ? btn('I sent it', 'markSent', 'sec', { id: S.drafts.indexOf(d) }) : ''}${chip(d.status, d.status === 'Draft' ? 'gray' : d.status === 'Replied' ? 'green' : 'blue')}</div>`).join('');
  return `<div class="pad two"><div class="l stack"><section class="card cardp stack"><div class="h">Who is it for?</div><label class="small" for="pt">Profile text</label><textarea class="inp" id="pt" rows="8">${esc(S.profileText)}</textarea><label class="small" for="ojob">Job to mention</label><select class="inp" id="ojob">${opts}</select><div class="note" style="padding:10px">${ic('lock', 16, 2)}<div class="small" style="color:inherit">AxoFlow does not open LinkedIn. Paste the text of the profile, or any page about the person.</div></div><div>${btn('Draft email', 'draft', 'pri', { icon: 'send' })}</div></section><section class="card list" id="drl"><div style="min-height:0;padding:10px 14px"><span class="h">Recent drafts</span></div>${dr}</section></div><div class="r" id="dpane">${draftPane()}</div></div>`;
}

/* ---------- profile (screening demo) ---------- */
const CR = { exclude: ['intern', 'internship', 'manager', 'director'], include: ['engineer*', 'developer'], block: ['india', 'germany'], allow: ['remote', 'us', 'usa', 'united states', 'new york', 'austin', 'seattle', 'denver'], maxYears: 7, maxAge: 90 };
const kw = (term, text) => { const pre = term.endsWith('*'), b = term.replace(/\*$/, '').toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); return new RegExp('(?<![a-z0-9])' + b + (pre ? '' : '(?![a-z0-9])')).test(text.toLowerCase()); };
const SAMPLES = [
  { t: 'Senior Software Engineer, Payments', loc: 'Remote, United States', yrs: 5, age: 12 }, { t: 'Engineering Manager, Platform', loc: 'New York', yrs: 8, age: 20 },
  { t: 'Backend Engineer', loc: 'Bengaluru, India', yrs: 3, age: 9 }, { t: 'Staff Software Engineer, Infrastructure', loc: 'Seattle', yrs: 12, age: 30 },
  { t: 'Software Engineer', loc: 'N/A', yrs: 4, age: 15 }, { t: 'Platform Engineer', loc: 'Remote, US', yrs: 4, age: 140 }, { t: 'Account Executive', loc: 'Remote, US', yrs: 3, age: 5 },
];
function screenSample(s) {
  const out = []; let stop = false; const add = (name, ok, why) => { out.push({ name, ok: stop ? null : ok, why: stop ? 'Not checked' : why }); if (!ok && !stop) { stop = true; out[out.length - 1].ok = false; } };
  const ex = CR.exclude.find(w => kw(w, s.t));
  add('Excluded title words', !ex, ex ? `Title has "${ex}"` : 'None found');
  const inc = CR.include.find(w => kw(w, s.t));
  add('Wanted title words', !!inc, inc ? `Matches "${inc}"` : 'Title has none of the wanted words');
  const nl = !s.loc.trim() || /^(n\/?a|none|tbd|unknown|various|anywhere)$/i.test(s.loc.trim());
  const bl = !nl && CR.block.find(w => kw(w, s.loc)), al = !nl && CR.allow.some(w => kw(w, s.loc));
  add('Location', nl || (!bl && al), nl ? 'No real location stated, so it never rules a job out' : bl ? `Blocked: ${bl}` : al ? 'In your allowed list' : 'Not in your allowed list');
  add('Posting age', s.age <= CR.maxAge, s.age <= CR.maxAge ? `${s.age} days old` : `${s.age} days old, limit is ${CR.maxAge}`);
  add('Years required', s.yrs <= CR.maxYears, s.yrs <= CR.maxYears ? `${s.yrs}+ years, limit is ${CR.maxYears}` : `Requires ${s.yrs}+ years, limit is ${CR.maxYears}`);
  return out;
}
function sampleResult() {
  const s = SAMPLES[S.sample], r = screenSample(s), bad = r.find(x => x.ok === false);
  return `<div class="stack"><div class="small">${esc(s.t)} · ${esc(s.loc)} · requires ${s.yrs}+ years · posted ${s.age} days ago</div><div class="list card">${r.map(x => `<div><span style="flex:0 0 160px">${x.name}</span><span class="small" style="flex:1;font-size:13px">${esc(x.why)}</span>${x.ok === null ? chip('Not checked', 'gray') : x.ok ? chip('Pass', 'green', { icon: 'check' }) : chip('Drop', 'red', { icon: 'x' })}</div>`).join('')}</div><div>${bad ? chip('Skipped before any model reads it: ' + bad.name.toLowerCase(), 'red') : chip('Goes on to the pre-score and the Scout', 'green', { icon: 'check' })}</div></div>`;
}
function screenProfile() {
  const ch = a => a.map(x => chip(esc(x), 'gray')).join(' ');
  return `<div class="pad two"><div class="l stack"><section class="card list"><div style="display:block"><div class="small">Roles you want</div><div class="row wrap" style="margin-top:6px">${ch(['software engineer', 'full stack engineer', 'backend engineer'])}</div></div><div style="display:block"><div class="small">Title words to exclude</div><div class="row wrap" style="margin-top:6px">${ch(CR.exclude)}</div></div><div style="display:block"><div class="small">Locations: allowed</div><div class="row wrap" style="margin-top:6px">${ch(CR.allow)}</div></div><div style="display:block"><div class="small">Locations: blocked</div><div class="row wrap" style="margin-top:6px">${ch(CR.block)}</div></div><div><span>Most years required</span><b class="sp">${CR.maxYears}</b></div><div><span>Oldest posting</span><b class="sp">${CR.maxAge} days</b></div><div><span>Minimum salary</span><b class="sp">$130,000</b></div><div><span>Needs visa sponsorship</span><b class="sp">No</b></div></section><div class="small">These are example criteria. In the real system they live in a private file, never in the repository.</div></div>
  <div class="r stack"><section class="card cardp stack"><div class="h">Try the screen</div><div class="small" style="font-size:13px">Pick a posting and see which rule drops it. Rules run first and use no model.</div><select class="inp" id="ssel" aria-label="Sample posting">${SAMPLES.map((s, i) => `<option value="${i}"${S.sample === i ? ' selected' : ''}>${esc(s.t)} · ${esc(s.loc)}</option>`).join('')}</select><div id="sres">${sampleResult()}</div></section></div></div>`;
}

/* ---------- controls ---------- */
function screenControls() {
  const seg = (items, cur, act) => `<div class="seg" role="group">${items.map(([k, l]) => `<button type="button" data-act="${act}" data-v="${k}" aria-pressed="${String(cur) === String(k)}"${k === 'auto' ? ' disabled style="opacity:.5"' : ''}>${l}</button>`).join('')}</div>`;
  return `<div class="pad stack" style="max-width:720px"><section class="card list">
  <div><span>Pause all</span><button type="button" class="sw sp" role="switch" aria-checked="${S.paused}" aria-label="Pause all" data-act="pause"></button></div>
  <div><span>Daily start time</span><input class="inp sp" id="start" type="time" value="${S.start}" style="width:130px" aria-label="Daily start time"></div>
  <div><span>Daily cap</span><span class="sp row"><button type="button" class="ibtn" data-act="cap" data-v="-1" aria-label="Lower the cap">${ic('minus', 14, 2)}</button><b style="min-width:28px;text-align:center">${S.cap}</b><button type="button" class="ibtn" data-act="cap" data-v="1" aria-label="Raise the cap">${ic('plus', 14, 2)}</button></span></div>
  <div><span style="flex:1">Dry run<div class="small">Forms are filled but never sent.</div></span><button type="button" class="sw" role="switch" aria-checked="${S.dry}" aria-label="Dry run" data-act="dry"></button></div></section>
  <section class="card list"><div><span><b>Approval mode by platform</b><div class="small">Flagged applications always wait for you.</div></span></div>${modeRows()}</section>
  <section class="card list"><div style="flex-wrap:wrap"><span style="flex:1 1 200px">Prototype speed<div class="small">Only for this prototype. Real runs take minutes.</div></span>${seg([[0.5, 'Slow'], [1, 'Normal'], [2, 'Fast']], S.speed, 'speed')}</div>
  <div><span>Start over</span><span class="sp">${btn('Reset the prototype', 'reset', 'sec')}</span></div></section>
  <section class="card cardp"><div class="h" style="margin-bottom:6px">Axo's motions</div><div class="bots">${[['idle', 'Resting'], ['listen', 'Listening'], ['work', 'Working'], ['recall', 'Recalling'], ['talk', 'Talking']].map(([k, l]) => `<div class="bot">${axo(k, 88)}<span class="small">${l}</span></div>`).join('')}</div></section>
  <section class="card list"><div><span>Appearance</span><span class="sp"><span class="seg" role="group" aria-label="Appearance">${[['light', 'Light'], ['dark', 'Dark'], ['system', 'System']].map(([k, l]) => `<button type="button" data-act="themeset" data-v="${k}" aria-pressed="${theme === k}">${l}</button>`).join('')}</span></span></div></section>
  <section class="card list"><div><span>Profile and criteria</span><span class="sp">${btn('Open', 'nav', 'sec', { to: 'profile' })}</span></div><div><span>How it works</span><span class="sp">${btn('Open', 'nav', 'sec', { to: 'how' })}</span></div></section>
  <section class="card cardp stack"><div class="h">Not in this prototype</div><div class="small" style="font-size:13px;line-height:18px">It does not call a model, a browser, Outlook or a database. Every screen runs on made-up data and a timer.</div></section></div>`;
}

/* ---------- how it works ---------- */
function screenHow() {
  return `<div class="pad stack"><img class="hero" src="assets/hero.jpg" alt="Axoflow, autonomous job applicator, with its purple axolotl mascot"><section class="card cardp"><div class="h" style="margin-bottom:8px">How AxoFlow fits together</div><figure class="fig" style="margin:0">${DIAGRAMS.system}</figure><div class="legend"><span><i style="background:var(--accent)"></i>Orchestrator</span><span><i style="background:var(--blue-bg)"></i>A model decides</span><span><i style="background:var(--dk-bg)"></i>Data</span><span><i style="background:var(--surface)"></i>Plain code, or you</span></div><p class="cap">Hermes calls the tools. Code decides every stage move. Models only write, review and judge. Hermes has no mailbox, no database and no shell.</p></section>
  <section class="card cardp"><div class="h" style="margin-bottom:8px">One job's journey</div><figure class="fig" style="margin:0">${DIAGRAMS.journey}</figure><p class="cap">Each move comes from a fixed table in code. A job a filler cannot handle takes the guided route and you submit it yourself.</p></section>
  <section class="card cardp"><div class="h" style="margin-bottom:8px">A day</div><figure class="fig" style="margin:0">${DIAGRAMS.day}</figure><p class="cap">Prepare runs through the day so approved briefs are waiting. The daily run starts at your time and stops at the cap.</p></section></div>`;
}

/* ---------- link modal ---------- */
const EXAMPLES = [['A Greenhouse job', 'https://boards.greenhouse.example/evermoor/jobs/4021'], ['An Ashby job', 'https://jobs.ashbyhq.example/northwind-labs/staff-engineer'], ['A Lever job', 'https://jobs.lever.example/pavilion-ai/staff-engineer'], ['A LinkedIn job', 'https://www.linkedin.example/jobs/view/3829017']];
function parseLink(u) {
  let url; try { url = new URL(/^https?:/i.test(u) ? u : 'https://' + u); } catch (e) { return null; }
  const segs = url.pathname.split('/').filter(Boolean), nice = s => s.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()), num = s => /^\d+$/.test(s) || /^[0-9a-f-]{12,}$/i.test(s);
  const host = url.hostname.split('.'), co = segs[0] && !num(segs[0]) && !/^(jobs?|careers?|view)$/i.test(segs[0]) ? nice(segs[0]) : nice(host.length > 2 ? host[host.length - 3] === 'www' ? host[host.length - 2] : host[host.length - 3] : host[0]);
  const role = segs.slice(1).find(s => !num(s) && !/^(jobs?|apply|careers?|view)$/i.test(s));
  const [plat, ok] = detect(url.href);
  return { co, role: role ? nice(role) : 'Role from your link', plat, ok };
}
function linkHint(v) {
  if (!v.trim()) return '<span class="small">Paste a job posting, or try one of the examples.</span>';
  const p = parseLink(v); if (!p) return `<span style="color:var(--red-fg)">That does not look like a link.</span>`;
  return p.ok ? `${chip(p.plat + ': we can fill this', 'green', { icon: 'check' })}<span class="small"> You approve the brief, then it is filled while you watch.</span>` : `${chip(p.plat + ': guided', 'orange', { icon: 'alert' })}<span class="small"> No filler for this site yet. You get an answer sheet and fill the form yourself.</span>`;
}
function linkModal() {
  openModal(`<h2>Paste a link</h2><div class="small" style="font-size:13px">Send a job posting or a careers page. It goes to the front of the queue.</div><input class="inp" id="lk" placeholder="https://" aria-label="Job link"><div id="lkh">${linkHint('')}</div><div class="row wrap">${EXAMPLES.map(([l, u]) => `<button type="button" class="btn sec" data-act="example" data-u="${esc(u)}">${l}</button>`).join('')}</div><div class="row" style="justify-content:flex-end">${btn('Cancel', 'closemodal', 'sec')}${btn('Add job', 'addlink', 'pri')}</div>`);
}

/* ---------- sources ---------- */
function srcCards() {
  return S.sources.map((x, i) => `<section class="card cardp stack src"><div class="row wrap"><span class="av lg a${i % 5}" aria-hidden="true">${ic('db', 18, 2)}</span><div style="flex:1;min-width:200px"><b>${esc(x.name)}</b><div class="small">${x.n} ${x.unit} · ${esc(x.plat)}</div></div><span class="row">${chip(x.on ? 'Active' : 'Paused', x.on ? 'blue' : 'gray', { dot: true })}${chip(x.fill ? 'We fill these' : 'Guided', x.fill ? 'green' : 'orange')}<button type="button" class="sw" role="switch" aria-checked="${x.on}" aria-label="${esc(x.name)} is ${x.on ? 'on' : 'off'}" data-act="srctoggle" data-id="${x.id}"></button></span></div>
  <div class="srcm"><span>${ic('clock', 14, 2)}${esc(x.sched)}</span><span>${ic('check', 14, 2)}Keeps jobs the Scout scores ${x.thr.toFixed(1)} or more</span><span>Last run ${esc(x.last)}${x.found ? ': ' + x.found + ' found, ' + x.kept + ' kept' : ''}</span><span>${x.next ? 'Next ' + esc(x.next) : 'Not scheduled'}</span></div>
  <div class="row">${btn('Run now', 'srcrun', 'sec', { id: x.id, icon: 'refresh' })}</div></section>`).join('');
}
const screenSources = () => `<div class="pad stack"><div class="srcs">${covHtml()}<div id="srcl" class="stack">${srcCards()}</div><div class="note">${ic('alert', 18, 2)}<div>Your criteria run first on every source. Only jobs that pass them reach the Scout. <button type="button" class="btn ghost" data-act="nav" data-to="profile">Open Profile and criteria</button></div></div></div></div>`;

/* ---------- search coverage ---------- */
const TITLES = ['software engineer', 'full stack engineer', 'backend engineer'];
function covCell(x, off) {
  const t = TODAY - off * DAY, times = x.sched.startsWith('Daily') ? ['6 AM'] : ['6 AM', '12 PM', '6 PM'];
  if (x.last === 'Not run yet') return { st: 'none', label: '–', note: 'This source has not run yet.', runs: [] };
  if (x.id === 'wd' || (off === 0 && !x.on)) return { st: 'off', label: 'Off', note: 'This source was turned off.', runs: [] };
  const runs = times.map(at => {
    if (off === 0 && at !== '6 AM') return { at, st: 'later', text: 'Not run yet today' };
    if (off === 3 && at === '6 PM') return { at, st: 'miss', text: 'Missed: the ZBook was off' };
    if (off === 4 && at === '6 AM' && x.id === 'lv') return { at, st: 'miss', text: 'Returned an empty list with no error' };
    const h = hash(x.id + t + at), found = off === 0 ? x.found : 4 + h % 30;
    return { at, st: 'ok', text: `${found} found, ${off === 0 ? x.kept : h % 5} kept` };
  });
  const due = runs.filter(r => r.st !== 'later'), ok = due.filter(r => r.st === 'ok').length;
  return { st: ok === due.length ? 'ok' : 'miss', label: `${ok}/${due.length}`, note: '', runs };
}
function covHtml() {
  const c = S.cov, offs = [6, 5, 4, 3, 2, 1, 0].map(i => i + c.w * 7), day = o => dfmt(TODAY - o * DAY, { weekday: 'short', day: 'numeric' });
  const sel = offs.includes(c.d) ? c.d : offs[6], src = S.sources.find(x => x.id === c.s) || S.sources[0], cell = covCell(src, sel);
  const missed = S.sources.reduce((n, x) => n + offs.reduce((m, o) => m + covCell(x, o).runs.filter(r => r.st === 'miss').length, 0), 0);
  const word = { ok: 'all runs finished', miss: 'runs missed', off: 'off', none: 'not run' };
  return `<section class="card cardp stack" id="cov"><div class="row wrap"><b>Search coverage</b>${missed ? chip(`${missed} missed ${missed === 1 ? 'run' : 'runs'}`, 'orange', { icon: 'alert' }) : chip('No missed runs', 'green', { icon: 'check' })}<span class="sp row"><button type="button" class="btn ghost" data-act="covweek" data-v="1"${c.w >= 3 ? ' disabled' : ''}>Earlier</button><span class="small">${dfmt(TODAY - offs[0] * DAY, { month: 'short', day: 'numeric' })} – ${dfmt(TODAY - offs[6] * DAY, { month: 'short', day: 'numeric' })}</span><button type="button" class="btn ghost" data-act="covweek" data-v="-1"${c.w <= 0 ? ' disabled' : ''}>Later</button></span></div>
  <div class="covw"><table class="cov"><thead><tr><th scope="col">Source</th>${offs.map(o => `<th scope="col">${day(o)}</th>`).join('')}</tr></thead><tbody>${S.sources.map(x => `<tr><th scope="row">${esc(x.plat)}</th>${offs.map(o => { const k = covCell(x, o); return `<td><button type="button" class="cv ${k.st}" data-act="covsel" data-id="${x.id}" data-v="${o}" aria-pressed="${x.id === src.id && o === sel}" aria-label="${esc(x.name)}, ${day(o)}: ${k.label}, ${word[k.st]}">${k.st === 'miss' ? ic('alert', 11, 2.4) : ''}${k.label}</button></td>`; }).join('')}</tr>`).join('')}</tbody></table></div>
  <div class="stack" style="gap:6px" aria-live="polite"><div><b>${esc(src.name)}, ${day(sel)}</b></div>${cell.note ? `<div class="small">${cell.note}</div>` : cell.runs.map(r => `<div class="row"><span class="small" style="flex:0 0 52px">${r.at}</span><span>${esc(r.text)}</span></div>`).join('')}${cell.note ? '' : `<div class="row wrap"><span class="small">Titles searched</span>${TITLES.map(t => chip(t, 'gray')).join('')}</div>`}</div></section>`;
}
const paintCov = () => { const el = $('#cov'); if (el) el.outerHTML = covHtml(); };

/* ---------- application outcomes ---------- */
const OUTCOMES = [['', 'Pending'], ['callback', 'Callback'], ['interview', 'Interview'], ['offer', 'Offer'], ['rejected', 'Rejected']];
const OTONE = { callback: 'orange', interview: 'blue', offer: 'green', rejected: 'red' };
const sentJob = j => j.col === 'applied' || j.col === 'replies';
const outcomeOf = j => j.outcome != null ? j.outcome : j.col !== 'replies' ? '' : /Interview/.test(j.act.t) ? 'interview' : /Rejected/.test(j.act.t) ? 'rejected' : 'callback';
const outSelect = j => `<select class="fsel" data-outcome="${j.id}" aria-label="Outcome for ${esc(j.co)}">${OUTCOMES.map(([v, t]) => `<option value="${v}"${outcomeOf(j) === v ? ' selected' : ''}>${t}</option>`).join('')}</select>`;
const outBy = j => j.outBy === 'you' ? 'Set by you' : outcomeOf(j) ? 'From email' : 'No reply yet';
function setOutcome(j, v) {
  const label = OUTCOMES.find(o => o[0] === v)[1];
  if (j.col === 'applied' && v) { j.sentAct = j.act; j.col = 'replies'; }
  if (!v) { j.col = 'applied'; j.act = j.sentAct || A('Submitted', 'green', 'check'); } else j.act = A(label, OTONE[v], 'mail');
  j.outcome = v; j.outBy = 'you'; ev(j, `You set the outcome to ${label.toLowerCase()}`); toast(`${j.co}: ${label.toLowerCase()}`);
}
function outcomesHtml() {
  const list = S.jobs.filter(sentJob).sort((a, b) => b.day - a.day);
  return `<section class="card"><div class="row wrap" style="padding:12px 14px;border-bottom:1px solid var(--line)"><b>Outcomes</b><span class="sp row wrap">${OUTCOMES.map(([v, t]) => chip(`${t} ${list.filter(j => outcomeOf(j) === v).length}`, v ? OTONE[v] : 'gray')).join('')}</span></div>
  <div class="outl">${list.map(j => `<div><button type="button" class="outj" data-act="open" data-id="${j.id}"><b>${esc(j.co)}</b><span class="small">${esc(j.role)} · ${DAYS[j.day]}</span></button><span class="small">${outBy(j)}</span>${outSelect(j)}</div>`).join('')}</div>
  <div class="small cardp">The applications on your board. Change one when you hear back by phone or on a portal.</div></section>`;
}

/* ---------- pre-submit proof ---------- */
function proofHtml(j) {
  const empty = t => `<section class="card cardp stack"><div class="h">Pre-submit proof</div><div>${t}</div></section>`;
  if (j.guided) return empty('You fill and submit this one yourself, so the gate has no record of it.');
  if (/by you/.test(j.act.t)) return empty('You submitted this yourself, so the gate has no record of it.');
  const F = S.filling && S.filling.id === j.id ? S.filling : null, bad = !!j.proofFail, done = sentJob(j) || (j.dry && j.col === 'ready');
  if (!done && !bad && !(F && F.phase === 'gate')) return empty('Nothing to show yet. Before Submit is clicked, every field is read back from the form and compared with the brief you approved.');
  const rows = FIELDS.map((f, i) => { const want = f.t === 'long' ? whyText(j) : f.v, miss = bad && i === 2; return { l: f.l, want, got: miss ? String(want).slice(0, -4) : want, miss }; });
  const head = bad ? chip('Blocked: 1 field did not match', 'red', { icon: 'x' }) : F ? chip('Checking now', 'blue', { dot: true }) : chip(`${rows.length} of ${rows.length} fields match`, 'green', { icon: 'check' });
  const result = bad ? 'Submit was not clicked. Nothing was sent.' : F ? 'Submit is clicked only if every field matches.' : j.dry && !sentJob(j) ? 'Dry run: checked, and Submit was not clicked.' : `Checked before Submit${j.at ? ' at ' + j.at : ''}.`;
  return `<div class="stack"><section class="card"><div class="row wrap" style="padding:12px 14px;border-bottom:1px solid var(--line)"><b>Pre-submit proof</b><span class="sp">${head}</span></div><div class="covw"><table class="proof"><thead><tr><th scope="col">Field</th><th scope="col">Approved</th><th scope="col">Read from the form</th><th scope="col">Result</th></tr></thead><tbody>${rows.map(r => `<tr${r.miss ? ' class="miss"' : ''}><th scope="row">${esc(r.l)}</th><td><div class="clip" title="${esc(r.want)}">${esc(r.want)}</div></td><td><div class="clip" title="${esc(r.got)}">${esc(r.got)}</div></td><td>${r.miss ? chip('Differs', 'red', { icon: 'x' }) : chip('Match', 'green', { icon: 'check' })}</td></tr>`).join('')}</tbody></table></div><div class="small cardp">${result}</div></section>
  <section class="card cardp stack"><div class="h">Screenshot taken at the check</div>${bad || F ? '<div class="small">The real system keeps the picture of the form as it was at this moment.</div>' : browser(j, 'done')}</section></div>`;
}

/* ---------- Hermes chat ---------- */
let chatSig = '';
const CHAT_CHIPS = [['Where does it stand?', 'Where does the search stand?'], ['Run now', 'Run now'], ['Add a Greenhouse job', 'https://boards.greenhouse.example/evermoor/jobs/4021']];
function msgHtml(m) {
  if (m.r === 'me') return `<div class="bub me">${esc(m.t)}</div>`;
  return `<div class="ai-w">${m.tools && m.tools.length ? `<div class="tools">${m.tools.map(t => `<span class="tool">${esc(t)}</span>`).join('')}</div>` : ''}<div class="bub ai">${esc(m.t)}</div>${(m.actions || []).map(a => `<button type="button" class="btn sec" data-act="${a.act}"${a.id ? ` data-id="${a.id}"` : ''}${a.to ? ` data-to="${a.to}"` : ''}>${esc(a.label)}</button>`).join('')}</div>`;
}
function paintChat() {
  const c = S.chat, el = $('#chat'), sig = c.open + ':' + c.msgs.length + ':' + (c.busy ? c.mood : '');
  const fab = $('#fab'), mood = c.busy ? c.mood : 'idle';
  if (fab.dataset.m !== mood) { fab.dataset.m = mood; fab.innerHTML = axo(mood, 52) + '<span>Ask Axo</span>'; }
  fab.hidden = c.open;
  el.classList.toggle('on', c.open);
  if (!c.open || sig === chatSig) { if (!c.open) chatSig = ''; return; }
  chatSig = sig;
  el.innerHTML = `<div class="ch"><span id="chav">${axo(c.busy ? c.mood : 'idle', 56)}</span><div style="flex:1"><b>Ask Axo</b><div class="small">Runs on Hermes. Cannot approve, submit or send.</div></div><button type="button" class="ibtn" data-act="chat" aria-label="Close chat">${ic('x', 14, 2)}</button></div><div class="cm" id="cm2" role="log" aria-live="polite">${c.msgs.map(msgHtml).join('')}${c.busy ? `<div class="think">${axo(c.mood, 72)}<span class="small">${c.mood === 'recall' ? 'Axo is recalling…' : 'Axo is working…'}</span></div>` : ''}</div><div class="cs">${CHAT_CHIPS.map(([l, q]) => `<button type="button" class="btn sec" data-act="chatq" data-q="${esc(q)}">${l}</button>`).join('')}</div><form class="cf" id="cform"><input class="inp" id="cin" placeholder="Paste a link or ask a question" aria-label="Message Axo" autocomplete="off"><button type="submit" class="btn pri">Send</button></form>`;
  const m = $('#cm2'); m.scrollTop = m.scrollHeight;
}
function speak() {
  const a = $('#chav .axo'); if (!a || S.chat.busy) return;
  a.setAttribute('class', 'axo talk'); setTimeout(() => a.setAttribute('class', 'axo idle'), 2200);
}
function addJob(p) {
  const j = mk('u' + Date.now(), p.co, p.role, p.plat, null, 'found', A('Checking the posting'), { userSent: true, ps: 4.3 }); S.jobs.unshift(j); seedEv(j); ev(j, 'You sent this link'); flash(j); return j;
}
function hermes(text) {
  const lk = text.match(/(https?:\/\/\S+|(?:[\w-]+\.)+[a-z]{2,}\/\S*)/i), p = lk && parseLink(lk[0]);
  if (p) { const j = addJob(p); return { tools: ['add_job'], t: `Added ${p.co}, ${p.role}, and put it at the front of the queue. ${p.ok ? p.plat + ' is supported: when the brief is ready you approve it in the dashboard, then I start the apply loop.' : p.plat + ' has no filler yet, so this one is guided: you get an answer sheet and fill the form yourself.'}`, actions: [{ label: 'Open the card', act: 'open', id: j.id }] }; }
  if (/approve|submit|send (it|them|the)|apply to (all|every)/i.test(text)) { const n = byCol('needs').length; return { tools: ['board'], t: `I cannot approve or submit. Approval happens only in the dashboard, so the gate stays yours. ${n} job${n === 1 ? '' : 's'} wait${n === 1 ? 's' : ''} for you.`, actions: [{ label: 'Review jobs that need you', act: 'reviewneeds' }] }; }
  if (/pause|stop everything|cancel the run/i.test(text)) return { tools: [], t: 'Pause all is a dashboard control, not one of my tools. You can turn it on in Controls.', actions: [{ label: 'Open Controls', act: 'nav', to: 'controls' }] };
  if (/\b(run|start|go)\b/i.test(text)) { const n = byCol('ready').filter(j => !j.dry).length, ok = startRun(null); return ok ? { tools: ['board', 'step'], t: `Starting the apply loop. ${n} approved job${n === 1 ? ' is' : 's are'} in the queue. I take one at a time until the cap of ${S.cap} or an empty queue.`, actions: [] } : { tools: ['board'], t: S.paused ? 'Everything is paused. Turn off Pause all in Controls first.' : S.filling || S.run.active ? 'A run is already going.' : `Nothing is approved yet. ${byCol('needs').length} job${byCol('needs').length === 1 ? '' : 's'} wait for your approval.`, actions: [{ label: 'Review jobs that need you', act: 'reviewneeds' }] }; }
  if (/where|stand|status|digest|summary|progress|how('s| is| are)/i.test(text)) return { tools: ['board'], t: digestText(), actions: [{ label: 'Open Today', act: 'nav', to: 'today' }] };
  if (/sheet|tracker|spreadsheet/i.test(text)) return { tools: ['sync_sheet'], t: `The Google Sheet now matches the board: ${S.jobs.length} jobs, ${S.appliedToday} applied today.`, actions: [] };
  if (/email|outreach|cold|linkedin|recruiter/i.test(text)) return { tools: [], t: 'Paste the text of the person\'s profile in Outreach. I draft the email, the fact check runs, and it is saved as an Outlook draft for you to send. I never open LinkedIn.', actions: [{ label: 'Open Outreach', act: 'nav', to: 'outreach' }] };
  return { tools: [], t: 'I can add a job from a link, tell you where the search stands, start the apply loop for approved jobs, or update the Sheet. Try one of the suggestions below.', actions: [] };
}
function sendChat(text) {
  text = (text || '').trim(); if (!text) return;
  const c = S.chat; c.msgs.push({ r: 'me', t: text }); c.busy = (c.busy || 0) + 1;
  const lookup = /where|stand|status|digest|summary|progress|how('s| is| are)|did |when |remember|history|last/i.test(text) && !/https?:/i.test(text);
  c.mood = lookup ? 'recall' : 'work'; paintChat();
  const gen = S; if (lookup) setTimeout(() => { if (gen === S && c.busy) { c.mood = 'work'; paintChat(); } }, 1300); setTimeout(() => { if (gen !== S) return; c.msgs.push(Object.assign({ r: 'ai' }, hermes(text))); c.busy--; paintChat(); refresh(); speak(); }, 2600);
}

/* ---------- screens, render ---------- */
function content() {
  const s = S.screen;
  return pausedBanner() + ({ activity: screenActivity, home: screenHome, board: screenBoard, review: screenReview, today: screenToday, outreach: screenOutreach, sources: screenSources, profile: screenProfile, controls: screenControls, how: screenHow, job: screenJob }[s])();
}
function render() {
  side(); $('#toolbar').innerHTML = toolbarHtml(); $('#content').innerHTML = content(); $('#content').scrollTop = 0; S._bsig = S._jsig = null; paintChat();
}
function go(screen, id) {
  S.screen = screen; if (id) { S.jobId = id; const j = jobById(id); S.tab = j.guided && j.col === 'needs' ? 'brief' : j.col === 'needs' && !j.guided ? 'brief' : 'live'; }
  render();
}
function refresh() {
  side();
  if (S.screen === 'home') paintHome(); else if (S.screen === 'board') paintBoard(); else if (S.screen === 'job') paintJob(); else if (S.screen === 'today') paintToday(); else if (S.screen === 'review') paintReview();
}

/* ---------- engine ---------- */
function skip(j, reason, quiet) {
  j.prev = j.col; j.col = 'skipped'; j.reason = reason; ev(j, 'Skipped: ' + reason);
  if (!quiet) toast(`Skipped ${j.co}: ${reason}`, { label: 'Undo', act: 'undo', id: j.id });
}
function stepFound(j) {
  if (j.m < 2) { j.m++; j.act = A(FSEQ[j.m]); return; }
  const ps = j.userSent ? 4.3 : (j.ps || 4.0); j.score = ps;
  if (ps < 3.0) { skip(j, `Scout scored it ${ps}, below 3.0`); return; }
  j.col = 'prep'; j.m = 0; j.act = A(PSEQ[0], 'blue'); ev(j, `Screen passed. Scout scored it ${ps}.`); flash(j);
}
function stepPrep(j) {
  if (j.m < PSEQ.length - 1) { j.m++; j.act = A(PSEQ[j.m], 'blue'); return; }
  if (!j.guided && S.modes[j.plat] === 'auto' && !flags(j).length) { release(j, 'Reviewer passed. Automatic mode: released by the rules.'); j.auto = true; return; }
  j.col = 'needs'; j.act = j.guided ? A('Answer sheet ready', 'orange', 'alert') : A('Approve the brief', 'orange', 'alert'); ev(j, 'Reviewer passed. Waiting for you.'); flash(j);
  if (j.userSent) toast(`${j.co} is ready for you`, { label: 'Open', act: 'open', id: j.id });
}
function pipeline() {
  S.pipeN++;
  const f = S.jobs.filter(j => j.col === 'found' && !j.userSent), p = S.jobs.filter(j => j.col === 'prep' && !j.userSent);
  if (f.length) stepFound(f[S.rr.f++ % f.length]);
  if (p.length) stepPrep(p[S.rr.p++ % p.length]);
  if (S.pipeN % 5 === 0 && S.pool.length && byCol('found').length < 5) { const j = S.pool.shift(); S.jobs.push(j); seedEv(j); toast(`Ingest added ${j.co}`); }
}
function userPriority() {
  S.jobs.filter(j => j.userSent && (j.col === 'found' || j.col === 'prep')).forEach(j => (j.col === 'found' ? stepFound(j) : stepPrep(j)));
}
function startRun(only) {
  if (S.paused) { toast('Paused. Nothing will run.'); return false; }
  if (S.filling || S.run.active) { toast('A run is already in progress'); return false; }
  const ready = byCol('ready').filter(j => !j.dry && !j.hold && (!only || j.id === only));
  if (!ready.length) { toast('Nothing is ready. Approve a brief first.'); return false; }
  S.run = { active: true, only: only || null, count: 0 }; toast(only ? 'Starting now because you sent this link' : 'Daily run started'); return true;
}
function endRun(msg) { const c = S.run.count; S.run = { active: false, only: null, count: 0 }; toast(msg || `Run finished: ${c} ${S.dry ? 'filled' : 'applied'}`); }
function nextJob() {
  if (!S.dry && S.appliedToday >= S.cap) { endRun(`Daily cap of ${S.cap} reached`); return; }
  const ready = byCol('ready').filter(j => !j.dry && !j.hold && (!S.run.only || j.id === S.run.only)).sort((a, b) => (b.userSent ? 1 : 0) - (a.userSent ? 1 : 0));
  if (!ready.length) { endRun(); return; }
  S.filling = { id: ready[0].id, phase: 'fill', p: 0, q: 0, taken: false }; ev(ready[0], 'Daily run took it. Filling started.');
}
function finish(j) {
  S.filling = null; S.run.count++;
  if (S.dry) { j.dry = true; j.act = A('Filled in dry run, not sent', 'gray', 'check'); ev(j, 'Dry run: form filled, Submit not clicked'); toast(`Dry run: ${j.co} filled, nothing sent`); return; }
  j.col = 'applied'; j.day = 6; j.at = clock(); j.act = A('Submitted ' + clock(), 'green', 'check'); S.appliedToday++; ev(j, 'Gate passed. Submitted. Confirmation page checked.'); flash(j); toast(`Submitted to ${j.co}`);
  if (!S.replyDone) { S.replyDone = true; const gen = S; setTimeout(() => { if (gen !== S) return; j.col = 'replies'; j.act = A('Recruiter question', 'orange', 'mail'); S.replies.unshift({ id: 'rn', co: j.co, from: 'Recruiting team', addr: 'recruiting@example.com', subject: 'A quick question about your application', time: clock(), tone: 'orange', label: 'Question', unread: true, body: ['Hi Alex,', 'Thanks for applying. Could you tell us your earliest start date?', 'Thanks,\nThe recruiting team'] }); ev(j, 'Reply received: a question'); flash(j); toast(`New reply from ${j.co}`, { label: 'Read', act: 'read', id: 'rn' }); refresh(); }, 18000 / S.speed); }
}
function applyStep() {
  const F = S.filling;
  if (!F) { if (S.run.active) nextJob(); return; }
  if (F.taken) return;
  const j = jobById(F.id), v = S.speed;
  if (F.phase === 'fill') { F.p += v; if (F.p >= TOTAL) { F.p = TOTAL; F.q = 0; if (j.needsCode) { F.phase = 'code'; ev(j, 'The form asked for an email code'); } else F.phase = 'gate'; } }
  else if (F.phase === 'code') { F.q += v; if (F.q >= 6) { F.phase = 'gate'; F.q = 0; ev(j, 'Code lookup found the code'); } }
  else { F.q += v; if (F.q >= 2) finish(j); }
}
function tick() {
  if (S.paused) return;
  S.n++; S.t += 0.25; userPriority(); if (S.n % Math.max(1, Math.round(3 / S.speed)) === 0) pipeline(); applyStep(); refresh();
}

/* ---------- actions ---------- */
const H = {
  nav: b => { S.screen = b.dataset.to; render(); },
  open: b => go('job', b.dataset.id),
  tab: b => { S.tab = b.dataset.t; const j = jobById(S.jobId); $('#jbody').innerHTML = jobBody(j); document.querySelectorAll('[data-act="tab"]').forEach(x => x.setAttribute('aria-pressed', x.dataset.t === S.tab)); S._jsig = null; },
  run: () => { if (startRun(null)) refresh(); },
  link: () => linkModal(),
  closemodal: () => closeModal(),
  example: b => { const i = $('#lk'); i.value = b.dataset.u; $('#lkh').innerHTML = linkHint(i.value); },
  addlink: () => {
    const v = $('#lk').value, p = parseLink(v); if (!p) { $('#lkh').innerHTML = linkHint(v || 'x'); return; }
    addJob(p); closeModal();
    toast(p.ok ? `${p.plat}: we can fill this. Approve the brief when it is ready.` : `${p.plat}: guided. You will get an answer sheet.`); S.screen = 'board'; render();
  },
  approve: b => {
    const j = jobById(b.dataset.id); if (S.streak[j.plat] != null) S.streak[j.plat]++; release(j, 'You approved the brief'); S.screen = 'board'; render();
    if (j.userSent && !S.filling && !S.run.active) { startRun(j.id); refresh(); } else toast(`Approved. ${j.co} will go out in the next run.`);
  },
  sendback: b => { const j = jobById(b.dataset.id), c = ($('#cm') || {}).value || ''; if (S.streak[j.plat] != null) S.streak[j.plat] = 0; j.flag = null; j.col = 'prep'; j.m = 1; j.act = A('Writing answers', 'blue'); ev(j, 'You sent it back' + (c ? `: "${c}"` : '')); flash(j); toast('Sent back to the Writer'); S.screen = 'board'; render(); },
  skip: b => { const j = jobById(b.dataset.id); skip(j, 'you skipped it'); S.screen = 'board'; render(); },
  undo: b => { const j = jobById(b.dataset.id); if (j && j.col === 'skipped') { j.col = j.prev || 'found'; if (j.col === 'found') j.m = 0; ev(j, 'You restored it'); flash(j); toast(`Restored ${j.co}`); if (S.screen === 'board') paintBoard(true); else if (S.screen === 'home') paintHome(); } },
  skipped: () => { const l = skippedList(); openModal(`<h2>Skipped jobs</h2><div class="card list" style="max-height:340px;overflow:auto">${l.map(j => `<div><span class="stack" style="gap:0;flex:1;min-width:0"><b>${esc(j.co)}</b><span class="small">${esc(j.role)} · ${esc(j.reason || '')}</span></span>${btn('Restore', 'restore', 'sec', { id: j.id })}</div>`).join('') || '<div>No skipped jobs yet.</div>'}</div><div class="row" style="justify-content:flex-end">${btn('Done', 'closemodal', 'pri')}</div>`); },
  restore: b => { const j = jobById(b.dataset.id); j.col = j.prev || 'found'; if (j.col === 'found') j.m = 0; flash(j); closeModal(); toast(`Restored ${j.co}`); if (S.screen === 'board') paintBoard(true); },
  qchip: b => { $('#qa').value = b.dataset.v; },
  answerq: b => { const j = jobById(b.dataset.id), v = ($('#qa').value || '').trim(); if (!v) { $('#qa').classList.add('warn'); $('#qa').focus(); return; } ev(j, `You answered: "${v}"`); j.question = null; j.col = 'prep'; j.m = 1; j.act = A('Writing answers', 'blue'); flash(j); toast('Sent to the Writer. It comes back as a brief.'); S.screen = 'board'; render(); },
  copy: b => { const j = jobById(b.dataset.id), k = +b.dataset.k, row = GSHEET(j)[k]; try { navigator.clipboard.writeText(row[1]).catch(() => { }); } catch (e) { } j.copied[k] = true; toast(`Copied ${row[0].toLowerCase()}`); $('#jbody').innerHTML = jobBody(j); },
  marksub: b => { const j = jobById(b.dataset.id); j.col = 'applied'; j.day = 6; j.at = clock(); j.act = A('Submitted by you ' + clock(), 'green', 'check'); S.appliedToday++; ev(j, 'You submitted the form and pressed Mark submitted'); flash(j); toast('Marked submitted. The Tracker will look for the confirmation email.'); S.screen = 'board'; render(); },
  posting: () => toast('In the real system this opens the original posting.'),
  holdjob: b => {
    const j = jobById(b.dataset.id); if (!S.filling || S.filling.id !== j.id) return;
    S.filling = null; j.hold = true; j.act = A('Paused by you', 'orange', 'pause'); ev(j, 'You paused it. Nothing was sent.'); toast(`Paused ${j.co}. Nothing was sent.`, { label: 'Resume', act: 'resumejob', id: j.id });
    S.screen === 'job' ? render() : refresh();
  },
  resumejob: b => {
    const j = jobById(b.dataset.id); if (!j.hold) return; j.hold = false; j.act = A('Next in the daily run'); ev(j, 'You resumed it');
    if (!S.filling && !S.run.active && !S.paused) startRun(j.id); else toast(`${j.co} is back in the queue`);
    S.screen === 'job' ? render() : refresh();
  },
  takeover: () => { S.filling.taken = true; ev(jobById(S.filling.id), 'You took over'); toast('You have control. The worker is paused.'); paintJob(true); },
  giveback: () => { S.filling.taken = false; ev(jobById(S.filling.id), 'You gave control back'); toast('Control returned to the worker.'); paintJob(true); },
  read: b => { const r = S.replies.find(x => x.id === b.dataset.id); if (!r) return; r.unread = false; S.readId = r.id; if (S.screen !== 'today') { S.screen = 'today'; render(); } else { $('#rlist').innerHTML = replyList(); $('#rpane').innerHTML = mailHtml(r); $('#runread').innerHTML = unread() ? chip(unread() + ' new', 'blue') : ''; side(); } },
  reviewneeds: () => { if (waiting().length) go('review'); else { const j = byCol('needs')[0]; if (j) go('job', j.id); } },
  batch: b => { S.batch = +b.dataset.v; paintReview(); },
  approvebatch: () => {
    const list = queue().slice(0, S.batch).filter(j => !S.unsel[j.id]); if (!list.length) return;
    list.forEach(j => { release(j, 'You approved it in a batch'); S.streak[j.plat]++; });
    toast(`Approved ${list.length}. They go out in the next run.`); refresh(); const c = $('#content'); c.scrollTop = 0;
  },
  platmode: b => {
    const p = b.dataset.p, v = b.dataset.v; if (S.modes[p] === v) return;
    if (v === 'approve') { setMode(p, v); toast(`${p}: approve mode`); render(); return; }
    openModal(`<h2>Switch ${p} to automatic?</h2><div>Clean ${p} applications will be sent without waiting for you, including the ${queue().filter(j => j.plat === p).length} waiting now. Flagged ones still wait.</div><div class="small" style="font-size:13px">${S.streak[p]} approved in a row without edits${S.streak[p] >= 20 ? '.' : '. 20 or more is suggested.'}</div><div class="row" style="justify-content:flex-end">${btn('Cancel', 'closemodal', 'sec')}${btn('Switch to automatic', 'confirmauto', 'pri', { id: p })}</div>`);
  },
  confirmauto: b => { const p = b.dataset.id, n = setMode(p, 'auto'); closeModal(); toast(`${p} is automatic. ${n} released.`); render(); },
  failcheck: b => {
    const p = b.dataset.id; setMode(p, 'approve'); S.streak[p] = 0;
    const j = S.jobs.find(x => x.plat === p && x.col === 'ready' && !(S.filling && S.filling.id === x.id));
    if (j) { j.col = 'needs'; j.proofFail = true; j.flag = 'Gate refused: a field did not match'; j.act = A('Check failed', 'orange', 'alert'); ev(j, 'Gate refused to submit. Nothing was sent.'); flash(j); }
    toast(`A ${p} check failed. ${p} is back in approve mode.`); render();
  },
  dry: () => { S.dry = !S.dry; toast(S.dry ? 'Dry run on: nothing is sent' : 'Dry run off'); render(); },
  draftreply: b => { S.draftReplies[b.dataset.id] = true; const r = S.replies.find(x => x.id === b.dataset.id); toast('Draft saved in Outlook. AxoFlow cannot send it, so you send it.'); $('#rpane') ? $('#rpane').innerHTML = mailHtml(r) : go('job', S.jobId); if (S.screen === 'job') { $('#jbody').innerHTML = jobBody(jobById(S.jobId)); } },
  draft: () => { S.out = { state: 'writing' }; $('#dpane').innerHTML = draftPane(); const gen = S; setTimeout(() => { if (gen !== S) return; S.out = { state: 'ready', draft: genDraft() }; const p = $('#dpane'); if (p) p.innerHTML = draftPane(); }, 900); },
  savedraft: () => { const d = S.out.draft; S.drafts.unshift({ who: d.name, co: d.co, status: 'Draft', time: 'Just now' }); toast('Saved to Outlook drafts. AxoFlow cannot send email, so you send it.'); $('#drl').outerHTML = screenOutreach().match(/<section class="card list" id="drl">[\s\S]*?<\/section>/)[0]; },
  copydraft: () => { const d = S.out.draft; try { navigator.clipboard.writeText(`Subject: ${d.subject}\n\n${d.body}`).catch(() => { }); } catch (e) { } toast('Copied the draft'); },
  markSent: b => { S.drafts[+b.dataset.id].status = 'Sent by you'; $('#drl').outerHTML = screenOutreach().match(/<section class="card list" id="drl">[\s\S]*?<\/section>/)[0]; },
  pause: () => { S.paused = !S.paused; toast(S.paused ? 'Paused. Nothing will run.' : 'Resumed'); render(); },
  cap: b => { S.cap = Math.min(100, Math.max(1, S.cap + +b.dataset.v)); render(); },
  speed: b => { S.speed = +b.dataset.v; render(); },
  view: b => { S.view = b.dataset.v; render(); },
  hf: b => { S.hf = b.dataset.v; S.hn = 12; paintHome(); },
  hview: b => { S.hview = b.dataset.v; paintHome(); },
  hmore: () => { S.hn += 12; paintHome(); },
  save: b => { const j = jobById(b.dataset.id); if (!j || (S.filling && S.filling.id === j.id)) return; j.prev = j.col; j.prevAct = j.act; j.col = 'saved'; j.act = A('Saved for later', 'gray'); ev(j, 'You saved it for later'); closeModal(); toast(`Saved ${j.co} for later`, { label: 'Undo', act: 'unsave', id: j.id }); refresh(); },
  unsave: b => { const j = jobById(b.dataset.id); if (!j || j.col !== 'saved') return; closeModal(); j.hold = false; if (j.prev === 'ready') { j.col = 'needs'; j.act = A('Approve the brief', 'orange', 'alert'); } else { j.col = j.prev || 'found'; j.act = j.prevAct || A('Checking the posting'); if (j.col === 'found') j.m = 0; } ev(j, 'You brought it back'); toast(`${j.co} is back`); S.screen === 'job' ? render() : refresh(); },
  origresume: () => { S.origResume = !S.origResume; $('#jbody').innerHTML = jobBody(jobById(S.jobId)); },
  covweek: b => { S.cov.w = Math.max(0, Math.min(3, S.cov.w + +b.dataset.v)); S.cov.d = S.cov.w * 7; paintCov(); },
  covsel: b => { S.cov.s = b.dataset.id; S.cov.d = +b.dataset.v; paintCov(); const n = $(`.cv[data-id="${S.cov.s}"][data-v="${S.cov.d}"]`); if (n) n.focus(); },
  arange: b => { S.arange = +b.dataset.v; S.aday = null; keepScroll(); },
  abars: b => { S.abars = +b.dataset.v; keepScroll(); },
  ametric: b => { S.ametric = b.dataset.v; keepScroll(); },
  aday: b => { S.aday = +b.dataset.t; keepScroll(); const n = $(`[data-act="aday"][data-t="${S.aday}"]`); if (n) n.focus({ preventScroll: true }); },
  hrem: () => { S.hrem = !S.hrem; S.hn = 12; paintHome(); },
  peek: b => peek(jobById(b.dataset.id)),
  peekopen: b => { closeModal(); go('job', b.dataset.id); },
  peekpass: b => { closeModal(); skip(jobById(b.dataset.id), 'you passed on it'); paintHome(); side(); },
  pass: b => { skip(jobById(b.dataset.id), 'you passed on it'); paintHome(); side(); },
  addjob: () => { linkModal(); const i = $('#lk'); if (i && /^https?:/i.test(S.q.trim())) { i.value = S.q.trim(); $('#lkh').innerHTML = linkHint(i.value); } },
  'nav-sources': () => go('sources'),
  theme: () => { setTheme(isDark() ? 'light' : 'dark'); render(); const n = $('[data-act="theme"]'); if (n) n.focus(); },
  themeset: b => { setTheme(b.dataset.v); render(); },
  sort: b => { const k = b.dataset.k; S.sort = S.sort.k === k ? { k, d: -S.sort.d } : { k, d: k === 'match' ? -1 : 1 }; paintBoard(true); },
  chat: () => { S.chat.open = !S.chat.open; paintChat(); if (S.chat.open) { const i = $('#cin'); if (i) i.focus(); } },
  chatq: b => sendChat(b.dataset.q),
  addsrc: () => openModal(`<h2>Add a source</h2><div class="small" style="font-size:13px">Paste a company careers page or a job board link. It is checked on the schedule you pick, and your criteria screen it first.</div><input class="inp" id="sl" placeholder="https://" aria-label="Careers page link"><div id="slh">${linkHint('')}</div><div class="row" style="justify-content:flex-end">${btn('Cancel', 'closemodal', 'sec')}${btn('Add source', 'savesrc', 'pri')}</div>`),
  savesrc: () => { const v = $('#sl').value, p = parseLink(v); if (!p) { $('#slh').innerHTML = linkHint(v || 'x'); return; } S.sources.push({ id: 's' + Date.now(), name: p.co + ' careers page', plat: p.plat, n: 1, unit: 'page', fill: p.ok, on: true, sched: 'Daily 6 AM', thr: 3.0, last: 'Not run yet', found: 0, kept: 0, next: 'Tomorrow 6 AM' }); closeModal(); toast(`Added ${p.co}. It runs tomorrow at 6 AM.`); if (S.screen === 'sources') $('#srcl').innerHTML = srcCards(); },
  srctoggle: b => { const x = S.sources.find(y => y.id === b.dataset.id); x.on = !x.on; x.next = x.on ? 'Tomorrow 6 AM' : null; toast(`${x.name}: ${x.on ? 'on' : 'paused'}`); $('#srcl').innerHTML = srcCards(); paintCov(); },
  srcrun: b => {
    const x = S.sources.find(y => y.id === b.dataset.id); if (!x.on) { toast('Turn this source on first'); return; }
    const j = S.pool.shift(), found = 3 + (S.n % 5), kept = j ? 1 : 0; x.last = clock(); x.found = found; x.kept = kept;
    if (j) { S.jobs.push(j); seedEv(j); flash(j); }
    toast(`${x.name}: ${found} found, ${kept} kept after screening`); $('#srcl').innerHTML = srcCards(); paintCov();
  },
  reset: () => { S = initial(); chatSig = ''; render(); toast('Prototype reset'); },
};
document.addEventListener('click', e => {
  if (e.target.id === 'modal') { closeModal(); return; }
  const b = e.target.closest('[data-act]'); if (b && H[b.dataset.act] && !b.disabled) { H[b.dataset.act](b, e); if (b.closest('#chat') && !/^chat/.test(b.dataset.act) && innerWidth < 900 && S.chat.open) { S.chat.open = false; paintChat(); } }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') { if ($('#modal').classList.contains('on')) closeModal(); else if (S.chat.open) { S.chat.open = false; paintChat(); } } if (e.key === 'Enter' && e.target.id === 'lk') H.addlink(); if (e.key === 'Enter' && e.target.id === 'sl') H.savesrc(); });
const listen = on => { const a = $('#chav .axo'); if (a && !S.chat.busy) a.setAttribute('class', 'axo ' + (on ? 'listen' : 'idle')); };
document.addEventListener('input', e => { if (e.target.id === 'cin') listen(!!e.target.value); });
document.addEventListener('change', e => { const id = e.target.dataset && e.target.dataset.pick; if (id) { if (e.target.checked) delete S.unsel[id]; else S.unsel[id] = true; paintReview(); } });
document.addEventListener('submit', e => { if (e.target.id === 'cform') { e.preventDefault(); const i = $('#cin'), v = i.value; i.value = ''; sendChat(v); const n = $('#cin'); if (n) n.focus(); } });
document.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'q') { S.q = t.value; S.screen === 'home' ? paintHome() : paintBoard(true); }
  else if (t.id === 'lk') $('#lkh').innerHTML = linkHint(t.value);
  else if (t.id === 'sl') $('#slh').innerHTML = linkHint(t.value);
  else if (t.id === 'pt') S.profileText = t.value;
  else if (t.id === 'start') { if (t.value) { S.start = t.value; side(); } }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset && t.dataset.outcome) { setOutcome(jobById(t.dataset.outcome), t.value); t.blur(); S.screen === 'job' ? render() : keepScroll(); }
  else if (t.dataset && t.dataset.home) { const k = t.dataset.home; S[k] = k === 'hmin' ? +t.value : t.value; S.hn = 12; t.blur(); paintHome(); }
  else if (t.id === 'ojob') S.outJob = t.value;
  else if (t.id === 'ssel') { S.sample = +t.value; $('#sres').innerHTML = sampleResult(); }
});
/* Keep the prototype's state across a republish: Claude's hot-reload hook hands it back as plain JSON. */
function start(d) {
  if (d && Array.isArray(d.jobs)) { S = Object.assign(initial(), d); S._bsig = S._jsig = null; if (S.screen === 'job' && !jobById(S.jobId)) S.screen = 'board'; }
  render(); setInterval(tick, 700);
}
const hot = window.claude && window.claude.hot;
if (hot && hot.snapshot) hot.snapshot(() => { const c = Object.assign({}, S); delete c._bsig; delete c._jsig; return JSON.parse(JSON.stringify(c)); });
if (hot && hot.ready) hot.ready(start); else start((hot && hot.data) || {});

darkMq.addEventListener('change', () => { if (theme === 'system') render(); });
