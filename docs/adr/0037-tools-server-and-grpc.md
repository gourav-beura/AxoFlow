# ADR-0037: Tools server, MCP over HTTP, and where gRPC is used

Status: Accepted (2026-12-22)

## Context

[ADR-0025](0025-two-hosts-grpc-nginx.md) put gRPC between the backend services, and left open which connections use it. Hermes reaches its tools through MCP, and the dashboard uses JSON over HTTP ([ADR-0026](0026-dashboard-api.md)). The tools server is the first backend program, so the question is now concrete.

## Decision

- **The tools server is one program, `apps/backend` (crate `axoflow-backend`, layer `app`).** It serves the MCP endpoint at `/mcp` with the streamable HTTP transport, using the official Rust SDK `rmcp` 3.17 (Apache-2.0), on `axum` 0.8. The endpoint offers exactly two tools, `board` and `step`. Nothing else is exposed: no tool approves, submits, pauses or changes the cap.
- **Access.** The server listens on loopback only (`AXOFLOW_TOOLS_ADDR`, default `127.0.0.1:8787`). Every request needs `Authorization: Bearer <token>`, and the token (at least 32 characters) is compared in constant time (`subtle`). `serve` refuses to start when a setting is missing or invalid, and names it without printing its value.
- **Stations.** `AXOFLOW_STATIONS` must be `stand-in` in this build. The stand-ins (`stand-in-scout`, `stand-in-writer`, `stand-in-reviewer`) answer the same way every time, so the prepare loop runs end to end with no AI provider. Their work is recorded under those names. A real station replaces one without changing the runner.
- **Connections.**

  | Connection | Protocol | Why |
  |---|---|---|
  | Hermes to the tools server | MCP over HTTP | Hermes speaks MCP |
  | Dashboard to the backend | JSON over HTTP | Already decided in [ADR-0026](0026-dashboard-api.md) |
  | Apply worker (ZBook) to the backend | gRPC, with the worker job | It crosses two machines and two languages, so a shared typed contract is worth it |
  | Between backend services | gRPC, once there is a second backend service | Today the tools server, and later the dashboard API and station adapter, are one program |

  So this job adds no gRPC. The load balancer has nothing to balance while there is one backend program, so the balancing question waits for the second service.
- **Dependencies.** `rmcp` (defaults off; `server`, `macros`, `transport-streamable-http-server`), `axum` (defaults off; `http1`, `tokio`) and `subtle`, in `apps/backend` only. The core gets none. Tests add `ureq` and `sqlx`. About 40 packages join `Cargo.lock`, and `npm run advisories` passes on them.
- **Stateless transport.** Each request is answered on its own, with a JSON body. Hermes needs no session.
- **Timeouts.** A station may run 4 minutes. Hermes' default MCP timeout is 300 seconds ([ADR-0036](0036-job-leases.md)).

[ADR-0062](0062-live-filling.md) (2026-12-26) changes the apply worker's connection: it runs on cephi-server, and the backend calls it over HTTP and JSON on loopback, not gRPC.

## Consequences

- The tools server is the only way a loop changes a job. The database is not reachable from Hermes.
- The endpoint listens on loopback only. Reaching it from another machine is decided in [ADR-0040](0040-backend-on-cephi-server.md): a Tailscale Serve port on cephi-server, with the tailnet host name in `AXOFLOW_TOOLS_HOSTS`.
- A second backend service will need its own gRPC decision. This ADR does not settle it.
