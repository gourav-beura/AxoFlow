import { hardFilter } from "./filters.ts";
import { prescore } from "./prescore.ts";
import type { Criteria, Job, Profile } from "./types.ts";

export { requiredYears } from "./experience.ts";
export { hardFilter, refusesSponsorship } from "./filters.ts";
export { prescore } from "./prescore.ts";
export { confidence, decide, parseScoutVerdict } from "./score.ts";
export { htmlToText, keyword } from "./text.ts";
export type { Criteria, Job, Profile } from "./types.ts";
export { urlKey } from "./url-key.ts";

export interface Screening { pass: boolean; by: "filter" | "prescore"; reason: string; score?: number }

/** The model-free screen: hard filters, then the pre-score. */
export function screen(job: Job, criteria: Criteria, profile: Profile, now = Date.now()): Screening {
  const ruledOut = hardFilter(job, criteria, profile, now);
  if (ruledOut) return { pass: false, by: "filter", reason: ruledOut };
  const { proceed, reason, score } = prescore(job, criteria, profile);
  return { pass: proceed, by: "prescore", reason, score };
}
