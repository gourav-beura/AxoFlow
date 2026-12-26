// The presses of Apply and Take back, and the newer of two answers about a job (docs/adr/0060-apply-queue.md). What a
// press sends is held here, outside the page, so a press still counts when Home is left and opened again. A list
// request that began before a press answers with what was true then; the job's `updatedAt` tells which is newer.
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { queueJob, takeBackJob } from "../../api/client.ts";
import type { Job } from "../../api/types.ts";
import { kickFills } from "../../components/fills.ts";
import { platformName } from "../../components/homeFilter.ts";
import { onForgetCachedPages } from "../../components/liveResource.ts";

export type QueueMove = "queue" | "take-back";

type Failure = { readonly jobId: string; readonly text: string };

type Presses = {
  // The jobs whose press has no answer yet.
  readonly busy: ReadonlyMap<string, QueueMove>;
  // The job as the server last answered a press with it.
  readonly answered: ReadonlyMap<string, Job>;
  // The presses that failed, until they are dismissed, the next press, or Home is left.
  readonly failures: readonly Failure[];
  // What a screen reader is told. `turn` changes each time, so the same words are said again.
  readonly said: { readonly text: string; readonly turn: number };
};

const NONE: Presses = { busy: new Map(), answered: new Map(), failures: [], said: { text: "", turn: 0 } };
let presses = NONE;
const listeners = new Set<() => void>();
// Reads the list again for the Home page that is open, or undefined while none is.
let openHome: (() => void) | undefined;
// Goes up when the account's data is forgotten, so an answer still on its way is dropped.
let account = 0;

function update(next: Presses): void {
  presses = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// On logout or another account. The tests call it too, so that each one starts with no press.
export function forgetPresses(): void {
  account += 1;
  update(NONE);
}
onForgetCachedPages(forgetPresses);

// The answer to a press, while it is newer than what the list says.
function newer(listed: Job, answered: Job | undefined): Job {
  return answered !== undefined && Date.parse(answered.updatedAt) > Date.parse(listed.updatedAt) ? answered : listed;
}

function failureText(job: Job, move: QueueMove, changed: boolean): string {
  const company = job.company ?? platformName(job.platform);
  if (changed) return `${company}'s job has changed. The list was updated.`;
  return move === "queue" ? `Couldn't queue ${company}. Try again.` : `Couldn't take back ${company}. Try again.`;
}

async function send(job: Job, move: QueueMove): Promise<void> {
  const sentFor = account;
  update({ ...presses, busy: new Map(presses.busy).set(job.id, move) });
  const request = move === "queue" ? queueJob : takeBackJob;
  const outcome = await request(job.id, { signal: new AbortController().signal });
  if (sentFor !== account) return;
  const busy = new Map(presses.busy);
  busy.delete(job.id);
  const answered = outcome.ok ? new Map(presses.answered).set(job.id, outcome.value) : presses.answered;
  let { failures, said } = presses;
  // With Home closed nothing is reported, then or later: the list is read again when it opens.
  if (openHome !== undefined) {
    if (!outcome.ok) {
      const text = failureText(job, move, outcome.failure === "changed");
      failures = [...failures, { jobId: job.id, text }];
    } else if (move === "queue") {
      const writes = outcome.value.writing !== null && outcome.value.writing.blocked !== "no_key";
      const text = writes
        ? "Queued. AxoFlow is writing a letter. Nothing is sent."
        : "Queued. Nothing is sent.";
      said = { text, turn: said.turn + 1 };
    }
  }
  update({ busy, answered, failures, said });
  openHome?.();
  // Apply may start a fill and Take back may stop one.
  kickFills();
}

function clearNotices(): void {
  update({ ...presses, failures: [], said: { text: "", turn: presses.said.turn } });
}

export type ApplyQueue = {
  readonly busy: Presses["busy"];
  readonly press: (job: Job, move: QueueMove) => void;
  readonly failures: Presses["failures"];
  readonly dismiss: () => void;
  readonly said: Presses["said"];
};

// The list's jobs with the answers to presses, and what the cards can do. `reload` reads the list again: after a press
// that worked, and after one that did not, which shows whether it was saved. A press started before Home was left and
// opened again reports to the page that is open when it is answered.
export function useApplyQueue(
  jobs: readonly Job[],
  reload: () => void,
): { readonly jobs: readonly Job[]; readonly queue: ApplyQueue } {
  const { busy, answered, failures, said } = useSyncExternalStore(subscribe, () => presses, () => presses);
  const latest = useRef(reload);
  useLayoutEffect(() => { latest.current = reload; });
  useEffect(() => {
    const open = (): void => { latest.current(); };
    openHome = open;
    return () => {
      if (openHome === open) openHome = undefined;
      clearNotices();
    };
  }, []);
  return {
    jobs: jobs.map((job) => newer(job, answered.get(job.id))),
    queue: {
      busy,
      failures,
      said,
      dismiss: clearNotices,
      press: (job, move) => {
        if (presses.busy.has(job.id)) return;
        clearNotices();
        void send(job, move);
      },
    },
  };
}
