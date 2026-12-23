import { createContext, useContext, useEffect } from "react";

// The toolbar heading belongs to the shell, but the job's name is known only once the page has its data. The page
// reports it here, and the shell shows it only while the route is still that page.
export const JobHeadingContext = createContext<
  (heading: string | undefined) => void
>(() => undefined);

export function useReportJobHeading(heading: string | undefined): void {
  const report = useContext(JobHeadingContext);
  useEffect(() => {
    report(heading);
    return () => { report(undefined); };
  }, [heading, report]);
}
