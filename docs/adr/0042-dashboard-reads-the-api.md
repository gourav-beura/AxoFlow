# ADR-0042: The dashboard reads the API by default, and only the sample sites show samples

Status: Accepted (2026-12-23)

Note: [ADR-0047](0047-accounts.md) puts a session in front of these requests: a 401 `signed_out` answer shows the login screen.

Note: [ADR-0050](0050-job-dev-redirects-to-the-dev-app.md) retires the `/job-dev/` sample site. The sample build setting is for `/jobs/` and local use.

Note: [ADR-0059](0059-faster-job-list.md) compresses `GET /api/jobs`, and a reload of an unchanged list is answered 304 with the list the page holds.

## Context

Every dashboard build showed the invented samples in [packages/api/samples](../../packages/api/samples), so the tailnet dashboard at port 8446 showed made-up jobs next to the real API ([ADR-0041](0041-dashboard-address-and-login.md)). The `/job-dev/` and `/jobs/` sites have no API and must keep the samples ([ADR-0039](0039-both-sites-react-dashboard.md)). The board and the job page had no loading, error or refresh state, because the samples were read when the module loaded.

## Decision

- **Build setting.** `VITE_AXOFLOW_DATA=samples` shows the samples. Any other value, or no value, reads the API. `scripts/pack-site.mjs` sets the setting for both sites after the caller's environment, so a caller cannot turn it off. Nothing else sets it. The default build holds no sample job and no sample label, and a test checks that.
- **Label.** A sample build shows "Sample data" in the toolbar on every page, at every width.
- **Requests.** The dashboard sends `GET /api/jobs` and `GET /api/jobs/{id}` (the id as one encoded path segment) from the origin's root, with no login or token added. Every answer is checked against [packages/api/openapi.json](../../packages/api/openapi.json) before it is shown. A failed or refused answer never falls back to samples.
- **Refresh.** A page reloads every 30 seconds while the tab is visible, when the tab becomes visible again, and when the page opens. A hidden tab sends no timed request. A request that has not answered in 10 seconds counts as a failure. A page runs one request at a time. Leaving the page stops its timer and listener.
- **States.** Before the first answer the page shows "Loading jobs". A first-load failure shows its message with Retry, and timed reloads keep it until one succeeds. A failed refresh keeps the loaded data and shows "Couldn't refresh, last updated at <time>", until the next success removes it. Retry moves the focus to the toolbar heading, which stays in the page while the data loads. When the data replaces the loading or failure view and the focus was in that view, the focus goes to the toolbar heading. A refresh that moves the focused card keeps the focus on it, also while the window is unfocused; one that takes the card off the board moves the focus to the toolbar heading. The status line is one polite live region in the shell, so a text change after a move inside the app is announced; on a page opened by its address the first text arrives with the region, and a screen reader may not announce it. Each page reports its text to the shell.
- **Read only.** The dashboard still sends only the two GET requests and offers no pipeline action.

## Consequences

- The dashboard at port 8446 shows the real jobs, and an empty list shows empty columns, not an error.
- Polling every 30 seconds is the only live update. Live events (`GET /api/events`) are still open in the [roadmap](../roadmap.md).
- The two sample sites keep the samples in their bundles, so the samples stay in the repo for them.
- A local `npm run dev` needs the local backend. Samples locally need `VITE_AXOFLOW_DATA=samples`.

## Revisit

- When `GET /api/events` exists, replace the 30-second poll with events for the parts they cover.
- If a sample site ever gets an API, remove the setting and its label rather than add a second switch.
