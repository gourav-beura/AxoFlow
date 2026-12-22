export const NAV = [
  { to: "/home", label: "Home" },
  { to: "/", label: "Jobs" },
  { to: "/review", label: "Review" },
  { to: "/today", label: "Today" },
  { to: "/sources", label: "Sources" },
  { to: "/activity", label: "Activity" },
  { to: "/outreach", label: "Outreach" },
  { to: "/controls", label: "Controls" },
] as const;

export function jobsPath(pathname: string): boolean {
  return pathname === "/" || pathname.startsWith("/jobs/");
}

export function pageTitle(pathname: string): string {
  if (jobsPath(pathname)) return "Jobs";
  const item = NAV.find((entry) => entry.to !== "/" && pathname === entry.to);
  return item?.label ?? "AxoFlow";
}
