import type { Writing } from "./jobStatus.ts";
import { createContext, useContext, useEffect } from "react";

// What the toolbar shows for a job. The toolbar belongs to the shell, but these are known only once the page has its
// data. The page reports them here, and the shell shows them only while the route is still that page.
export type JobReport = {
  readonly heading: string;
  readonly stage: string;
  readonly applyQueue: string;
  readonly writing: Writing | null;
  readonly outcome: string | null;
  readonly activity: string | null;
  readonly paused: boolean;
  readonly guided: boolean;
  // Known only once the posting has loaded.
  readonly postingUrl?: string;
};

export const JobHeadingContext = createContext<(job: JobReport | undefined) => void>(() => undefined);

export function useReportJobHeading(job: JobReport | undefined): void {
  const report = useContext(JobHeadingContext);
  // A string of the fields, so a refresh that changes nothing reports nothing.
  const key = job === undefined ? undefined : JSON.stringify(job);
  useEffect(() => {
    report(key === undefined ? undefined : (JSON.parse(key) as JobReport));
    return () => { report(undefined); };
  }, [key, report]);
}
