export function prefersReducedMotion(): boolean {
  const matchMedia = globalThis.matchMedia;
  if (typeof matchMedia !== "function") return false;
  return matchMedia.call(globalThis, "(prefers-reduced-motion: reduce)").matches;
}
