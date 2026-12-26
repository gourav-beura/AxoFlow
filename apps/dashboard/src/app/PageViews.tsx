import { useEffect, useRef } from "react";
import { useLocation } from "react-router";
import { sendReport } from "../api/client.ts";
import { pageName } from "./pageName.ts";

// Counts one view when the page changes. A change of query or fragment is not a view, and neither is a job's data being
// read again; another job is.
export function PageViews() {
  const { pathname } = useLocation();
  const page = pageName(pathname);
  // Which view this is. A job's page and the pages named `other` are told apart by their address, only here: it is never
  // sent.
  const view = page === "job" || page === "other" ? pathname.replace(/\/+$/, "") : page;
  const counted = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (counted.current === view) return;
    counted.current = view;
    sendReport({ kind: "page", page });
  }, [view, page]);

  return null;
}
