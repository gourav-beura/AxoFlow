# ADR-0050: /job-dev/ redirects to the dev app on port 8446

Status: Accepted (2026-12-24)

## Context

A push to `dev` published two dashboards: a static site on invented samples at `https://cephilab.tail6bc98a.ts.net/job-dev/` ([ADR-0030](0030-axoflow-path-urls.md), [ADR-0039](0039-both-sites-react-dashboard.md)) and the real app, with accounts and the API, at `https://cephilab.tail6bc98a.ts.net:8446/` ([ADR-0041](0041-dashboard-address-and-login.md)). The user expects the `dev` build at `/job-dev/`, talking to its backend.

## Decision

- **Redirect.** Forgejo's nginx on `:443` answers `/job-dev` and every path under `/job-dev/` with a 302 to port 8446. The path and query are kept: `/job-dev/jobs/12?x=1` goes to `:8446/jobs/12?x=1`, because the app uses the same routes at its root. The path is copied as the client sent it, so encoded characters stay encoded and the target host cannot change.
- **The dev sample site is retired.** CI no longer packs or sends it, and `pack-site.mjs` and `ensure.sh` refuse `dev`. `deploy/host-setup.sh` removes the container `axoflow-dev`. Its files stay on the server, unused.
- **CI's check.** After the backend deploy, `deploy-backend` asks for `/job-dev/` and passes only on the 302 to the dev app. It does not follow it, because `tag:ci` may not reach 8446. `backend-deploy.sh` already proves which commit runs.
- **Unchanged.** The backend, port 8446, Tailscale Serve, the device rule and prod at `/jobs/`.

## Why

- The dev server holds real personal data ([ADR-0044](0044-resume-reading-and-profile.md)), so the app keeps its own port and device rule. Under `/job-dev/` it would be open to every tailnet device that reaches `:443`.
- It would also share one origin with Forgejo, GlitchTip and Umami, so a script on any of them could use the session.
- 302, not 301: browsers may keep a 301 with no end date, which would make a later change of address hard to undo.

## Consequences

- Any tailnet device gets the redirect. Only a device the 8446 rule allows can open the app; on any other the browser shows a connection error. The address bar shows `:8446`.
- An old bookmark of a sample job opens the app's answer for an unknown job.
- `/jobs/` is the only sample site.
