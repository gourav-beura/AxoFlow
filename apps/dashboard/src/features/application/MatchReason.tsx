import type { Job } from "../../api/load.ts";
import { percent, reasons } from "../../components/matchText.ts";

// What the section says, or nothing when there is nothing true to say.
function sentences(job: Job, hasDescription: boolean): readonly string[] {
  if (job.match !== null && job.score !== null) {
    return [
      `Scored ${String(percent(job.score))}%.`,
      ...reasons(job.match),
      ...(job.match.stale ? ["This score is older: your profile, answers or the posting changed since."] : []),
    ];
  }
  if (job.scoreState === "waiting") return ["Waiting to be scored."];
  if (job.scoreState === "failed") return ["This job couldn't be scored."];
  return hasDescription ? [] : ["There is no description to score."];
}

export function MatchReason({ job, hasDescription }: { readonly job: Job; readonly hasDescription: boolean }) {
  const said = sentences(job, hasDescription);
  if (said.length === 0) return null;
  return (
    <div className="why">
      <h2 className="h">Why this match</h2>
      {said.map((sentence) => <p key={sentence}>{sentence}</p>)}
    </div>
  );
}
