// Watches the fills on every page of the app, and tells the person when one needs them or all are over.
import { useEffect, useLayoutEffect, useRef } from "react";
import { useNavigate } from "react-router";
import { fillRows, watchFills, type WatchOptions } from "./fills.ts";
import { announce, clearMark, markTitle, NOTICES, readySound } from "./fillsAlerts.ts";

export function FillsWatch({ load }: { readonly load: WatchOptions["load"] }) {
  const navigate = useNavigate();
  const latest = useRef(navigate);
  useLayoutEffect(() => { latest.current = navigate; });
  useEffect(() => {
    const stop = watchFills({
      load,
      onAlert: (alert) => {
        // A form that still waits for the person outranks the news that the others are over.
        const waits = fillRows()?.some((row) => row.state === "needs_you") === true;
        markTitle(NOTICES[waits ? "needs-you" : alert.kind].mark);
        announce(alert, (path) => { void latest.current(path); });
      },
      visibility: {
        visible: () => document.visibilityState === "visible",
        onChange: (run) => {
          document.addEventListener("visibilitychange", run);
          return () => { document.removeEventListener("visibilitychange", run); };
        },
      },
      setTimeout: (run, ms) => window.setTimeout(run, ms),
      clearTimeout: (id) => { window.clearTimeout(id); },
      now: () => Date.now(),
    });
    // A switch left on from before makes sound again after the first press on this page.
    window.addEventListener("pointerdown", readySound);
    return () => {
      stop();
      clearMark();
      window.removeEventListener("pointerdown", readySound);
    };
  }, [load]);
  return null;
}
