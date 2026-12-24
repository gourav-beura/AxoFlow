// The theme follows the system unless the button chose the other one. That choice is the only thing the app keeps in
// browser storage. index.html applies it before the first paint. Storage that is blocked, or holds something else, is
// ignored: the theme still switches for the visit.
export type Theme = "light" | "dark";

const KEY = "axoflow-theme";
const DARK = "(prefers-color-scheme: dark)";
const listeners = new Set<() => void>();

function systemTheme(): Theme {
  return typeof globalThis.matchMedia === "function" && globalThis.matchMedia(DARK).matches ? "dark" : "light";
}

export function currentTheme(): Theme {
  const chosen = document.documentElement.getAttribute("data-theme");
  return chosen === "light" || chosen === "dark" ? chosen : systemTheme();
}

export function toggleTheme(): void {
  const next: Theme = currentTheme() === "dark" ? "light" : "dark";
  // Choosing what the system already has goes back to following the system.
  const follow = next === systemTheme();
  if (follow) document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", next);
  try {
    if (follow) globalThis.localStorage.removeItem(KEY);
    else globalThis.localStorage.setItem(KEY, next);
  } catch {
    // Blocked storage: the choice lasts for this visit.
  }
  for (const run of listeners) run();
}

export function subscribeTheme(run: () => void): () => void {
  listeners.add(run);
  const query = typeof globalThis.matchMedia === "function" ? globalThis.matchMedia(DARK) : undefined;
  query?.addEventListener("change", run);
  return () => {
    listeners.delete(run);
    query?.removeEventListener("change", run);
  };
}
