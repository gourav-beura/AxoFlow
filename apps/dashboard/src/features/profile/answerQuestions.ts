// The words and groups of the application answers. The questions, their options and the countries come from the
// contract (packages/api/openapi.json).
import { contract } from "../../api/contract.ts";
import type { AnswerQuestion, CountryCode } from "../../api/types.ts";

export type Kind = "one" | "many" | "text" | "list";

export type Question = {
  readonly id: AnswerQuestion;
  readonly kind: Kind;
  readonly options: readonly string[];
  // "required" is asked once for each country, "none" has no country, and "US" is for the United States only.
  readonly country: "required" | "none" | "US";
};

const asked = contract.components.schemas["AnswerQuestion"] as {
  readonly enum: readonly AnswerQuestion[];
  readonly "x-limits": { readonly countries: number };
  readonly "x-questions": {
    readonly [id in AnswerQuestion]: Pick<Question, "kind" | "country"> & { readonly options?: readonly string[] };
  };
};

export const QUESTIONS: readonly Question[] = asked.enum.map((id) => ({ id, options: [], ...asked["x-questions"][id] }));
export const MAX_COUNTRIES = asked["x-limits"].countries;
export const COUNTRIES = (contract.components.schemas["CountryCode"] as { readonly enum: readonly CountryCode[] }).enum;

const regions = new Intl.DisplayNames(["en"], { type: "region" });
export const countryName = (code: CountryCode): string => regions.of(code) ?? code;

const LABELS: { readonly [id in AnswerQuestion]: string } = {
  work_authorized: "Are you legally allowed to work in {country}?",
  work_permit: "What allows you to work in {country}?",
  sponsorship_now: "Do you need sponsorship now to work in {country}?",
  sponsorship_future: "Will you need sponsorship in the future to work in {country}?",
  pay_expectation: "What pay do you expect in {country}?",
  work_arrangement: "Where do you want to work?",
  employment_type: "What kinds of job do you want?",
  relocate: "Are you willing to relocate?",
  start_availability: "How soon can you start?",
  target_titles: "Job titles you want",
  target_locations: "Locations you want",
  excluded_title_words: "Title words to exclude",
  excluded_locations: "Locations to exclude",
  excluded_companies: "Companies to exclude",
  gender: "Gender",
  hispanic_or_latino: "Are you Hispanic or Latino?",
  race: "Race",
  veteran_status: "Are you a protected veteran?",
  disability: "Do you have a disability, or have you had one?",
};

// The names that take "the" in a sentence.
const WITH_THE: readonly CountryCode[] = ["AE", "BS", "CD", "CF", "DO", "GB", "GM", "KM", "MH", "MV", "NL", "PH", "SB", "US"];

export function labelOf(question: AnswerQuestion, country: CountryCode | null): string {
  if (country === null) return LABELS[question];
  const name = WITH_THE.includes(country) ? `the ${countryName(country)}` : countryName(country);
  return LABELS[question].replace("{country}", name);
}

export const DECLINE_LABEL = "Prefer not to say";

const OPTION_LABELS: { readonly [option: string]: string } = {
  yes: "Yes",
  no: "No",
  citizen: "Citizen",
  permanent_resident: "Permanent resident",
  refugee_or_asylee: "Refugee or asylee",
  work_visa: "Work visa",
  student_visa: "Student visa",
  other: "Other",
  on_site: "On site",
  hybrid: "Hybrid",
  remote: "Remote",
  full_time: "Full time",
  part_time: "Part time",
  contract: "Contract",
  internship: "Internship",
  female: "Female",
  male: "Male",
  non_binary: "Non-binary",
  american_indian_or_alaska_native: "American Indian or Alaska Native",
  asian: "Asian",
  black_or_african_american: "Black or African American",
  native_hawaiian_or_other_pacific_islander: "Native Hawaiian or Other Pacific Islander",
  white: "White",
  two_or_more: "Two or more races",
};

export const optionLabel = (option: string): string => OPTION_LABELS[option] ?? option;

export const GROUP_TITLES = {
  country: "Working in a country",
  work: "How you want to work",
  jobs: "Jobs you want",
  voluntary: "Voluntary questions",
} as const;

export type Group = keyof typeof GROUP_TITLES;

const JOBS: readonly AnswerQuestion[] = [
  "target_titles",
  "target_locations",
  "excluded_title_words",
  "excluded_locations",
  "excluded_companies",
];

function groupOf(question: Question): Group {
  if (question.country === "required") return "country";
  if (question.country === "US") return "voluntary";
  return JOBS.includes(question.id) ? "jobs" : "work";
}

export const questionsIn = (group: Group): readonly Question[] => QUESTIONS.filter((item) => groupOf(item) === group);
