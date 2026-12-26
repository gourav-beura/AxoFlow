# ADR-0030: AxoFlow path URLs on the existing Tailscale address

Status: Accepted (2026-12-22)

Note: [ADR-0050](0050-job-dev-redirects-to-the-dev-app.md) replaces the dev site: `/job-dev/` now redirects to the dev app on port 8446. Prod at `/jobs/` stands.

Supersedes the URL choice in [ADR-0029](0029-github-actions-tailscale-deploy.md). The GitHub Actions and Tailscale deploy choices there still stand.

## Decision

- Dev is `https://cephilab.tail6bc98a.ts.net/job-dev/`.
- Prod is `https://cephilab.tail6bc98a.ts.net/jobs/`.
- Both paths are served by the existing Forgejo nginx on Tailscale `:443`, the same way `/git/`, `/errors/` and `/analytics` are served.
- `/job-dev` and `/jobs` redirect to the trailing-slash URLs, because the site loads assets with relative URLs.
- The earlier `:8443` and `:9443` addresses are turned off.

## Why

The user asked for path URLs like the existing host, for the AxoFlow web app. Port numbers were harder to remember, and `:443` was already the tailnet address for this server.

## Consequences

- The AxoFlow containers join the `forgejo_forgejo` Docker network so nginx can reach them by name.
- The React app has to work under those path prefixes before a deploy can publish it.
- Forgejo, GlitchTip and Umami keep their current paths and ports.
