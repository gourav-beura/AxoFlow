// Asks for one fill's pictures, one request at a time, for as long as it is watched. No React and no browser globals, so
// the Node tests run it with a controlled clock.
import type { FrameOutcome } from "../../api/client.ts";

// After a failed request: try again after 1, 2 and then every 5 seconds.
export const RETRY_MS = [1_000, 2_000, 5_000] as const;
// When nothing newer came, and between two pictures.
const IDLE_MS = 1_000;
const GAP_MS = 100;

export type FrameWatch = {
  readonly get: (after: number, signal: AbortSignal) => Promise<FrameOutcome>;
  readonly onPicture: (picture: Blob) => void;
  // True while requests fail, so that the last picture is marked.
  readonly onReconnecting: (reconnecting: boolean) => void;
  // A finished fill has one last picture, which is asked for once.
  readonly once: boolean;
  readonly setTimeout: (run: () => void, ms: number) => number;
  readonly clearTimeout: (id: number) => void;
};

// Returns the function that stops the requests.
export function watchFrames(watch: FrameWatch): () => void {
  const abort = new AbortController();
  let after = 0;
  let failures = 0;
  let timer: number | undefined;

  function later(ms: number): void {
    timer = watch.setTimeout(() => { void ask(); }, ms);
  }

  async function ask(): Promise<void> {
    const outcome = await watch.get(after, abort.signal);
    if (abort.signal.aborted) return;
    if (outcome.kind === "failed") {
      watch.onReconnecting(true);
      later(RETRY_MS[Math.min(failures, RETRY_MS.length - 1)] ?? IDLE_MS);
      failures += 1;
      return;
    }
    failures = 0;
    watch.onReconnecting(false);
    if (outcome.kind === "frame") {
      after = outcome.number;
      watch.onPicture(outcome.picture);
    }
    if (!watch.once) later(outcome.kind === "frame" ? GAP_MS : IDLE_MS);
  }

  void ask();
  return () => {
    abort.abort();
    if (timer !== undefined) watch.clearTimeout(timer);
  };
}
