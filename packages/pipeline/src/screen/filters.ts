import { requiredYears } from "./experience.ts";
import { firstMatch, fold, htmlToText } from "./text.ts";
import type { Criteria, Job, Profile } from "./types.ts";

const SPONSORSHIP_REFUSALS = [
  /\b(?:not|unable to|cannot|can ?not|won't|will not|don't|do not|doesn't|does not)\b(?: (?:currently|be able to|able to|in a position to))*\s+(?:sponsor\b|(?:offer|provide|support|include)\b[^.]{0,30}\bsponsorship)/,
  /\bsponsorship (?:is |will )?(?:not (?:be )?(?:available|offered|provided)|unavailable)/,
  /\bnot eligible for (?:visa |immigration |employment )?sponsorship/,
  /\bwithout (?:the need for |requiring |needing |need for )?(?:current or future )?(?:visa |immigration |employment |employer |company )?sponsorship/,
];

export function refusesSponsorship(description: string): boolean {
  const text = fold(htmlToText(description));
  return SPONSORSHIP_REFUSALS.some((pattern) => pattern.test(text));
}

/** Feeds put these where a location should be. They say nothing, so they count as no location. */
const NO_LOCATION = /^(n\/?a|none|tbd|tba|unknown|various|multiple( locations)?|anywhere|-+|\.+)$/i;

/**
 * The reason a posting is ruled out, or null. Only stated facts rule a job out:
 * a missing location, date, salary or description never does.
 */
export function hardFilter(job: Job, criteria: Criteria, profile: Profile, now = Date.now()): string | null {
  const company = fold(job.company).trim();
  if (criteria.excludeCompanies?.some((name) => fold(name).trim() === company)) return "excluded company";

  const excluded = firstMatch(criteria.titles?.exclude, job.title);
  if (excluded) return `title has excluded word "${excluded}"`;
  const include = criteria.titles?.include ?? [];
  if (include.length && !firstMatch(include, job.title)) return "title has none of the wanted words";

  const { alwaysAllow, block, allow = [] } = criteria.locations ?? {};
  const location = job.location?.trim() ?? "";
  if (location && !NO_LOCATION.test(location) && !firstMatch(alwaysAllow, location)) {
    const blocked = firstMatch(block, location);
    if (blocked) return `location blocked: ${blocked}`;
    if (allow.length && !firstMatch(allow, location)) return "location not in the allowed list";
  }

  if (criteria.maxAgeDays && job.postedAt && now - job.postedAt > criteria.maxAgeDays * 86_400_000) {
    return `posted more than ${criteria.maxAgeDays} days ago`;
  }

  if (job.description) {
    if (profile.needsSponsorship && refusesSponsorship(job.description)) return "no visa sponsorship";
    if (criteria.maxRequiredYears !== undefined) {
      const years = requiredYears(job.description);
      if (years !== null && years > criteria.maxRequiredYears) return `requires ${years}+ years`;
    }
  }
  return null;
}
