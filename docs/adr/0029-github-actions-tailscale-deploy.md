# ADR-0029: GitHub Actions, two environments, Tailscale URLs

Status: Superseded by [ADR-0030](0030-axoflow-path-urls.md) (2026-12-22)

## Decision

- Pull requests run `npm run check` on GitHub-hosted runners.
- A merge to `dev` deploys the dev site. A merge to `main` deploys the prod site.
- Both sites run on cephi-server and are reached only through Tailscale.
- Dev is `https://cephilab.tail6bc98a.ts.net:8443`. Prod is `https://cephilab.tail6bc98a.ts.net:9443`.
- The deployed site is the dashboard design prototype. The React app is in the repo, and this deploy still packs the prototype.
- Deploy jobs use a GitHub-hosted runner that joins the tailnet for that job only. The public repository does not use a self-hosted runner.

## Why

The user chose GitHub-hosted runners, a `dev` branch and `main`, separate HTTPS ports, and the prototype as the first site. Port 443 on cephi-server already serves Forgejo, so AxoFlow needs its own ports. The dashboard must stay off the public internet.

## Consequences

- GitHub deploys follow `dev` and `main`. Jobs land on `dev` through a pull request ([ADR-0035](0035-pull-requests-into-dev.md)).
- Prod stays on the placeholder page until the rewrite is merged to `main`. GitHub `main` still holds the earlier app.
- The deploy job needs Tailscale and SSH secrets, and a tailnet rule that lets `tag:ci` reach cephi-server on TCP 22 and TCP 443. Port 22 publishes the site. Port 443 is the job's HTTPS check of the tailnet URL.
- cephi-server has Docker. The site containers bind to localhost, and Tailscale Serve publishes the HTTPS ports.
