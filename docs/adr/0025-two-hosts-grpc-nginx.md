# ADR-0025: Two hosts, gRPC and Nginx

Status: Accepted (2026-12-21)

## Decision

- The web app, its backend and Postgres run on a second server. It is reached through a reverse proxy that provides the URL.
- The apply worker runs on the ZBook, with the CloakBrowser it drives.
- The URL is reachable only through Tailscale.
- Hermes, Magnitude and the other AI services already on the ZBook stay there.
- The backend services of the web app communicate with each other over gRPC.
- There is an Nginx and a load balancer.

[ADR-0062](0062-live-filling.md) (2026-12-26) changes where the apply worker and its browsers run: on cephi-server, not on the ZBook.

## Why

The second server has more SSD storage and memory.

## Consequences

- AxoFlow spans two machines, so work needs both of them and the network between them.
- The worker reaches the backend across that network. It never connects to Postgres.
- The live browser view runs on the ZBook and has to be reachable from the dashboard.
- A browser cannot call a gRPC service without a translation layer, and Hermes reaches its tools through MCP. Neither of those connections is gRPC.

## Not decided

Which connections use gRPC is decided in [ADR-0037](0037-tools-server-and-grpc.md). What the load balancer balances waits for a second backend service.
