// The presses of Apply and Take back, and the newer of two answers about a job (docs/adr/0060-apply-queue.md). What a
// press sends is held here, outside the page, so a press still counts when Home is left and opened again. A list
// request that began before a press answers with what was true then; the job's `updatedAt` tells which is newer. Home
// and the job page share it, so both show one state. The page passes in the two requests, which only src/api may make.
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { kickFills } from "./fills.ts";
import { platformName } from "./homeFilter.ts";
import type { Writing } from "./jobStatus.ts";
import { onForgetCachedPages } from "./liveResource.ts";

export type QueueMove = "queue" | "take-back";

// What the presses and their buttons read of a job. The whole job is the contract's.
export type QueueJob = {
  readonly id: string;
  readonly company: string | null;
  readonly platform: string;
  readonly stage: string;
  readonly outcome: string | null;
  readonly activity: string | null;
  readonly applyQueue?: string | undefined;
  readonly takeOver?: string | undefined;
  readonly writing?: Writing | null | undefined;
  readonly updatedAt: string;
};

type Send<J> = (
  id: string,
  options: { readonly signal: AbortSignal },
) => Promise<{ readonly ok: true; readonly value: J } | { readonly ok: false; readonly failure: string }>;

export type QueueSends<J> = { readonly queue: Send<J>; readonly "take-back": Send<J> };

type Failure = { readonly jobId: string; readonly text: string };

type Presses = {
  // The jobs whose press has no answer yet.
  readonly busy: ReadonlyMap<string, QueueMove>;
  // True while a sequential batch Apply is running.
  readonly batching: boolean;
  // How far a running batch is: the job being queued (from 1) and how many it has.
  readonly progress: { readonly done: number; readonly total: number } | undefined;
  // The job as the server last answered a press with it.
  readonly answered: ReadonlyMap<string, QueueJob>;
  // The presses that failed, until they are dismissed, the next press, or the page is left.
  readonly failures: readonly Failure[];
  // What a screen reader is told. `turn` changes each time, so the same words are said again.
  readonly said: { readonly text: string; readonly turn: number };
};

const NONE: Presses = { busy: new Map(), batching: false, progress: undefined, answered: new Map(), failures: [], said: { text: "", turn: 0 } };
let presses = NONE;
const listeners = new Set<() => void>();
// Reads the data again for the page with the buttons that is open, or undefined while none is.
let openPage: (() => void) | undefined;
// Where the open page shows its jobs: Home's list, or one job's page, which has no list.
let openWhere: "list" | "page" = "list";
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

// An answer is the same kind of job as the one it replaces, since one app sends both.
function isNewer<J extends QueueJob>(answered: QueueJob | undefined, listed: J): answered is J {
  return answered !== undefined && Date.parse(answered.updatedAt) > Date.parse(listed.updatedAt);
}

function failureText(job: QueueJob, move: QueueMove, changed: boolean): string {
  const company = job.company ?? platformName(job.platform);
  if (changed) {
    return `${company}'s job has changed. ${openWhere === "list" ? "The list was updated." : "The page was updated."}`;
  }
  return move === "queue" ? `Couldn't queue ${company}. Try again.` : `Couldn't take back ${company}. Try again.`;
}

function batchSummary(succeeded: number, failed: number): string {
  const okNoun = succeeded === 1 ? "job" : "jobs";
  const badNoun = failed === 1 ? "job" : "jobs";
  if (succeeded > 0 && failed === 0) return `${String(succeeded)} ${okNoun} queued. Nothing is sent.`;
  if (succeeded > 0 && failed > 0) return `${String(succeeded)} ${okNoun} queued, ${String(failed)} failed. Nothing is sent.`;
  return `Couldn't queue ${String(failed)} ${badNoun}.`;
}

async function send<J extends QueueJob>(
  job: J,
  move: QueueMove,
  sends: QueueSends<J>,
  onQueued?: (queued: J) => void,
): Promise<void> {
  const sentFor = account;
  const pageAtSend = openPage;
  update({ ...presses, busy: new Map(presses.busy).set(job.id, move) });
  const outcome = await sends[move](job.id, { signal: new AbortController().signal });
  if (sentFor !== account) return;
  const busy = new Map(presses.busy);
  busy.delete(job.id);
  const answered = outcome.ok ? new Map(presses.answered).set(job.id, outcome.value) : presses.answered;
  let { failures, said } = presses;
  // With the page closed nothing is reported, then or later: its data is read again when it opens.
  if (openPage !== undefined) {
    if (!outcome.ok) {
      const text = failureText(job, move, outcome.failure === "changed");
      failures = [...failures, { jobId: job.id, text }];
    } else if (move === "take-back") {
      said = { text: "Taken back.", turn: said.turn + 1 };
    } else {
      const writing = outcome.value.writing ?? null;
      const writes = writing !== null && writing.blocked !== "no_key";
      const text = writes
        ? "Queued. AxoFlow is writing a letter. Nothing is sent."
        : "Queued. Nothing is sent.";
      said = { text, turn: said.turn + 1 };
    }
  }
  update({ ...presses, busy, answered, failures, said });
  openPage?.();
  // Apply may start a fill and Take back may stop one.
  kickFills();
  // Only the page that was open when the press was sent may act on it. A page left and opened again is a new one.
  if (openPage !== undefined && openPage === pageAtSend && outcome.ok && move === "queue") {
    onQueued?.(outcome.value);
  }
}

// A job taken back, or otherwise changed, while it waited its turn in the batch is not queued.
function takenBackSince(job: QueueJob): boolean {
  const answer = presses.answered.get(job.id);
  return (
    answer !== undefined &&
    answer.applyQueue !== undefined &&
    answer.applyQueue !== "can_add" &&
    answer.applyQueue !== job.applyQueue &&
    Date.parse(answer.updatedAt) >= Date.parse(job.updatedAt)
  );
}

async function sendBatch<J extends QueueJob>(
  jobs: readonly J[],
  sends: QueueSends<J>,
  onDone?: (succeededIds: readonly string[]) => void,
): Promise<void> {
  const sentFor = account;
  // Every job in the batch is busy from the start, so its own Apply does nothing while it waits its turn.
  const allBusy = new Map(presses.busy);
  for (const job of jobs) allBusy.set(job.id, "queue");
  const noun = jobs.length === 1 ? "job" : "jobs";
  update({
    ...presses,
    busy: allBusy,
    batching: true,
    progress: { done: 1, total: jobs.length },
    failures: [],
    said: { text: `Applying to ${String(jobs.length)} ${noun}.`, turn: presses.said.turn + 1 },
  });
  const succeeded: string[] = [];
  const batchFailures: Failure[] = [];
  let at = 0;
  for (const job of jobs) {
    if (sentFor !== account) return;
    at += 1;
    update({ ...presses, progress: { done: at, total: jobs.length } });
    if (takenBackSince(job)) {
      const busy = new Map(presses.busy);
      busy.delete(job.id);
      update({ ...presses, busy });
      continue;
    }
    const outcome = await sends.queue(job.id, { signal: new AbortController().signal });
    if (sentFor !== account) return;
    const busy = new Map(presses.busy);
    busy.delete(job.id);
    const answered = outcome.ok ? new Map(presses.answered).set(job.id, outcome.value) : presses.answered;
    if (outcome.ok) {
      succeeded.push(job.id);
    } else {
      batchFailures.push({ jobId: job.id, text: failureText(job, "queue", outcome.failure === "changed") });
    }
    update({ ...presses, busy, answered });
  }
  if (sentFor !== account) return;
  const reported = openPage !== undefined;
  // Failures that arrived while the batch ran, such as a failed Take back, stay.
  const failures = reported
    ? [...presses.failures, ...batchFailures.filter((f) => !presses.failures.some((old) => old.jobId === f.jobId))]
    : presses.failures;
  const said = reported
    ? { text: batchSummary(succeeded.length, batchFailures.length), turn: presses.said.turn + 1 }
    : presses.said;
  update({ ...presses, batching: false, progress: undefined, failures, said });
  onDone?.(succeeded);
  openPage?.();
  kickFills();
}

function clearNotices(): void {
  update({ ...presses, failures: [], said: { text: "", turn: presses.said.turn } });
}

export type ApplyQueue<J extends QueueJob = QueueJob> = {
  readonly busy: Presses["busy"];
  readonly batching: boolean;
  readonly progress: Presses["progress"];
  press(job: J, move: QueueMove): void;
  pressBatch(jobs: readonly J[], onDone?: (succeededIds: readonly string[]) => void): void;
  readonly failures: Presses["failures"];
  readonly dismiss: () => void;
  readonly said: Presses["said"];
};

// The page's jobs with the answers to presses, and what its buttons can do. `reload` reads the data again: after a
// press that worked, and after one that did not, which shows whether it was saved. A press started before the page was
// left and opened again reports to the page that is open when it is answered.
export function useApplyQueue<J extends QueueJob>(
  jobs: readonly J[],
  reload: () => void,
  sends: QueueSends<J>,
  where: "list" | "page",
  onQueued?: (job: J) => void,
): { readonly jobs: readonly J[]; readonly queue: ApplyQueue<J> } {
  const { busy, batching, progress, answered, failures, said } = useSyncExternalStore(subscribe, () => presses, () => presses);
  const latest = useRef(reload);
  const latestQueued = useRef(onQueued);
  useLayoutEffect(() => {
    latest.current = reload;
    latestQueued.current = onQueued;
  });
  useEffect(() => {
    const open = (): void => { latest.current(); };
    openPage = open;
    openWhere = where;
    return () => {
      if (openPage === open) openPage = undefined;
      clearNotices();
    };
  }, [where]);
  return {
    jobs: jobs.map((job) => {
      const answer = answered.get(job.id);
      return isNewer(answer, job) ? answer : job;
    }),
    queue: {
      busy,
      batching,
      progress,
      failures,
      said,
      dismiss: clearNotices,
      press: (job, move) => {
        if (presses.busy.has(job.id)) return;
        clearNotices();
        void send(job, move, sends, (queued) => { latestQueued.current?.(queued); });
      },
      pressBatch: (batch, onDone) => {
        if (presses.batching || batch.length === 0) return;
        // A single Apply still waiting for its answer on one of these jobs finishes first.
        if (batch.some((job) => presses.busy.has(job.id))) return;
        void sendBatch(batch, sends, onDone);
      },
    },
  };
}
