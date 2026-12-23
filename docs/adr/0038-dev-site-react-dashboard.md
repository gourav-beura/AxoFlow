# ADR-0038: Dev site serves the React dashboard; prod stays on the prototype

Status: Superseded by [ADR-0039](0039-both-sites-react-dashboard.md) (2026-12-22)

## Decision

- The Tailscale dev site at `/job-dev/` publishes the Vite production build of `apps/dashboard`, still on the API samples.
- The prod site at `/jobs/` still publishes `apps/dashboard/design/prototype`.
- `packSite` stamps `release.json` with `site: "dashboard"` for `dev` and `site: "prototype"` for `prod`.
- The React production build uses Vite `base` `/job-dev/` and React Router `basename` from `import.meta.env.BASE_URL`, so script, stylesheet, favicon and CSS image URLs, and client routes, work when the browser path is `/job-dev/` and Forgejo nginx strips that prefix.
- Local `npm run dev --workspace @axoflow/dashboard` stays at `/`.

The path URLs themselves stay as [ADR-0030](0030-axoflow-path-urls.md).

## Why

The Jobs board and job page already exist in the React app. Publishing that app on the tailnet dev site lets it run under the real `/job-dev/` prefix without changing prod, Tailscale Serve, or adding a live API.

## Consequences

- The GitHub deploy job installs npm dependencies so a `dev` pack can run the dashboard production build. A `main` deploy still packs the prototype.
- Prod stays on the prototype until a later job publishes the React app there.
- `release.json` remains the deploy health check. Its `site` field now names which tree was packed.
