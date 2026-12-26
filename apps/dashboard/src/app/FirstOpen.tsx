import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";
import { getProfile } from "../api/client.ts";
import { SAMPLE_DATA } from "../api/config.ts";

// Opens the portal on the upload step while there is no saved profile. It is mounted once, so it asks once per page
// load, and only for a page that was opened at "/" (or the old "/home", which goes there). A failed request leaves Home
// where it is.
export function FirstOpen() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const openedAt = useRef(pathname);
  const current = useRef(pathname);
  const go = useRef(navigate);

  useEffect(() => {
    current.current = pathname;
    go.current = navigate;
  });

  useEffect(() => {
    if (SAMPLE_DATA || !["/", "/home"].includes(openedAt.current)) return undefined;
    const controller = new AbortController();
    void getProfile({ signal: controller.signal }).then((outcome) => {
      // Someone who has already gone elsewhere is left there.
      if (controller.signal.aborted || current.current !== "/") return;
      if (outcome.ok && outcome.value.profile === null) void go.current("/profile", { replace: true });
    });
    return () => { controller.abort(); };
  }, []);

  return null;
}
