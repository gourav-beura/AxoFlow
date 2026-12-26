// Used width of the j_013 proof table at a 390px viewport, from the rendered
// table and the CSS that actually applies there. Chrome cannot run in this
// check, so this follows CSS table layout: auto tables grow to min-content;
// table-layout:fixed at width 100% stays inside the card.
const FONT_PX = 13;
const CHAR_PX = FONT_PX * 0.54;

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function matchingBrace(css, openAt) {
  let depth = 0;
  for (let i = openAt; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function mediaMatches(query, ctx) {
  const parts = query
    .replace(/^\(/, "")
    .replace(/\)$/, "")
    .split(/\s+and\s+/i)
    .map((part) => part.trim().replace(/^\(/, "").replace(/\)$/, ""));
  return parts.every((part) => {
    const max = /^max-width:\s*(\d+)px$/i.exec(part);
    if (max) return ctx.width <= Number(max[1]);
    const min = /^min-width:\s*(\d+)px$/i.exec(part);
    if (min) return ctx.width >= Number(min[1]);
    if (/^prefers-reduced-motion:\s*reduce$/i.test(part)) return ctx.reducedMotion === true;
    if (/^prefers-reduced-motion:\s*no-preference$/i.test(part)) return ctx.reducedMotion !== true;
    if (/^prefers-reduced-transparency:/i.test(part)) return false;
    if (/^prefers-color-scheme:/i.test(part)) return false;
    return true;
  });
}

function parseDecls(body) {
  const decls = {};
  for (const line of body.split(";")) {
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const prop = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (prop !== "") decls[prop] = value;
  }
  return decls;
}

function walkCss(css, ctx, onRule) {
  const text = stripComments(css);
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf("{", i);
    if (open === -1) break;
    const prelude = text.slice(i, open).trim();
    const close = matchingBrace(text, open);
    if (close === -1) break;
    const body = text.slice(open + 1, close);
    if (prelude.startsWith("@media")) {
      const query = prelude.replace(/^@media/i, "").trim();
      if (mediaMatches(query, ctx)) walkCss(body, ctx, onRule);
    } else if (!prelude.startsWith("@")) {
      onRule(prelude, parseDecls(body));
    }
    i = close + 1;
  }
}

function specificity(selector) {
  const s = selector.trim();
  if (s === "*" || s === "") return 0;
  return (s.match(/\./g) ?? []).length * 10 + (s.match(/#/g) ?? []).length * 100 + (s.match(/^[a-zA-Z]|[\s>][a-zA-Z]/g) ?? []).length;
}

function selectorMatches(selector, target) {
  return selector.split(",").some((item) => item.trim() === target);
}

export function declarationsFor(css, selector, ctx) {
  const applied = [];
  walkCss(css, ctx, (prelude, decls) => {
    if (selectorMatches(prelude, selector)) applied.push({ spec: specificity(prelude), decls });
  });
  const out = {};
  for (const item of applied.sort((a, b) => a.spec - b.spec)) Object.assign(out, item.decls);
  return out;
}

function px(value, fallback = 0) {
  if (value === undefined) return fallback;
  if (value === "0") return 0;
  const match = /^(-?\d+(?:\.\d+)?)px$/.exec(value);
  return match ? Number(match[1]) : fallback;
}

function paddingX(decls) {
  const sh = decls.padding;
  if (typeof sh === "string") {
    const parts = sh.trim().split(/\s+/);
    if (parts.length === 1) return px(parts[0]) * 2;
    if (parts.length === 2 || parts.length === 3) return px(parts[1]) * 2;
    if (parts.length === 4) return px(parts[1]) + px(parts[3]);
  }
  return px(decls["padding-left"]) + px(decls["padding-right"]);
}

function parsePx(value) {
  const match = /^(-?\d+(?:\.\d+)?)px$/.exec(value ?? "");
  return match ? Number(match[1]) : undefined;
}

function decode(text) {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"');
}

function cellText(html) {
  return decode(html.replace(/<[^>]+>/g, "")).trim();
}

function parseProofTable(html) {
  const table = /<table class="proof">([\s\S]*?)<\/table>/.exec(html)?.[1];
  if (table === undefined) return null;
  const rows = [];
  for (const row of table.matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
    const cells = [...row[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((cell) => cellText(cell[1]));
    if (cells.length > 0) rows.push(cells);
  }
  return rows;
}

function wraps(decls) {
  const wrap = decls["overflow-wrap"] ?? decls["word-wrap"] ?? "";
  const word = decls["word-break"] ?? "";
  const white = decls["white-space"] ?? "";
  if (white === "nowrap") return false;
  return wrap === "anywhere" || wrap === "break-word" || word === "break-word" || word === "break-all";
}

function minContentPx(text, decls) {
  const white = decls["white-space"] ?? "";
  if (white === "nowrap") return Math.max(text.length, 1) * CHAR_PX;
  const word = decls["word-break"] ?? "";
  if (word === "break-all") return CHAR_PX;
  const tokens = text.split(/\s+/).filter(Boolean);
  const longest = tokens.reduce((n, token) => Math.max(n, token.length), 1);
  return longest * CHAR_PX;
}

function parseKeyframes(css) {
  const text = stripComments(css);
  const frames = {};
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf("{", i);
    if (open === -1) break;
    const prelude = text.slice(i, open).trim();
    const close = matchingBrace(text, open);
    if (close === -1) break;
    const kf = /^@keyframes\s+(.+)$/i.exec(prelude);
    if (kf) frames[kf[1].trim()] = text.slice(open + 1, close);
    i = close + 1;
  }
  return frames;
}

const POSITION_PROPS = new Set([
  "left",
  "right",
  "top",
  "bottom",
  "inset",
  "inset-inline",
  "inset-inline-start",
  "inset-inline-end",
  "inset-block",
  "inset-block-start",
  "inset-block-end",
  "margin",
  "margin-left",
  "margin-right",
  "margin-top",
  "margin-bottom",
  "margin-inline",
  "margin-block",
  "translate",
  "offset",
  "offset-path",
  "offset-distance",
]);

function transformTranslates(value) {
  return /translate(?:X|Y|Z|3d)?\s*\(|\bmatrix(?:3d)?\s*\(/i.test(value ?? "");
}

function declsMove(decls) {
  for (const [prop, value] of Object.entries(decls)) {
    if (POSITION_PROPS.has(prop) && value !== undefined && value !== "auto") return true;
    if (prop === "transform" && transformTranslates(value)) return true;
  }
  return false;
}

function keyframeMoves(body) {
  const decls = {};
  walkCss(body, { width: 1024, reducedMotion: true }, (_prelude, nested) => {
    Object.assign(decls, nested);
  });
  if (Object.keys(decls).length === 0) Object.assign(decls, parseDecls(body.replace(/[^{}]+\{/g, "").replace(/\}/g, "")));
  const blocks = [...body.matchAll(/\{([^{}]+)\}/g)];
  if (blocks.length > 0) {
    return blocks.some((block) => declsMove(parseDecls(block[1])));
  }
  return declsMove(decls);
}

function transitionMoves(decls) {
  const named = decls["transition-property"] ?? "";
  const shorthand = decls.transition ?? "";
  const props = [...named.split(","), ...shorthand.split(",")].map((item) => item.trim().split(/\s+/)[0] ?? "");
  return props.some((prop) => POSITION_PROPS.has(prop) || prop === "translate");
}

function timingSpring(value) {
  if (/\bspring\s*\(/i.test(value)) return true;
  for (const match of value.matchAll(/cubic-bezier\(\s*([^)]+)\)/gi)) {
    const nums = match[1].split(",").map((item) => Number(item.trim()));
    if (nums.length === 4 && nums.every((n) => Number.isFinite(n))) {
      if (nums[1] < 0 || nums[1] > 1 || nums[3] < 0 || nums[3] > 1) return true;
    }
  }
  return false;
}

function iterationCount(decls) {
  const named = decls["animation-iteration-count"];
  if (named !== undefined) {
    if (named.trim() === "infinite") return Number.POSITIVE_INFINITY;
    const count = Number(named.trim());
    if (Number.isFinite(count)) return count;
  }
  const animation = decls.animation ?? "";
  const tokens = animation.trim().split(/[\s,]+/).filter(Boolean);
  for (const token of tokens) {
    if (token === "infinite") return Number.POSITIVE_INFINITY;
    if (/^\d+(\.\d+)?$/.test(token) && Number(token) > 1) return Number(token);
  }
  return 1;
}

function selectorsUsedBy(html) {
  const classes = new Set();
  const ids = new Set();
  for (const match of html.matchAll(/class="([^"]*)"/g)) {
    for (const name of match[1].split(/\s+/)) {
      if (name !== "") classes.add(name);
    }
  }
  for (const match of html.matchAll(/\bid="([^"]*)"/g)) ids.add(match[1]);
  return { classes, ids };
}

function classInSelector(selector, className) {
  return new RegExp(`(^|[^A-Za-z0-9_-])\\.${className}([^A-Za-z0-9_-]|$)`).test(selector);
}

function preludeUses(prelude, used) {
  return prelude.split(",").some((item) => {
    const selector = item.trim();
    if (selector === "*" || selector === "*::before" || selector === "*::after") return true;
    for (const name of used.classes) {
      if (classInSelector(selector, name)) return true;
    }
    for (const id of used.ids) {
      if (selector.includes(`#${id}`)) return true;
    }
    return false;
  });
}

function animationName(decls) {
  const named = decls["animation-name"];
  if (named !== undefined && named !== "none") return named.split(",")[0].trim();
  const animation = decls.animation ?? "";
  if (animation === "" || animation === "none") return "";
  const token = animation.trim().split(/[\s,]+/)[0] ?? "";
  if (["none", "inherit", "initial", "unset"].includes(token)) return "";
  return token;
}

export function withPrefersReducedMotion(run) {
  const previous = globalThis.matchMedia;
  globalThis.matchMedia = (query) => ({
    matches: /prefers-reduced-motion:\s*reduce/i.test(String(query)),
    media: String(query),
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return false;
    },
  });
  try {
    return run();
  } finally {
    if (previous === undefined) delete globalThis.matchMedia;
    else globalThis.matchMedia = previous;
  }
}

export function reducedMotionOnNavigation(screens, css) {
  const list = Array.isArray(screens) ? screens : [{ html: String(screens), text: String(screens) }];
  const ctx = { width: 1024, reducedMotion: true };
  const keyframes = parseKeyframes(css);
  let slides = false;
  let springs = false;
  let loops = false;
  for (const screen of list) {
    const used = selectorsUsedBy(screen.html);
    walkCss(css, ctx, (prelude, decls) => {
      if (!preludeUses(prelude, used)) return;
      const animation = decls.animation ?? "";
      if (/^\s*none\b/i.test(animation.trim()) && decls["animation-name"] === undefined) return;
      const name = animationName(decls);
      if (name !== "" && keyframeMoves(keyframes[name] ?? "")) slides = true;
      if (transitionMoves(decls)) slides = true;
      const timing = `${decls["animation-timing-function"] ?? ""} ${decls["transition-timing-function"] ?? ""} ${animation} ${decls.transition ?? ""}`;
      if (timingSpring(timing)) springs = true;
      if (iterationCount(decls) > 1) loops = true;
    });
  }
  const texts = list.map((screen) => screen.text);
  const screensChange = texts.some((text, index) => index > 0 && text !== texts[index - 1]);
  return {
    screensChange,
    slides,
    springs,
    loops,
    staticOrFade: !slides && !springs && !loops,
  };
}

export function proofTableAt390(html, css) {
  const ctx = { width: 390, reducedMotion: false };
  const rows = parseProofTable(html);
  const pad = declarationsFor(css, ".pad", ctx);
  const cardp = declarationsFor(css, ".cardp", ctx);
  const card = declarationsFor(css, ".card", ctx);
  const proof = declarationsFor(css, ".proof", ctx);
  const cell = {
    ...declarationsFor(css, ".proof td", ctx),
    ...declarationsFor(css, ".proof th, .proof td", ctx),
  };
  const cardWidth = 390 - paddingX(pad);
  const borderX = (parsePx(card.border) ?? 1) * 2;
  const containing = Math.max(0, cardWidth - borderX - paddingX(cardp));
  const tableLayout = proof["table-layout"] ?? "auto";
  const width = proof.width ?? "auto";
  const minWidth = parsePx(proof["min-width"]) ?? 0;
  let minContent = 0;
  if (rows !== null && rows.length > 0) {
    const cols = Math.max(...rows.map((row) => row.length));
    const colMin = Array.from({ length: cols }, () => 0);
    for (const row of rows) {
      row.forEach((text, i) => {
        colMin[i] = Math.max(colMin[i] ?? 0, minContentPx(text, cell) + paddingX(cell));
      });
    }
    minContent = colMin.reduce((sum, n) => sum + n, 0);
  }
  let tableWidth;
  if (tableLayout === "fixed" && (width === "100%" || proof["max-width"] === "100%")) {
    tableWidth = containing;
  } else if (width === "100%") {
    tableWidth = Math.max(containing, minContent);
  } else {
    tableWidth = minContent;
  }
  if (minWidth > tableWidth) tableWidth = minWidth;

  const email = rows?.flat().find((text) => text.includes("sam.rivera@example.com"));
  const matchHeader = rows?.[0]?.find((text) => text === "Match");
  const overflow = tableWidth > cardWidth + 0.5;
  const cellWraps = wraps(cell);
  const cols = rows?.[0]?.length ?? 4;
  const colWidth = cols > 0 ? tableWidth / cols : tableWidth;
  const emailClipped =
    overflow ||
    email === undefined ||
    (!cellWraps && minContentPx(email, { "white-space": "nowrap" }) + paddingX(cell) > colWidth + 0.5);
  const matchClipped =
    overflow ||
    matchHeader === undefined ||
    (!cellWraps && minContentPx(matchHeader, { "white-space": "nowrap" }) + paddingX(cell) > colWidth + 0.5);

  return {
    cardWidth,
    tableWidth,
    containing,
    email,
    matchHeader,
    emailClipped,
    matchClipped,
    overflow,
  };
}
