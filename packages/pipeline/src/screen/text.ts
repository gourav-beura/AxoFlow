const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  ndash: "-", mdash: "-", rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', bull: "*",
};

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? whole;
    const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** Turns a posting body into plain lines. Some feeds send HTML with the tags themselves escaped. */
export function htmlToText(input: string): string {
  return decode(
    decode(input)
      .replace(/<\/?(p|div|li|ul|ol|br|h[1-6]|tr)\b[^>]*>/gi, "\n")
      .replace(/<\/?[a-z][^>]*>/gi, ""),
  )
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ ?\n\s*/g, "\n")
    .trim();
}

export function fold(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").replace(/[\u2018\u2019]/g, "'").toLowerCase();
}

/**
 * Whole-word match, so "AI" does not match "maintain" and "Java" does not match "JavaScript".
 * A trailing * matches any ending: "engineer*" matches "engineering".
 */
export function keyword(term: string): (text: string) => boolean {
  const prefix = term.endsWith("*");
  const bare = fold(prefix ? term.slice(0, -1) : term).trim();
  if (!bare) return () => false;
  const start = /^[a-z0-9]/.test(bare) ? "(?<![a-z0-9])" : "";
  const end = !prefix && /[a-z0-9]$/.test(bare) ? "(?![a-z0-9])" : "";
  const pattern = new RegExp(start + bare.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + end);
  return (text) => pattern.test(fold(text));
}

export function firstMatch(terms: string[] | undefined, text: string): string | undefined {
  return terms?.find((term) => keyword(term)(text));
}
