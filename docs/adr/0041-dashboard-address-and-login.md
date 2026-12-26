# ADR-0041: The dashboard and its API share one tailnet address, limited to one login

Status: Accepted (2026-12-23)

Note: [ADR-0047](0047-accounts.md) replaces the one-login rule: any Tailscale user passes this check, an account and a session decide who is asking, and `AXOFLOW_DASHBOARD_LOGIN` only says who may create the first account. The address, the `Host` check and the device rule stand.

Note: [ADR-0051](0051-job-ingest.md) adds the pull's state to `GET /api/jobs`, and each account reads its own jobs.

## Context

The dashboard is a static site on the two sites (`/job-dev/` and `/jobs/`), which are reachable only on the tailnet, and it shows samples. To show the real job list, the backend has to serve the built dashboard and a read-only API. Those pages carry no login, so the API cannot sit on those sites, which anyone on the tailnet can open. The tools server stays on its own port (8444) for Hermes, with its token.

## Decision

- **Address.** Dev uses Tailscale Serve (not Funnel) on HTTPS port 8446 of the tailnet name, forwarding to the backend's dashboard listener on `127.0.0.1:8131`. Prod reserves 8447 and the listener port 8132. The tools listener and its token are unchanged.
- **Routes.** `GET /api/jobs` and `GET /api/jobs/{id}` return the contract's JSON. Every other GET or HEAD path under `/api` gets a JSON 404, and another method on a path gets a 405 with an empty body. Other paths serve the built dashboard from `AXOFLOW_DASHBOARD_FILES`. Only GET and HEAD are answered.
- **Login.** Tailscale Serve sets `Tailscale-User-Login`. Each request must carry exactly one such header, and it must equal `AXOFLOW_DASHBOARD_LOGIN` (ASCII case ignored). Anything else gets 403 with a body that names nothing. The login is stored in `backend.env` (mode 600) and is never printed, put in a command argument or logged. The setup script asks for it on standard input.
- **Host.** Each request must carry exactly one `Host` header, naming loopback or an entry in `AXOFLOW_DASHBOARD_HOSTS`. Other names get 403.
- **Network rule.** The Tailscale policy lets only the chosen devices reach TCP 8446 on `tag:axolab`. 8446 is taken out of the wide rule that covers the other ports, since rules only add access, and a `tests` entry denies it to the other person's laptop and `tag:ci`. The user changes the policy by hand ([deploy](../deploy.md)).
- **No sign-in in the browser.** The dashboard sends no login. The access is decided by Tailscale before the request reaches the backend.

## Accepted risks in dev

The check trusts Tailscale Serve to set `Tailscale-User-Login` and to remove any copy a client sent. Two risks follow, and are accepted for dev, which holds test data only:

- An unlocked device of the user's gets in: Serve sets the login from the device, and nothing else is asked.
- Any program on cephi-server can connect to the loopback listener and write the login header itself. The listener binds loopback only, which keeps other machines out and not local programs.

Both are revisited before prod holds real applications.

## Revisit before prod or before any write route

- Both accepted risks above.
- Writes must be JSON only, as the contract says, and must check the `Origin` header against the dashboard's own origin, so a page on another site cannot make the browser send a write.
- Reconsider the single login if more than one person needs the board.
- The first write routes came with [ADR-0044](0044-resume-reading-and-profile.md), which checks the `Origin` and accepts both risks for dev with real personal data.
