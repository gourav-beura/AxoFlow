# ADR-0040: The dev backend runs on cephi-server, on its own tailnet port

Status: Accepted (2026-12-22)

Note: [ADR-0049](0049-resume-files-in-minio.md) adds MinIO beside Postgres. A backup is now a folder that holds the dump and the résumé files, and a restore takes that folder or an older `.dump` file.

## Context

The tools server ([ADR-0037](0037-tools-server-and-grpc.md)) and its Postgres adapter run only on the Mac. A merge to `dev` deploys the static dashboard only, so Hermes on the ZBook has no backend to call. The server is reached only through Tailscale. Its `:443` address already serves Forgejo, GlitchTip and Umami ([ADR-0030](0030-axoflow-path-urls.md)), and the site containers use ports 8101 and 8102 on loopback. The endpoint checks the `Host` header against the loopback names by default, so a request that arrives through Tailscale as `cephilab.tail6bc98a.ts.net` gets 403 even with the right token.

## Decision

- **Address.** Dev uses Tailscale Serve (not Funnel) on HTTPS port 8444 of the tailnet name, so Hermes calls `https://cephilab.tail6bc98a.ts.net:8444/mcp`. Prod reserves 8445. Ports 8443 and 9443 stay off, because `deploy/host-setup.sh` turns them off.
- **Loopback ports on the server.** The backend listens on `127.0.0.1:8111`, Postgres publishes on `127.0.0.1:8121`. Prod reserves 8112 and 8122.
- **Names and folder.** Containers `axoflow-backend-dev` and `axoflow-db-dev`, compose project `axoflow-backend-dev`, external volume `axoflow-db-dev`, folder `/home/cephi/axoflow/dev/backend/`.
- **Host names the endpoint accepts.** `AXOFLOW_TOOLS_HOSTS` adds names to the loopback names. Each entry is a host name with an optional port; an entry without a port matches any port. The loopback names cannot be removed, so an empty setting keeps the check closed. The dev value is `cephilab.tail6bc98a.ts.net:8444`.
- **Network.** The backend container uses the server's network (`network_mode: host`), so it keeps listening on loopback only and publishes no port. `DATABASE_URL` names an IP address, as the store requires.
- **Access.** Only the ZBook may reach `tag:axolab` on TCP 8444, through a Tailscale rule the user writes. No CI tag gets that port.
- **Delivery.** CI builds the image on the GitHub-hosted runner and sends it over the existing SSH connection, with strict host key checking. No registry is used, and no self-hosted runner. The installed deploy script checks the scripts' manifest, loads the image, takes a backup when the volume holds a database (starting the database container first if needed, and never replacing one that exists before the backup), starts the new version and checks that it answers `board` and `step` with the tailnet host name. On failure it starts the previous version again and never restores the database itself.
- **Secrets.** The setup script generates the token and the database password on the server. They live in two files, mode 600, and never in the repo, the image, GitHub, a log or a command's arguments.
- **Backups.** A custom-format `pg_dump` runs nightly from `cephi`'s crontab, and before each deploy and each restore. The newest 14 nightly and 10 pre-change files are kept. A restore takes a safety backup that prunes nothing, restores into a new database, keeps the old one under a new name, and starts the backend. A restore that fails or is interrupted puts the databases back in order first.
- **Scope.** Prod, real stations, the dashboard's connection to the backend, and restricting the CI deploy key are later jobs.

## Why

- A separate tailnet port keeps the backend apart from the Forgejo address and from the static sites, and one rule can limit it to one device.
- Host networking keeps the server's loopback as the only listening address, which the settings already require. The Docker Desktop host mode on the Mac differs, so the container check puts the backend in the database container's network instead, and the report does not claim more than that.
- Sending the image over SSH avoids a registry and a second credential. The CI key already logs in as `cephi`, so it can read these files; restricting that key is a separate decision.

## Consequences

- The backups sit on the same server as the database. They cover a bad migration or a mistake, but not the loss of the server or its disk. That is accepted for dev, which holds test data only. A copy on another machine is required before prod holds real applications.
- The old database after a restore stays on the server until someone drops it by hand.
- Each new `dev` deploy replaces the backend version, so the first step after a merge is to check `board` from the ZBook.
