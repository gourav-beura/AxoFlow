import type { IconName } from "../../components/Icon.tsx";

type NavItem = { readonly to: string; readonly label: string; readonly icon: IconName };

// The sidebar's two groups, in the prototype's order with its icons (design/prototype/app.js, NAV and NAV2). "How it
// works" is left out: the app has no such page.
export const NAV_GROUPS: readonly { readonly title: string; readonly items: readonly NavItem[] }[] = [
  {
    title: "Pipeline",
    items: [
      { to: "/home", label: "Home", icon: "home" },
      { to: "/", label: "Jobs", icon: "board" },
      { to: "/review", label: "Review", icon: "check" },
      { to: "/today", label: "Today", icon: "sun" },
      { to: "/activity", label: "Activity", icon: "chart" },
      { to: "/outreach", label: "Outreach", icon: "send" },
    ],
  },
  {
    title: "Setup",
    items: [
      { to: "/sources", label: "Sources", icon: "db" },
      { to: "/profile", label: "Profile and criteria", icon: "user" },
      { to: "/controls", label: "Controls", icon: "sliders" },
    ],
  },
];

export const NAV: readonly NavItem[] = NAV_GROUPS.flatMap((group) => group.items);

// The narrow window's tab bar. Profile works, so it takes the place the prototype gives Controls.
export const TABS: readonly (NavItem & { readonly short: string })[] = ["/home", "/", "/review", "/today", "/outreach", "/profile"]
  .flatMap((to) => NAV.filter((item) => item.to === to))
  .map((item) => ({ ...item, short: item.to === "/profile" ? "Profile" : item.label }));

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
