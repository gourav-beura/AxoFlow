# ADR-0071: Disposable loopback test harness

Status: Accepted (2026-12-30)

## Context

A checkout can run `npm run check` and can follow `packages/api/README.md` to start Postgres, the backend and Vite, but that path has no MinIO in the short recipe, no saved profile, no stored résumé, and no single start/stop command. `POST /api/profile/resume` stores a PDF only after a Claude reading. Production `serve` builds Claude clients with `Client::new`. `scripts/with-test-db.mjs` already starts throwaway Postgres and MinIO for the gate, with random names and the label `axoflow-test`.

## Decision

1. **One Node script.** `scripts/test-env.mjs` (`npm run test-env -- start|stop`) starts Postgres, MinIO, the backend and the Vite dashboard on loopback, seeds a synthetic first account, prints the dashboard URL and the invented email, and stays in the foreground. Stop ends those processes and removes only this run's containers by name.
2. **Reuse the gate's images, not its names.** The harness uses the pinned Postgres and MinIO images from `scripts/with-test-db.mjs`, under distinct names (`axoflow-env-*`) and the label `axoflow-env`. A concurrent `npm run check` is undisturbed. Leftovers can be listed by label; only this run's names are removed.
3. **Scrub ambient settings.** Before starting children, the harness drops `AXOFLOW_*`, `ANTHROPIC_*`, `DATABASE_URL` and `PG*` (and GlitchTip / Umami). It never passes `ANTHROPIC_API_KEY` to the backend. Pull, Langfuse, GlitchTip and Umami stay unset.
4. **Ports.** If the default dashboard port `8788`, tools port `8787` or Vite port `5173` is busy, start picks another loopback port and points Vite at the backend port actually used. Vite reads `AXOFLOW_DASHBOARD_ADDR`; with it unset the proxy target stays `http://127.0.0.1:8788`.
5. **Seed without Claude.** Production `serve` still builds Claude clients with `Client::new` only. `POST /api/profile/resume` is unchanged. A test-only command `seed-test-env` creates the first account, stores an invented PDF generated at runtime in MinIO, saves an invented profile linked to it, saves invented answers, then runs `add-test-jobs`. It prints one line, with no password. It refuses, and writes nothing, unless `AXOFLOW_TEST_ENV=1`, `AXOFLOW_STATIONS=stand-in`, and the database URL and storage endpoint are literal loopback IPs. Stand-in stations and loopback stores are also the server `backend.env`, so `AXOFLOW_TEST_ENV=1` is what keeps `docker exec` of this command from writing the invented account there. It never reads or forwards `ANTHROPIC_API_KEY`.
6. **Stop is this run only.** Stop reads the state file in `/tmp` only when it is a regular file owned by the same user, kills the recorded process groups (so `npm run dev`'s Vite child is included), and `docker rm -f`s only names that match `axoflow-env-*`. Vite's development `/api` proxy accepts `AXOFLOW_DASHBOARD_ADDR` only when it is a loopback IP.
7. **Invented identity.** Email `tester@example.com`, password at least 15 characters, name Casey Example. Nothing is copied from `private/` or a real person. `*.pdf` stays gitignored.

## Why

Trying the dashboard on a clean machine needed one command that includes MinIO and a stored résumé, without a fake Claude and without disturbing the gate's containers.

## Consequences

- Sign-in on the printed URL uses the documented invented password, which is not a secret.
- Uploading a new résumé through the dashboard still needs Claude.
- The apply worker, fake Greenhouse and fake Claude stay later jobs.
