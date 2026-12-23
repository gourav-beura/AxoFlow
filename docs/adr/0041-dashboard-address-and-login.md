# ADR-0041: The dashboard and its API share one tailnet address, limited to one login

Status: Accepted (2026-12-23)

## Context

The dashboard is a static site on the two public sites (`/job-dev/` and `/jobs/`), and it shows samples. To show the real job list, the backend has to serve the built dashboard and a read-only API. Those pages carry no login, so the API cannot sit on the public sites. The tools server stays on its own port (8444) for Hermes, with its token.

## Decision

- **Address.** Dev uses Tailscale Serve (not Funnel) on HTTPS port 8446 of the tailnet name, forwarding to the backend's dashboard listener on `127.0.0.1:8131`. Prod reserves 8447 and 9131. The tools listener and its token are unchanged.
- **Routes.** `GET /api/jobs` and `GET /api/jobs/{id}` return the contract's JSON. Every other path under `/api` gets a JSON 404 or 405. Other paths serve the built dashboard from `AXOFLOW_DASHBOARD_FILES`. Only GET and HEAD are answered.
- **Login.** Tailscale Serve sets `Tailscale-User-Login`. Each request must carry exactly one such header, and it must equal `AXOFLOW_DASHBOARD_LOGIN` (ASCII case ignored). Anything else gets 403 with a body that names nothing. The login is stored in `backend.env` (mode 600) and is never printed, put in a command argument or logged. The setup script asks for it on standard input.
- **Host.** Each request must carry exactly one `Host` header, naming loopback or an entry in `AXOFLOW_DASHBOARD_HOSTS`. Other names get 403.
- **No sign-in in the browser.** The dashboard sends no login. The access is decided by Tailscale before the request reaches the backend.

## Accepted risks in dev

- The header check trusts Tailscale Serve to set `Tailscale-User-Login` and to strip any copy sent by a client. Any other path to the listener would let a caller choose the header. The listener binds loopback only, and Serve is the only forward.
- The API is read-only and has no write route yet. Its answers include job data; the single login is the only guard.

## Revisit before prod or before any write route

- Writes must be JSON only, and must check the `Origin` header against the dashboard's own origin, so a page on another site cannot make the browser send a write.
- Reconsider the single login if more than one person needs the board.
