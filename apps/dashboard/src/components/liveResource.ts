// The timing and the cache of a live page, with no React and no browser globals, so the Node tests run it with a
// controlled clock, visibility and fetch. The React hook in useLiveResource.ts passes the browser's clock and page
// visibility, and nothing else.
import {
  type Attempt,
  type Clock,
  type LoadState,
  type Refresh,
  type Visibility,
  startRefresh,
} from "./refresh.ts";

// Reload every 30 seconds while the tab is visible, and give up on a request after 10 seconds, so one that never
// answers cannot hold up the next tick.
export const REFRESH_INTERVAL_MS = 30_000;
// While a shown letter is being written or checked.
export const WRITING_INTERVAL_MS = 5_000;
export const REQUEST_TIMEOUT_MS = 10_000;

// The last loaded value for each page, so a return to the page shows it at once. Kept for the tab's life only.
const cache = new Map<string, { readonly value: unknown; readonly loadedAt: number }>();

// What else a page holds of an account.
const forgetters = new Set<() => void>();

export function onForgetCachedPages(forget: () => void): void {
  forgetters.add(forget);
}

// Empties the cache, and what pages registered beside it: on logout or another account. The tests call it so each one
// starts a page with no cached list.
export function forgetCachedPages(): void {
  cache.clear();
  for (const forget of forgetters) forget();
}

// The state a page starts in: its cached list when there is one, otherwise loading.
export function cachedState<T, F extends string>(key: string): LoadState<T, F> | undefined {
  const hit = cache.get(key);
  // The cache is written only by this module under this key, with a value of type T.
  if (hit === undefined) return undefined;
  return {
    status: "ready",
    value: hit.value as T,
    loadedAt: hit.loadedAt,
    refreshFailed: false,
  };
}

export type LiveResourceOptions<T, F extends string> = {
  readonly cacheKey: string;
  readonly load: (signal: AbortSignal) => Promise<Attempt<T, F>>;
  readonly failed: F;
  readonly pace?: ((value: T) => number) | undefined;
  readonly clock: Clock;
  readonly visibility: Visibility;
  readonly onChange: (state: LoadState<T, F>) => void;
};

export function startLiveResource<T, F extends string>(options: LiveResourceOptions<T, F>): Refresh {
  const hit = cache.get(options.cacheKey);
  return startRefresh<T, F>({
    load: options.load,
    failed: options.failed,
    intervalMs: REFRESH_INTERVAL_MS,
    timeoutMs: REQUEST_TIMEOUT_MS,
    ...(options.pace === undefined ? {} : { pace: options.pace }),
    clock: options.clock,
    visibility: options.visibility,
    ...(hit === undefined
      ? {}
      : { initial: { value: hit.value as T, loadedAt: hit.loadedAt } }),
    onChange: (next) => {
      if (next.status === "ready")
        cache.set(options.cacheKey, { value: next.value, loadedAt: next.loadedAt });
      options.onChange(next);
    },
  });
}
