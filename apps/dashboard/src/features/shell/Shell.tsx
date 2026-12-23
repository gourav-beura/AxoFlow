import { useCallback, useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router";
import { SAMPLE_DATA } from "../../api/config.ts";
import { Chip } from "../../components/Chip.tsx";
import { jobsHref } from "../../components/hiddenFilter.ts";
import { JobHeadingContext } from "../../components/JobHeadingContext.tsx";
import { documentTitle, jobsPath, NAV, pageTitle } from "./nav.ts";
import { prefersReducedMotion } from "./reducedMotion.ts";

function navClass(active: boolean): string {
  return active ? "nav on" : "nav";
}

export function Shell() {
  const { pathname, search } = useLocation();
  const headingRef = useRef<HTMLHeadingElement>(null);
  // The job's name, as the page reported it. It counts only for the route it was reported on.
  const [reported, setReported] = useState<
    { readonly path: string; readonly heading: string } | undefined
  >(undefined);
  const heading = reported?.path === pathname ? reported.heading : undefined;
  const reportHeading = useCallback(
    (next: string | undefined) => { setReported(
        next === undefined ? undefined : { path: pathname, heading: next },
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
      <div
        id="app"
        {...(reducedMotion ? { "data-reduced-motion": "reduce" } : {})}
      >
        <nav id="side" aria-label="Main">
          <div className="brand">
            <span className="mark" aria-hidden="true" />
            AxoFlow
          </div>
          {NAV.map((item) => {
            const jobs = item.to === "/";
            return (
              <NavLink
                key={item.to}
                to={jobs ? jobsTo : item.to}
                end={jobs}
                className={({ isActive }) =>
                  navClass(jobs ? jobsPath(pathname) : isActive)
                }
                {...(jobs
                  ? { "aria-current": jobsPath(pathname) ? "page" : undefined }
                  : {})}
              >
                {item.label}
              </NavLink>
            );
          })}
        </nav>
        <div id="main">
          <header id="toolbar">
            <h1
              id="view-heading"
              className="ttl"
              tabIndex={-1}
              ref={headingRef}
            >
              {title}
            </h1>
            {SAMPLE_DATA ? <Chip label="Sample data" tone="orange" /> : null}
          </header>
          <main id="content" className="route">
            <Outlet />
          </main>
        </div>
        <nav id="tabbar" aria-label="Main">
          {NAV.map((item) => {
            const jobs = item.to === "/";
            const on = jobs ? jobsPath(pathname) : pathname === item.to;
            return (
              <NavLink
                key={item.to}
                to={jobs ? jobsTo : item.to}
                end={jobs}
                className={on ? "on" : ""}
                aria-label={item.label}
                {...(jobs
                  ? { "aria-current": jobsPath(pathname) ? "page" : undefined }
                  : {})}
              >
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>
      </div>
    </JobHeadingContext.Provider>
  );
}
