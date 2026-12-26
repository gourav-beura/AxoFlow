# ADR-0039: Both Tailscale sites serve the React dashboard

Status: Accepted (2026-12-22)

Note: [ADR-0050](0050-job-dev-redirects-to-the-dev-app.md) retires the `dev` sample site. Only the `prod` site at `/jobs/` publishes the React build on samples.

## Decision

- The Tailscale `dev` site at `/job-dev/` and the `prod` site at `/jobs/` both publish the Vite production build of `apps/dashboard`, still on the API samples.
- `packSite` stamps `release.json` with `site: "dashboard"` for both environments.
- Vite `base` and React Router `basename` follow each environment path: `/job-dev/` on `dev`, `/jobs/` on `prod`. Script, stylesheet, favicon and CSS image URLs, and client routes, match the browser path after Forgejo nginx strips that prefix.
- Local `npm run dev --workspace @axoflow/dashboard` stays at `/`.
- `apps/dashboard/design/prototype` stays in the repo as design reference. It is not packed for either site.

The path URLs themselves stay as [ADR-0030](0030-axoflow-path-urls.md). This supersedes [ADR-0038](0038-dev-site-react-dashboard.md).

## Why

The Jobs board and job page already exist in the React app and already run on the tailnet `dev` site. Publishing the same sample-data app on `/jobs/` lets prod match that board without a live API, without changing Tailscale Serve, and without redesigning the screens.

## Consequences

- A `main` deploy packs the React dashboard with Vite `base` `/jobs/`. After nginx strips `/jobs/`, the prod container still serves files from `/`, and the browser still requests `/jobs/assets/...`.
- Because the site prefix is `/jobs/` and the job route is `/jobs/:id`, a prod job page is `/jobs/jobs/:id`. Local `/jobs/:id` is still a job page; prod `/jobs/` is the Jobs board.
- `release.json` remains the deploy health check. Its `site` field is `"dashboard"` for both environments.
