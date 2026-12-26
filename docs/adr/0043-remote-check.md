# ADR-0043: Check and develop on cephi-server, not on the Mac

Status: Accepted (2026-12-23). Replaces [ADR-0034](0034-mac-for-development.md).

Note: [ADR-0049](0049-resume-files-in-minio.md) adds a throwaway MinIO beside the throwaway Postgres.

## Decision

No Docker on the Mac. Development containers, the test database and the whole check run on cephi-server.

- `npm run check:remote` sends the current commit to the server over SSH as a git bundle and runs `npm run check` there. Uncommitted work is refused. No push to GitHub is needed.
- The check runs in a throwaway container (`deploy/check.Dockerfile`: Node, Rust, the docker command) that shares the network of a throwaway Postgres. It gets no Docker socket, drops all capabilities, is limited to 8 CPUs and 16 GB, and publishes no port.
- The database is given to the tests as `AXOFLOW_EXTERNAL_TEST_DB`, which `scripts/with-test-db.mjs` accepts only on 127.0.0.1.
- The volume `axoflow-check-cache` keeps downloaded packages and the Rust build between runs. Remove it to start clean.
- The factory gate is `npm run check:remote`.

## Why

The Mac runs out of memory.

## Consequences

- The check needs Tailscale on and the server reachable.
- The check shares a server with live services. The limits above bound it.
- `npm run check:deploy` is not part of this: it runs in GitHub's CI on pull requests.
- GitHub's CI still runs `npm run check` on its own runners, with Docker.
