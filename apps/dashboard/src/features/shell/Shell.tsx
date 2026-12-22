import { NavLink, Outlet, useLocation } from "react-router";
import { jobsPath, NAV, pageTitle } from "./nav.ts";

function navClass(active: boolean): string {
  return active ? "nav on" : "nav";
}

export function Shell() {
  const { pathname } = useLocation();
  const title = pageTitle(pathname);
  return (
    <div id="app">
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
              to={item.to}
              end={jobs}
              className={({ isActive }) => navClass(jobs ? jobsPath(pathname) : isActive)}
            >
              {item.label}
            </NavLink>
          );
        })}
      </nav>
      <div id="main">
        <header id="toolbar">
          <span className="ttl">{title}</span>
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
            <NavLink key={item.to} to={item.to} end={jobs} className={on ? "on" : ""} aria-label={item.label}>
              <span>{item.label}</span>
            </NavLink>
          );
        })}
      </nav>
    </div>
  );
}
