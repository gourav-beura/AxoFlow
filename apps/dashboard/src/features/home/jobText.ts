import { localDay, platformName, shownPlace } from "../../components/homeFilter.ts";
import { shortDate, startsWithRemote } from "../../components/JobCard.tsx";

type Shown = {
  readonly company: string | null;
  readonly title: string | null;
  readonly platform: string;
  readonly location: string | null;
  readonly remote: boolean | null;
  readonly foundAt: string;
};

// What a card and a row say about a job, from real data only.
export function jobText(job: Shown, wanted: string) {
  const platform = platformName(job.platform);
  const at = shownPlace(job.location, wanted);
  return {
    platform,
    name: job.company ?? platform,
    title: job.title ?? `${platform} posting`,
    place:
      at === undefined ? "Location not stated" : at.more > 0 ? `${at.place} +${String(at.more)} more` : at.place,
    // A place that starts with the word says it already.
    remote: job.remote === true && !startsWithRemote(at?.place ?? ""),
    // "today" or "Dec 24", by the reader's own calendar day.
    found: localDay(job.foundAt) === localDay(Date.now()) ? "today" : shortDate(job.foundAt),
  };
}
