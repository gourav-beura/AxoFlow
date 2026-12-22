const HIDDEN = "hidden";

export function includeHidden(search: string): boolean {
  const query = search.startsWith("?") ? search.slice(1) : search;
  return new URLSearchParams(query).get(HIDDEN) === "1";
}

export function jobsHref(search: string): string {
  return includeHidden(search) ? "/?hidden=1" : "/";
}

export function applicationHref(id: string, search: string): string {
  return includeHidden(search) ? `/jobs/${id}?hidden=1` : `/jobs/${id}`;
}
