/// <reference types="vite/client" />

interface ImportMetaEnv {
  // "samples" shows the invented sample jobs. Set only by scripts/pack-site.mjs. Any other value uses the API.
  readonly VITE_AXOFLOW_DATA?: string;
}
