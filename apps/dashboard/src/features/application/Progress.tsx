import type { Brief, JobWriting } from "../../api/types.ts";
import { Icon } from "../../components/Icon.tsx";

const STEPS = ["You pressed Apply", "Letter written", "Fact check", "Reviewer", "You approved"] as const;

// How many steps are done, and what the current one says. `now` is false while nothing works on the next step.
function reached(writing: JobWriting, brief: Brief | null): { readonly done: number; readonly now: boolean; readonly note: string } {
  const waiting = writing.blocked === null ? "" : "Waiting";
  switch (writing.state) {
    case "queued_before":
      return { done: 1, now: false, note: "" };
    case "writing":
      return { done: 1, now: true, note: waiting };
    case "fact_check":
      return { done: 2, now: true, note: waiting };
    case "reviewing":
      return { done: 3, now: true, note: "" };
    case "waiting_approval":
      return { done: 4, now: true, note: "Waiting for you" };
    case "approved":
      return { done: STEPS.length, now: false, note: "" };
    case "needs_you": {
      const check = brief?.factCheck;
      if (brief === null || brief.letter === undefined) return { done: 1, now: true, note: "Needs you" };
      return { done: check?.passed === true ? 3 : 2, now: true, note: "Needs you" };
    }
  }
}

export function Progress({ writing, brief }: { readonly writing: JobWriting; readonly brief: Brief | null }) {
  const { done, now, note } = reached(writing, brief);
  return (
    <section className="card cardp">
      <h2 className="h">Progress</h2>
      <ol className="steps">
        {STEPS.map((step, index) => {
          const state = index < done ? "done" : index === done && now ? "now" : "todo";
          return (
            <li key={step} className={state} aria-current={state === "now" ? "step" : undefined}>
              <span className={`si ${state}`} aria-hidden="true">
                {state === "done" ? <Icon name="check" size={12} stroke={2.6} /> : null}
                {state === "now" ? <i /> : null}
              </span>
              <span>
                {step}
                <span className="sr">{state === "done" ? ", done" : state === "now" ? ", current" : ", not yet"}</span>
                {state === "now" && note !== "" ? <span className="small step-note">{note}</span> : null}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
