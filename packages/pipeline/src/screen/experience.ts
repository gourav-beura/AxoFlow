import { htmlToText } from "./text.ts";

const YEARS = /\b(\d{1,2})\s*(?:\+|plus)?\s*(?:(?:-|\u2013|to)\s*\d{1,2}\s*\+?\s*)?(?:years?|yrs?)\b/gi;
const OPTIONAL = /\b(preferred|nice[- ]to[- ]have|a plus|bonus|ideally|desired)\b/i;
const REQUIRED_HEADING = /\b(requirements?|qualifications|must[- ]have|minimum|what you|you have|responsibilities|about)\b/i;

/** The most years of experience the posting requires, or null when it states none. */
export function requiredYears(description: string): number | null {
  let optionalSection = false;
  let most: number | null = null;
  for (const line of htmlToText(description).split("\n")) {
    const heading = line.length < 70 && !/\d/.test(line);
    if (heading && OPTIONAL.test(line)) optionalSection = true;
    else if (heading && REQUIRED_HEADING.test(line)) optionalSection = false;
    if (optionalSection) continue;
    for (const sentence of line.split(/(?<=[.;!?])\s+/)) {
      if (OPTIONAL.test(sentence) || !/\bexperience\b/i.test(sentence)) continue;
      for (const [, first] of sentence.matchAll(YEARS)) {
        const years = Number(first);
        if (years <= 25) most = Math.max(most ?? 0, years);
      }
    }
  }
  return most;
}
