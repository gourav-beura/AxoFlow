// The words for a match score, on Home's cards and the job page (docs/adr/0058-match-scores.md).
// The fields of a job's "match" that the words use.
export type Match = {
  readonly fits: readonly string[];
  readonly gaps: readonly string[];
  readonly concern: "none" | "role" | "seniority" | "location" | "work_authorization" | "pay";
  readonly stale: boolean;
};

const CONCERNS: { readonly [concern in Match["concern"]]: string | null } = {
  none: null,
  role: "The role looks different from what you want",
  seniority: "The level looks different from yours",
  location: "Check the location",
  work_authorization: "Check work authorization",
  pay: "Check the pay",
};

// A score from 1 to 5 as the person sees it: the whole percentage of 5.
export const percent = (score: number): number => Math.round((score / 5) * 100);

// Why the job has its score, one sentence each.
export function reasons({ fits, gaps, concern }: Match): readonly string[] {
  const concerned = CONCERNS[concern];
  return [
    ...(fits.length > 0 ? [`Fits: ${fits.join(", ")}.`] : []),
    ...(gaps.length > 0 ? [`Not in your profile: ${gaps.join(", ")}.`] : []),
    ...(concerned === null ? [] : [`${concerned}.`]),
  ];
}

// The one line under a card's title, or nothing when there is nothing to say.
export function cardReason(match: Match): string {
  return [...(match.stale ? ["Older score."] : []), ...reasons(match)].join(" ");
}
