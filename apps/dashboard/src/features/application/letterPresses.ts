// The presses on the job page's letter: approve, ask again, write it, take back (docs/adr/0061-writer-and-reviewer.md).
import { useRef, useState } from "react";
import { approveJob, queueJob, sendBackJob, takeBackJob, type SaveOutcome } from "../../api/client.ts";
import type { Job } from "../../api/types.ts";

export type Press = "approve" | "ask-again" | "write-again" | "write" | "take-back";

export type Done = {
  readonly press: Press;
  // The job as the server answered with it, when it could show it.
  readonly job: Job | undefined;
  // Goes up with each press that worked, so the same words are shown again.
  readonly turn: number;
};

export type LetterPresses = {
  // True from the first press on. The page then keeps the letter section, which says what came of the press.
  readonly tried: boolean;
  readonly sending: Press | undefined;
  readonly done: Done | undefined;
  // What went wrong with the last press, until it is dismissed or the next one.
  readonly failure: string | undefined;
  readonly dismiss: () => void;
  readonly approve: (version: number) => void;
  readonly askAgain: (comment: string) => void;
  // Asks again from the note on an older letter, with no comment.
  readonly writeAgain: () => void;
  readonly write: () => void;
  readonly takeBack: () => void;
};

export const CHANGED_LETTER = "This letter changed. Read the new one before you approve.";

type Answer = { readonly job: Job | undefined } | { readonly failure: string };

const FAILED: { readonly [press in Press]: string } = {
  approve: "Couldn't approve the letter. Try again.",
  "ask-again": "Couldn't ask again. Try again.",
  "write-again": "Couldn't ask again. Try again.",
  write: "Couldn't start the letter. Try again.",
  "take-back": "Couldn't take the job back. Try again.",
};

function answerOf(press: Press, outcome: SaveOutcome<Job>): Answer {
  if (outcome.ok) return { job: outcome.value };
  if (outcome.failure === "changed") return { failure: "This job has changed. The page was updated." };
  return { failure: outcome.failure === "invalid" ? outcome.message : FAILED[press] };
}

// `reload` reads the page again: after a press that worked, and after one that did not, which shows where the job is.
export function useLetterPresses(jobId: string, reload: () => void): LetterPresses {
  const [sending, setSending] = useState<Press>();
  const [done, setDone] = useState<Done>();
  const [failure, setFailure] = useState<string>();
  const [tried, setTried] = useState(false);
  // Held in a ref too: a second press can arrive before the page renders the first.
  const busy = useRef(false);

  const send = (press: Press, ask: (signal: AbortSignal) => Promise<Answer>): void => {
    if (busy.current) return;
    busy.current = true;
    setTried(true);
    setSending(press);
    setFailure(undefined);
    void ask(new AbortController().signal).then((answer) => {
      busy.current = false;
      setSending(undefined);
      if (!("failure" in answer)) setDone((last) => ({ press, job: answer.job, turn: (last?.turn ?? 0) + 1 }));
      else setFailure(answer.failure);
      reload();
    });
  };

  return {
    tried,
    sending,
    done,
    failure,
    dismiss: () => { setFailure(undefined); },
    approve: (version) => {
      send("approve", async (signal) => {
        const outcome = await approveJob(jobId, version, { signal });
        const result = outcome.ok ? outcome.value.results[0] : undefined;
        if (result === undefined) return { failure: FAILED.approve };
        if (result.result === "approved") return { job: result.job };
        return { failure: result.error.code === "brief_changed" ? CHANGED_LETTER : result.error.message };
      });
    },
    askAgain: (comment) => {
      send("ask-again", async (signal) => answerOf("ask-again", await sendBackJob(jobId, comment, { signal })));
    },
    writeAgain: () => {
      send("write-again", async (signal) => answerOf("write-again", await sendBackJob(jobId, "", { signal })));
    },
    write: () => {
      send("write", async (signal) => answerOf("write", await queueJob(jobId, { signal })));
    },
    takeBack: () => {
      send("take-back", async (signal) => answerOf("take-back", await takeBackJob(jobId, { signal })));
    },
  };
}
