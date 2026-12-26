// Loads one resource and keeps it current. No React and no browser globals here, so the Node tests run it with a
// controlled clock and visibility. The React hook in useLiveResource.ts supplies the real ones.

export type Attempt<T, F extends string> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: F };

export type LoadState<T, F extends string> =
  | { readonly status: "loading" }
  | { readonly status: "failed"; readonly failure: F }
  | {
      readonly status: "ready";
      readonly value: T;
      readonly loadedAt: number;
      readonly refreshFailed: boolean;
    };

export type Clock = {
  readonly setTimeout: (run: () => void, ms: number) => number;
  readonly clearTimeout: (id: number) => void;
  readonly setInterval: (run: () => void, ms: number) => number;
  readonly clearInterval: (id: number) => void;
  readonly now: () => number;
};

export type Visibility = {
  readonly visible: () => boolean;
  // Calls run on every change of visibility. Returns the function that removes the listener.
  readonly onChange: (run: () => void) => () => void;
};

export type RefreshOptions<T, F extends string> = {
  readonly load: (signal: AbortSignal) => Promise<Attempt<T, F>>;
  // The failure for a request that does not answer in time, and for one that throws.
  readonly failed: F;
  readonly intervalMs: number;
  readonly timeoutMs: number;
  // The interval a loaded value asks for, when it is not `intervalMs`.
  readonly pace?: (value: T) => number;
  readonly clock: Clock;
  readonly visibility: Visibility;
  readonly initial?: { readonly value: T; readonly loadedAt: number };
  readonly onChange: (state: LoadState<T, F>) => void;
};

export type Refresh = {
  // Asks again now. Does nothing while a request is running.
  readonly retry: () => void;
  // Asks again now and drops a running request, whose answer may be older than a change just made.
  readonly reload: () => void;
  readonly stop: () => void;
};

export function startRefresh<T, F extends string>(
  options: RefreshOptions<T, F>,
): Refresh {
  const { clock, visibility } = options;
  let current: LoadState<T, F> =
    options.initial !== undefined
      ? {
          status: "ready",
          value: options.initial.value,
          loadedAt: options.initial.loadedAt,
          refreshFailed: false,
        }
      : { status: "loading" };
  let inFlight:
    { readonly abort: AbortController; readonly timer: number } | undefined;
  let timer: number | undefined;
  const paceOf = (value: T): number => options.pace?.(value) ?? options.intervalMs;
  let interval = options.initial === undefined ? options.intervalMs : paceOf(options.initial.value);
  let stopped = false;
  let unlisten: (() => void) | undefined;

  function set(next: LoadState<T, F>): void {
    current = next;
    options.onChange(next);
  }

  function finish(
    entry: { readonly abort: AbortController; readonly timer: number },
    result: Attempt<T, F>,
  ): void {
    // A late answer, after a timeout or a stop, is ignored.
    if (stopped || inFlight !== entry) return;
    inFlight = undefined;
    clock.clearTimeout(entry.timer);
    if (result.ok) {
      set({
        status: "ready",
        value: result.value,
        loadedAt: clock.now(),
        refreshFailed: false,
      });
      const next = paceOf(result.value);
      if (next !== interval) {
        interval = next;
        if (timer !== undefined) {
          unschedule();
          schedule();
        }
      }
    } else if (current.status === "ready") {
      set({ ...current, refreshFailed: true });
    } else {
      set({ status: "failed", failure: result.failure });
    }
  }

  function request(): void {
    if (stopped || inFlight !== undefined) return;
    const abort = new AbortController();
    const entry = {
      abort,
      timer: clock.setTimeout(() => {
        abort.abort();
        finish(entry, { ok: false, failure: options.failed });
      }, options.timeoutMs),
    };
    inFlight = entry;
    new Promise<Attempt<T, F>>((resolve) => {
      resolve(options.load(abort.signal));
    }).then(
      (result) => { finish(entry, result); },
      () => { finish(entry, { ok: false, failure: options.failed }); },
    );
  }

  function schedule(): void {
    timer ??= clock.setInterval(() => { request(); }, interval);
  }

  function unschedule(): void {
    if (timer !== undefined) clock.clearInterval(timer);
    timer = undefined;
  }

  function drop(): void {
    const pending = inFlight;
    inFlight = undefined;
    if (pending === undefined) return;
    pending.abort.abort();
    clock.clearTimeout(pending.timer);
  }

  const refresh: Refresh = {
    // Retry shows loading at once after a failed first load, even when a timed reload is already running; that
    // request then answers the press, and a second press starts nothing.
    retry: () => {
      if (stopped) return;
      if (current.status === "failed") set({ status: "loading" });
      request();
    },
    reload: () => {
      if (stopped) return;
      drop();
      request();
    },
    stop: () => {
      stopped = true;
      unschedule();
      unlisten?.();
      unlisten = undefined;
      drop();
    },
  };

  request();
  if (visibility.visible()) schedule();
  unlisten = visibility.onChange(() => {
    if (stopped) return;
    if (visibility.visible()) {
      request();
      schedule();
    } else {
      unschedule();
    }
  });
  return refresh;
}

// Text for the line under the content after a failed refresh. The time is the last successful load, in the viewer's
// local time, with the date added when that load was on an earlier day.
export function formatLoadedAt(
  loadedAt: number,
  now: number = Date.now(),
): string {
  const at = new Date(loadedAt);
  const seen = new Date(now);
  const sameDay =
    at.getFullYear() === seen.getFullYear() &&
    at.getMonth() === seen.getMonth() &&
    at.getDate() === seen.getDate();
  const time = at.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  return sameDay
    ? time
    : `${at.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
}
