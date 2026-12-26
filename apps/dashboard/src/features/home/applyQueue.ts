// The presses of Apply and Take back, and the newer of two answers about a job (docs/adr/0060-apply-queue.md). What a
// press sends is held here, outside the page, so a press still counts when Home is left and opened again. A list
// request that began before a press answers with what was true then; the job's `updatedAt` tells which is newer.
import { useState, useSyncExternalStore } from "react";
import { queueJob, takeBackJob } from "../../api/client.ts";
import type { Job } from "../../api/types.ts";
import { platformName } from "../../components/homeFilter.ts";

export type QueueMove = "queue" | "take-back";

type Presses = {
  // The jobs whose press has no answer yet.
  readonly busy: ReadonlyMap<string, QueueMove>;
  // The job as the server last answered a press with it.
  readonly answered: ReadonlyMap<string, Job>;
};

const NONE: Presses = { busy: new Map(), answered: new Map() };
let presses = NONE;
const listeners = new Set<() => void>();

function update(next: Presses): void {
  presses = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// The tests call it so that each one starts with no press.
export function forgetPresses(): void {
  update(NONE);
}

// The answer to a press, while it is newer than what the list says.
function newer(listed: Job, answered: Job | undefined): Job {
  return answered !== undefined && Date.parse(answered.updatedAt) > Date.parse(listed.updatedAt) ? answered : listed;
}

type Result = "done" | "changed" | "failed";

async function send(id: string, move: QueueMove): Promise<Result> {
  update({ ...presses, busy: new Map(presses.busy).set(id, move) });
  const request = move === "queue" ? queueJob : takeBackJob;
  const outcome = await request(id, { signal: new AbortController().signal });
  const busy = new Map(presses.busy);
  busy.delete(id);
  update({ busy, answered: outcome.ok ? new Map(presses.answered).set(id, outcome.value) : presses.answered });
  if (outcome.ok) return "done";
  return outcome.failure === "changed" ? "changed" : "failed";
}

function failureText(job: Job, move: QueueMove, result: "changed" | "failed"): string {
  const company = job.company ?? platformName(job.platform);
  if (result === "changed") return `${company}'s job has changed. The list was updated.`;
  return move === "queue" ? `Couldn't queue ${company}. Try again.` : `Couldn't take back ${company}. Try again.`;
}

export type ApplyQueue = {
  readonly busy: ReadonlyMap<string, QueueMove>;
  readonly press: (job: Job, move: QueueMove) => void;
  // A press that failed, until it is dismissed or the next press.
  readonly failure: { readonly jobId: string; readonly text: string } | undefined;
  readonly dismiss: () => void;
  // What a screen reader is told after a job was queued.
  readonly said: string;
};

// The list's jobs with the answers to presses, and what the cards can do. `reload` reads the list again: after a press
// that worked, and after one that did not, which shows whether it was saved.
export function useApplyQueue(
  jobs: readonly Job[],
  reload: () => void,
): { readonly jobs: readonly Job[]; readonly queue: ApplyQueue } {
  const { busy, answered } = useSyncExternalStore(subscribe, () => presses, () => presses);
  const [failure, setFailure] = useState<ApplyQueue["failure"]>(undefined);
  const [said, setSaid] = useState("");
  return {
    jobs: jobs.map((job) => newer(job, answered.get(job.id))),
    queue: {
      busy,
      failure,
      said,
      dismiss: () => { setFailure(undefined); },
      press: (job, move) => {
        if (presses.busy.has(job.id)) return;
        setFailure(undefined);
        setSaid("");
        void send(job.id, move).then((result) => {
          if (result !== "done") setFailure({ jobId: job.id, text: failureText(job, move, result) });
          else if (move === "queue") setSaid("Queued. Nothing is being applied yet.");
          reload();
        });
      },
    },
  };
}
