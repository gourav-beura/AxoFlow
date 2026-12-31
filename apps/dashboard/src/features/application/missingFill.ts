// Which held fields the Live tab can fill, and how a card's draft becomes a Fill these answer.
import type { FillAnswersRequest, FillField, FillSession } from "../../api/types.ts";

const SEARCH_NOTES: readonly FillField["note"][] = [
  "no_match",
  "several_matches",
  "no_result_in_time",
  "school",
  "school_several",
];

const inForm = (field: FillField): boolean => field.status === "filled" || field.status === "already_there";

export const isSearch = (field: FillField): boolean =>
  SEARCH_NOTES.includes(field.note) || (field.control === "combobox" && field.options.length === 0);

export const canFill = (field: FillField): boolean => {
  if (field.note === "not_needed" || field.kind === "file" || field.control === "file") return false;
  if (!inForm(field)) return field.status !== "typing";
  return field.reason !== null;
};

export const cardsWanted = (session: FillSession): boolean =>
  session.state === "done"
  && session.verdict === "needs_you"
  && session.takeOver === null
  && session.share === null
  && session.heldUntil !== null
  && session.fields.some(canFill);

export const requiredCards = (fields: readonly FillField[]): FillField[] =>
  fields.filter((field) => canFill(field) && field.required);

export const optionalCards = (fields: readonly FillField[]): FillField[] =>
  fields.filter((field) => canFill(field) && !field.required);

export const requiredFilled = (fields: readonly FillField[]): boolean =>
  fields.filter((field) => field.required && field.note !== "not_needed")
    .every((field) => inForm(field) && field.reason === null);

export type Draft = string | readonly string[] | boolean;

export const draftEmpty = (draft: Draft | undefined): boolean =>
  draft === undefined || draft === "" || draft === false || (Array.isArray(draft) && draft.length === 0);

export function answersOf(
  fields: readonly FillField[],
  drafts: { readonly [key: string]: Draft | undefined },
): FillAnswersRequest["answers"] {
  const answers: FillAnswersRequest["answers"][number][] = [];
  for (const field of fields) {
    if (!canFill(field)) continue;
    const draft = drafts[field.key];
    if (draft === undefined || draftEmpty(draft)) continue;
    if (field.control === "checkbox" && !field.multiple && field.options.length <= 1) {
      if (draft === true) answers.push({ key: field.key, choose: [field.options[0] ?? field.label] });
      continue;
    }
    if (typeof draft !== "string" && typeof draft !== "boolean") {
      if (draft.length > 0) answers.push({ key: field.key, choose: [...draft] });
      continue;
    }
    if (typeof draft === "string") {
      if (isSearch(field)) answers.push({ key: field.key, picked: draft });
      else if (field.options.length > 0) answers.push({ key: field.key, choose: [draft] });
      else answers.push({ key: field.key, value: draft });
    }
  }
  return answers;
}
