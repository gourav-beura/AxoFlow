import { useEffect, useRef, useState } from "react";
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
const INTERVAL_MS = 30_000;
const TIMEOUT_MS = 10_000;

// The last loaded value for each page, so a return to the page shows it at once. Kept for the tab's life only.
const cache = new Map<
  string,
  { readonly value: unknown; readonly loadedAt: number }
>();

const browserClock: Clock = {
  setTimeout: (run, ms) => window.setTimeout(run, ms),
  clearTimeout: (id) => { window.clearTimeout(id); },
  setInterval: (run, ms) => window.setInterval(run, ms),
  clearInterval: (id) => { window.clearInterval(id); },
  now: () => Date.now(),
};

const browserVisibility: Visibility = {
  visible: () => document.visibilityState === "visible",
  onChange: (run) => {
    document.addEventListener("visibilitychange", run);
    return () => { document.removeEventListener("visibilitychange", run); };
  },
};

function stateFromCache<T, F extends string>(key: string): LoadState<T, F> {
  const hit = cache.get(key);
  // The cache is written only by this hook under this key, with a value of type T.
  if (hit === undefined) return { status: "loading" };
  return {
    status: "ready",
    value: hit.value as T,
    loadedAt: hit.loadedAt,
    refreshFailed: false,
  };
}

export function useLiveResource<T, F extends string>(options: {
  readonly cacheKey: string;
  readonly load: (signal: AbortSignal) => Promise<Attempt<T, F>>;
  readonly failed: F;
}): { readonly state: LoadState<T, F>; readonly retry: () => void } {
  const { cacheKey, load, failed } = options;
  const [state, setState] = useState<LoadState<T, F>>(() =>
    stateFromCache<T, F>(cacheKey),
  );
  const loadRef = useRef(load);
  const refreshRef = useRef<Refresh | undefined>(undefined);

  useEffect(() => {
    loadRef.current = load;
  });

  useEffect(() => {
    const hit = cache.get(cacheKey);
    const refresh = startRefresh<T, F>({
      load: (signal) => loadRef.current(signal),
      failed,
      intervalMs: INTERVAL_MS,
      timeoutMs: TIMEOUT_MS,
      clock: browserClock,
      visibility: browserVisibility,
      ...(hit === undefined
        ? {}
        : { initial: { value: hit.value as T, loadedAt: hit.loadedAt } }),
      onChange: (next) => {
        if (next.status === "ready")
          cache.set(cacheKey, { value: next.value, loadedAt: next.loadedAt });
        setState(next);
      },
    });
    refreshRef.current = refresh;
    return () => {
      refresh.stop();
      refreshRef.current = undefined;
    };
  }, [cacheKey, failed]);

  return { state, retry: () => refreshRef.current?.retry() };
}
