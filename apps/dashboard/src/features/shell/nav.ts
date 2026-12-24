export const NAV = [
  { to: "/home", label: "Home" },
  { to: "/", label: "Jobs" },
  { to: "/review", label: "Review" },
  { to: "/today", label: "Today" },
  { to: "/sources", label: "Sources" },
  { to: "/profile", label: "Profile" },
  { to: "/activity", label: "Activity" },
  { to: "/outreach", label: "Outreach" },
  { to: "/controls", label: "Controls" },
] as const;

export function jobsPath(pathname: string): boolean {
  return pathname === "/" || pathname.startsWith("/jobs/");
}

export function pageTitle(pathname: string, jobHeading: string | undefined): string {
  if (pathname.startsWith("/jobs/")) {
    return jobHeading !== undefined && jobHeading !== "" ? jobHeading : "Job";
  }
  if (pathname === "/") return "Jobs";
  const item = NAV.find((entry) => entry.to !== "/" && pathname === entry.to);
  return item?.label ?? "AxoFlow";
}

export function documentTitle(pathname: string, jobHeading: string | undefined): string {
  return `${pageTitle(pathname, jobHeading)} · AxoFlow`;
}
