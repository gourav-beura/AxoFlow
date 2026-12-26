import type { PageName } from "../api/types.ts";

// The page an address is, for a report. `path` is below the site's base path, with no query or fragment. A report names
// one of these and nothing else of the address.
export function pageName(path: string): PageName {
  const trimmed = path.replace(/\/+$/, "");
  if (trimmed === "" || trimmed === "/home") return "home";
  if (trimmed === "/jobs") return "jobs";
  if (/^\/jobs\/[^/]+$/.test(trimmed)) return "job";
  if (trimmed === "/profile") return "profile";
  return "other";
}
