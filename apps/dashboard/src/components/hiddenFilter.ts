// The board's two filters live in the address, so they survive opening a job and going back: the hidden-jobs switch and
// the search text. No request is made for either.
import { openedFromHome } from "./homeFilter.ts";

const HIDDEN = "hidden";
const SEARCH = "q";

export function includeHidden(search: string): boolean {
  return new URLSearchParams(search).get(HIDDEN) === "1";
}

export function searchText(search: string): string {
  return new URLSearchParams(search).get(SEARCH) ?? "";
}

// The query for these filters, with its "?", or nothing when neither is set.
export function filterQuery(hidden: boolean, text: string): string {
  const query = new URLSearchParams();
  if (hidden) query.set(HIDDEN, "1");
  if (text !== "") query.set(SEARCH, text);
  const string = query.toString();
  return string === "" ? "" : `?${string}`;
}

function kept(search: string): string {
  return filterQuery(includeHidden(search), searchText(search));
}

// The board's address with its filters. A job opened from Home carries Home's, which never reach the board.
export function jobsHref(search: string): string {
  return openedFromHome(search) ? "/jobs" : `/jobs${kept(search)}`;
}

export function applicationHref(id: string, search: string): string {
  return `/jobs/${id}${kept(search)}`;
}

// Whether the company or the title contains the text, ignoring case and outer spaces.
export function matchesSearch(job: { readonly company: string | null; readonly title: string | null }, text: string): boolean {
  const wanted = text.trim().toLowerCase();
  if (wanted === "") return true;
  return [job.company, job.title].some((value) => value !== null && value.toLowerCase().includes(wanted));
}
