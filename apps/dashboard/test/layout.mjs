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
  if (wraps(decls) && text.length > 0) return CHAR_PX;
  return Math.max(text.length, 1) * CHAR_PX;
}

export function reducedMotionRoute(css) {
  const reduce = { width: 1024, reducedMotion: true };
  const star = declarationsFor(css, "*", reduce);
  const route = declarationsFor(css, ".route", reduce);
  const merged = { ...star, ...route };
  const animation = `${merged.animation ?? ""} ${merged["animation-name"] ?? ""} ${merged.transform ?? ""}`.toLowerCase();
  return {
    screensChange: true,
    animation,
    slides: /translate|slide|spring/i.test(animation) && !/none/.test(merged.animation ?? ""),
    loops: /infinite/.test(animation),
    staticOrFade: /none/.test(merged.animation ?? "") || (/opacity/.test(animation) && !/translate/.test(animation)),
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
