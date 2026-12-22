import { requiredYears } from "./experience.ts";
import { firstMatch, fold, htmlToText, keyword } from "./text.ts";
import type { Criteria, Job, Profile } from "./types.ts";

/** Whole percentages, so a score is an exact number of hundredths and never a rounding accident. */
export const WEIGHTS = { title: 35, skills: 35, experience: 10, pay: 20 } as const;
export const DEFAULT_THRESHOLD = 3.0;
/** A signal with no evidence counts in the job's favor. */
export const UNKNOWN_SCORE = 4;

type Name = keyof typeof WEIGHTS;
export interface Signal { score: number; known: boolean; note: string }

const unknown = (note: string): Signal => ({ score: UNKNOWN_SCORE, known: false, note });
const known = (score: number, note: string): Signal => ({ score, known: true, note });

const GENERIC = new Set(["engineer", "developer", "manager", "specialist", "analyst", "senior", "staff", "lead", "principal", "junior", "of", "and", "the"]);
const words = (text: string) => fold(text).split(/[^a-z0-9+#]+/).filter((word) => word && !GENERIC.has(word));

function titleSignal(job: Job, criteria: Criteria): Signal {
  const { targets = [], adjacent = [] } = criteria.titles ?? {};
  if (!targets.length && !adjacent.length) return unknown("no target roles set");
  const target = firstMatch(targets, job.title);
  if (target) return known(5, `matches target role "${target}"`);
  const near = firstMatch(adjacent, job.title);
  if (near) return known(4, `matches adjacent role "${near}"`);
  const wanted = new Set([...targets, ...adjacent].flatMap(words));
  return words(job.title).some((word) => wanted.has(word))
    ? known(3, "title partly overlaps the target roles")
    : known(1, "title matches no target role");
}

function skillsSignal(text: string, profile: Profile): Signal {
  if (!profile.skills?.length || !text) return unknown("no skills or no description to compare");
  const found = profile.skills.filter((skill) => keyword(skill)(text));
  const score = found.length >= 5 ? 5 : found.length >= 3 ? 4 : found.length + 1;
  return known(score, `posting names ${found.length} of your skills`);
}

function experienceSignal(text: string, profile: Profile): Signal {
  const required = text ? requiredYears(text) : null;
  if (required === null || profile.years === undefined) return unknown("years not comparable");
  const over = required - profile.years;
  const stretch = profile.stretchYears ?? 1;
  const score = over <= 0 ? 5 : over <= stretch ? 4 : over <= stretch + 2 ? 2 : 1;
  return known(score, `requires ${required}+ years, you have ${profile.years}`);
}

function paySignal(job: Job, criteria: Criteria): Signal {
  const floor = criteria.minSalary;
  const top = job.salary?.max ?? job.salary?.min;
  if (!floor || !top || job.salary?.currency !== floor.currency) return unknown("pay not comparable");
  const score = top >= floor.amount ? 5 : top >= floor.amount * 0.9 ? 3 : 1;
  return known(score, `top of pay range is ${top} ${floor.currency}, your floor is ${floor.amount}`);
}

export interface Prescore {
  score: number;
  proceed: boolean;
  reason: string;
  signals: Record<Name, Signal>;
}

/** A model-free estimate of fit, to keep obvious mismatches away from the Scout. */
export function prescore(job: Job, criteria: Criteria, profile: Profile): Prescore {
  const text = htmlToText(job.description ?? "");
  const signals: Record<Name, Signal> = {
    title: titleSignal(job, criteria),
    skills: skillsSignal(text, profile),
    experience: experienceSignal(text, profile),
    pay: paySignal(job, criteria),
  };
  const names = Object.keys(WEIGHTS) as Name[];
  const hundredths = names.reduce((sum, name) => sum + WEIGHTS[name] * signals[name].score, 0);
  const score = hundredths / 100;
  const result = (proceed: boolean, reason: string): Prescore => ({ score, proceed, reason, signals });

  if (hundredths >= Math.round((criteria.prescoreThreshold ?? DEFAULT_THRESHOLD) * 100)) return result(true, "score meets the threshold");
  const against = names
    .filter((name) => signals[name].known && signals[name].score < UNKNOWN_SCORE)
    .sort((a, b) => WEIGHTS[b] * (5 - signals[b].score) - WEIGHTS[a] * (5 - signals[a].score));
  if (!against.length) return result(true, "nothing counts against it");
  if (against.length === 1 && against[0] === "pay") return result(true, "pay alone never rejects");
  return result(false, signals[against[0]].note);
}
