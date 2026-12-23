// A controlled clock and page visibility for the refresh tests. Timers run only when the test advances the clock.

export function fakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout(run, ms) {
      const id = nextId++;
      timers.set(id, { at: now + ms, run, every: undefined });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    setInterval(run, ms) {
      const id = nextId++;
      timers.set(id, { at: now + ms, run, every: ms });
      return id;
    },
    clearInterval: (id) => timers.delete(id),
    timerCount: () => timers.size,
    advance(ms) {
      const end = now + ms;
      for (;;) {
        let next;
        for (const [id, timer] of timers) {
          if (timer.at <= end && (next === undefined || timer.at < timers.get(next).at)) next = id;
        }
        if (next === undefined) break;
        const timer = timers.get(next);
        now = timer.at;
        if (timer.every === undefined) timers.delete(next);
        else timer.at += timer.every;
        timer.run();
      }
      now = end;
    },
  };
}

export function fakeVisibility(initial = true) {
  let visible = initial;
  const listeners = new Set();
  return {
    visible: () => visible,
    onChange(run) {
      listeners.add(run);
      return () => listeners.delete(run);
    },
    listeners: () => listeners.size,
    set(next) {
      visible = next;
      for (const run of [...listeners]) run();
    },
  };
}

export const flush = () => new Promise((resolve) => setImmediate(resolve));
