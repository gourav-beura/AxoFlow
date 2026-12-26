// The build setting that shows the invented samples instead of the API. Only scripts/pack-site.mjs sets it, for the
// Tailscale prod site, which has no API. Any other value, or none, uses the API.
export const SAMPLE_SETTING = "samples";

// Written as a direct read of import.meta.env so that Vite fixes the value at build time: a build without the setting
// then has no sample code in it at all. Vite's import.meta.env is undefined under plain Node (the unit tests), so the
// read is written to tolerate that.
export const SAMPLE_DATA: boolean =
  (import.meta.env as Partial<ImportMetaEnv> | undefined)?.VITE_AXOFLOW_DATA === SAMPLE_SETTING;
