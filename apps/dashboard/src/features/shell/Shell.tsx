import { useCallback, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router";
import { Axolotl } from "../../components/Axolotl.tsx";
import { jobsHref } from "../../components/hiddenFilter.ts";
import { Icon } from "../../components/Icon.tsx";
import { JobHeadingContext, type JobReport } from "../../components/JobHeadingContext.tsx";
import { PageStatusContext, StatusLine } from "../../components/LoadStatus.tsx";
import { MoodContext, moodOf, type Mood } from "../../components/MoodContext.tsx";
import { documentTitle, jobsPath, NAV_GROUPS, pageTitle, TABS } from "./nav.ts";
import { prefersReducedMotion } from "./reducedMotion.ts";
import { Toolbar } from "./Toolbar.tsx";

function navClass(active: boolean): string {
  return active ? "nav on" : "nav";
}

export function Shell() {
  const { pathname, search } = useLocation();
  const headingRef = useRef<HTMLHeadingElement>(null);
  // The job, as the page reported it. It counts only for the route it was reported on.
  const [reported, setReported] = useState<
    { readonly path: string; readonly job: JobReport } | undefined
  >(undefined);
  const job = reported?.path === pathname ? reported.job : undefined;
  const heading = job?.heading;
  const reportHeading = useCallback(
    (next: JobReport | undefined) => { setReported(
        next === undefined ? undefined : { path: pathname, job: next },
      ); },
    [pathname],
  );
  // What the pages say is happening, one entry for each thing.
  const [moods, setMoods] = useState<ReadonlyMap<string, Mood>>(new Map());
  const reportMood = useCallback((source: string, mood: Mood | undefined) => {
    setMoods((now) => {
      const next = new Map(now);
      if (mood === undefined) next.delete(source);
      else next.set(source, mood);
      return next;
    });
  }, []);
  // The page's status text, as the page reported it. It counts only for the route it was reported on.
  const [reportedStatus, setReportedStatus] = useState<
    { readonly path: string; readonly text: string } | undefined
  >(undefined);
  const statusText = reportedStatus?.path === pathname ? reportedStatus.text : undefined;
  const reportStatus = useCallback(
    (next: string | undefined) => { setReportedStatus(
        next === undefined ? undefined : { path: pathname, text: next },
      ); },
    [pathname],
  );
  const title = pageTitle(pathname, heading);
  const jobsTo = jobsHref(search);
  const reducedMotion = prefersReducedMotion();

  useEffect(() => {
    document.title = documentTitle(pathname, heading);
  }, [pathname, heading]);

  // Focus moves when the route changes, not when data arrives or a job's name changes.
  useEffect(() => {
    headingRef.current?.focus();
  }, [pathname]);

  return (
    <JobHeadingContext.Provider value={reportHeading}>
      <PageStatusContext.Provider value={reportStatus}>
      <MoodContext.Provider value={reportMood}>
      <div
        id="app"
        {...(reducedMotion ? { "data-reduced-motion": "reduce" } : {})}
      >
        <nav id="side" aria-label="Main">
          <div className="brand">
            <Axolotl state={moodOf(moods.values())} size={44} />
            AxoFlow
          </div>
          {NAV_GROUPS.map((group) => (
            <div key={group.title} className="navg">
              <div className="navh">{group.title}</div>
              {group.items.map((item) => {
                const inside = (
                  <>
                    <Icon name={item.icon} />
                    <span>{item.label}</span>
                  </>
                );
                // Jobs is also current on a job page, which a NavLink to "/" never marks.
                return item.to === "/" ? (
                  <Link
                    key={item.to}
                    to={jobsTo}
                    className={navClass(jobsPath(pathname))}
                    aria-current={jobsPath(pathname) ? "page" : undefined}
                  >
                    {inside}
                  </Link>
                ) : (
                  <NavLink key={item.to} to={item.to} className={({ isActive }) => navClass(isActive)}>
                    {inside}
                  </NavLink>
                );
              })}
            </div>
          ))}
        </nav>
        <div id="main">
          <Toolbar title={title} headingRef={headingRef} job={job} />
          <main id="content" className="route">
            <StatusLine text={statusText} />
            <Outlet />
          </main>
        </div>
        <nav id="tabbar" aria-label="Main">
          {TABS.map((item) => {
            const jobs = item.to === "/";
            const on = jobs ? jobsPath(pathname) : pathname === item.to;
            return (
              <Link
                key={item.to}
                to={jobs ? jobsTo : item.to}
                className={on ? "on" : ""}
                aria-label={item.label}
                aria-current={on ? "page" : undefined}
              >
                <Icon name={item.icon} size={22} />
                <span>{item.short}</span>
              </Link>
            );
          })}
        </nav>
      </div>
      </MoodContext.Provider>
      </PageStatusContext.Provider>
    </JobHeadingContext.Provider>
  );
}
