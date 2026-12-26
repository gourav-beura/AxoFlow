import { useEffect, useRef, useState } from "react";
import type { Attempt, Clock, LoadState, Refresh, Visibility } from "./refresh.ts";
import { cachedState, startLiveResource } from "./liveResource.ts";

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

// Loads one page's data and keeps it current. Retry asks again at once; the page's state is loading, ready or failed.
export function useLiveResource<T, F extends string>(options: {
  readonly cacheKey: string;
  readonly load: (signal: AbortSignal) => Promise<Attempt<T, F>>;
  readonly failed: F;
  // The same function on every render: it is read when the page starts loading.
  readonly pace?: (value: T) => number;
}): { readonly state: LoadState<T, F>; readonly retry: () => void; readonly reload: () => void } {
  const { cacheKey, load, failed, pace } = options;
  const [state, setState] = useState<LoadState<T, F>>(
    () => cachedState<T, F>(cacheKey) ?? { status: "loading" },
  );
  const loadRef = useRef(load);
  const refreshRef = useRef<Refresh | undefined>(undefined);

  useEffect(() => {
    loadRef.current = load;
  });

  useEffect(() => {
    const refresh = startLiveResource<T, F>({
      cacheKey,
      load: (signal) => loadRef.current(signal),
      failed,
      pace,
      clock: browserClock,
      visibility: browserVisibility,
      onChange: setState,
    });
    refreshRef.current = refresh;
    return () => {
      refresh.stop();
      refreshRef.current = undefined;
    };
  }, [cacheKey, failed, pace]);

  return { state, retry: () => refreshRef.current?.retry(), reload: () => refreshRef.current?.reload() };
}
