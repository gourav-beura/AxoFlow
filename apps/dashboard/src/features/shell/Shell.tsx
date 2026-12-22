import { useEffect, useRef } from "react";
import { NavLink, Outlet, useLocation } from "react-router";
import { loadDashboard } from "../../api/load.ts";
import { jobsHref } from "../../components/hiddenFilter.ts";
import { jobHeading } from "../../components/jobHeading.ts";
import { documentTitle, jobsPath, NAV, pageTitle } from "./nav.ts";
import { prefersReducedMotion } from "./reducedMotion.ts";

function navClass(active: boolean): string {
  return active ? "nav on" : "nav";
}

function jobForPath(pathname: string) {
  const match = /^\/jobs\/([^/]+)$/.exec(pathname);
  const id = match?.[1];
  if (id === undefined) return undefined;
  return loadDashboard().jobs.find((item) => item.id === id);
}

export function Shell() {
  const { pathname, search } = useLocation();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const job = jobForPath(pathname);
  const heading = job !== undefined ? jobHeading(job) : undefined;
  const title = pageTitle(pathname, heading);
  const jobsTo = jobsHref(search);
  const reducedMotion = prefersReducedMotion();

  useEffect(() => {
    document.title = documentTitle(pathname, heading);
    headingRef.current?.focus();
  }, [pathname, heading]);

  return (
    <div id="app" {...(reducedMotion ? { "data-reduced-motion": "reduce" } : {})}>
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
              className={({ isActive }) => navClass(jobs ? jobsPath(pathname) : isActive)}
              {...(jobs ? { "aria-current": jobsPath(pathname) ? "page" : undefined } : {})}
            >
              {item.label}
            </NavLink>
          );
        })}
      </nav>
      <div id="main">
        <header id="toolbar">
          <h1 id="view-heading" className="ttl" tabIndex={-1} ref={headingRef}>
            {title}
          </h1>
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
              {...(jobs ? { "aria-current": jobsPath(pathname) ? "page" : undefined } : {})}
            >
              <span>{item.label}</span>
            </NavLink>
          );
        })}
      </nav>
    </div>
  );
}
