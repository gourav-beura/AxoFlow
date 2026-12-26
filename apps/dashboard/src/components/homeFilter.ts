// Home's search, filters, view and number of jobs shown. All of it lives in the address, so it survives a reload, and a
// job opened from Home carries it (with from=home) for the way back. No request is made for any of it.
const FIRST = 12;
export const STEP = 12;
// The list holds at most 300 jobs, so a larger number in the address is not one Home wrote.
const MOST_SHOWN = 1000;

export type HomeView = "cards" | "list";

export type HomeSort = "match" | "new";

export type HomeFilters = {
  readonly text: string;
  readonly source: string;
  readonly location: string;
  readonly remoteOnly: boolean;
  readonly view: HomeView;
  readonly sort: HomeSort;
  readonly shown: number;
};

export function homeFilters(search: string): HomeFilters {
  const query = new URLSearchParams(search);
  const shown = Number(query.get("n") ?? FIRST);
  return {
    text: query.get("q") ?? "",
    source: query.get("src") ?? "",
    location: query.get("loc") ?? "",
    remoteOnly: query.get("remote") === "1",
    view: query.get("view") === "list" ? "list" : "cards",
    sort: query.get("sort") === "new" ? "new" : "match",
    shown: Number.isInteger(shown) && shown >= FIRST && shown <= MOST_SHOWN ? shown : FIRST,
  };
}

function params(filters: HomeFilters, query = new URLSearchParams()): string {
  if (filters.text !== "") query.set("q", filters.text);
  if (filters.source !== "") query.set("src", filters.source);
  if (filters.location !== "") query.set("loc", filters.location);
  if (filters.remoteOnly) query.set("remote", "1");
  if (filters.view === "list") query.set("view", "list");
  if (filters.sort === "new") query.set("sort", "new");
  if (filters.shown !== FIRST) query.set("n", String(filters.shown));
  const string = query.toString();
  return string === "" ? "" : `?${string}`;
}

// Home's query, with its "?", or nothing when everything is at its default.
export const homeQuery = (filters: HomeFilters): string => params(filters);

export const openedFromHome = (search: string): boolean => new URLSearchParams(search).get("from") === "home";

export function homeJobHref(id: string, filters: HomeFilters): string {
  return `/jobs/${id}${params(filters, new URLSearchParams({ from: "home" }))}`;
}

// Where the "Home" links lead: back to the same filters from Home itself and from a job opened there.
export function homeHref(pathname: string, search: string): string {
  return pathname === "/" || openedFromHome(search) ? `/${homeQuery(homeFilters(search))}` : "/";
}

export function isFiltered(filters: HomeFilters): boolean {
  return filters.text.trim() !== "" || filters.source !== "" || filters.location.trim() !== "" || filters.remoteOnly;
}

type Filtered = {
  readonly platform: string;
  readonly location: string | null;
  readonly remote: boolean | null;
};

// The source, location and remote filters. The text search is matchesSearch, as on the board.
export function matchesHome(job: Filtered, filters: HomeFilters): boolean {
  const wanted = filters.location.trim().toLowerCase();
  return (
    (filters.source === "" || job.platform === filters.source) &&
    (wanted === "" || (job.location ?? "").toLowerCase().includes(wanted)) &&
    (!filters.remoteOnly || job.remote === true)
  );
}

// One place of a job that may name many, joined by " · ": the first that holds the wanted text, else the first.
export function shownPlace(location: string | null, wanted: string): { readonly place: string; readonly more: number } | undefined {
  const places = (location ?? "").split(" · ").filter((place) => place.trim() !== "");
  const text = wanted.trim().toLowerCase();
  const place = places.find((entry) => text !== "" && entry.toLowerCase().includes(text)) ?? places[0];
  return place === undefined ? undefined : { place, more: places.length - 1 };
}

// The calendar day in the reader's time zone, as a number that sorts.
export function localDay(value: string | number): number {
  const at = new Date(value);
  return at.getFullYear() * 10_000 + at.getMonth() * 100 + at.getDate();
}

// The latest day AxoFlow found a job comes first. Within a day the API's order stays (sort is stable).
export function newestFirst<T extends { readonly foundAt: string }>(jobs: readonly T[]): readonly T[] {
  return [...jobs].sort((a, b) => localDay(b.foundAt) - localDay(a.foundAt));
}

// The highest score first, and jobs with no score last. Equal scores keep the API's order (sort is stable).
export function bestFirst<T extends { readonly score: number | null }>(jobs: readonly T[]): readonly T[] {
  return [...jobs].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
}

// The boards send "greenhouse"; the page writes "Greenhouse".
export function platformName(platform: string): string {
  return platform.charAt(0).toUpperCase() + platform.slice(1);
}
