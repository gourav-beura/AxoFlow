# Disposable loopback test environment

On a clean Linux machine with a checkout, Docker, Node 22.18 or later, and Cargo, this starts Postgres, MinIO, the backend and the Vite dashboard, seeds one invented account, and prints the dashboard URL. It does not need Tailscale.

## Start

From the checkout:

```bash
npm run test-env -- start
```

It prints one line: the dashboard URL and the sign-in email. It stays in the foreground. Open that URL and sign in with:

- email: `tester@example.com`
- password: `axoflow-test-env-1`

Home loads from the live API, not the sample build, and shows the seeded jobs. The résumé PDF is already in MinIO. Uploading a new résumé through the dashboard still needs Claude; this environment does not set an API key.

If the default dashboard port `8788` or Vite port `5173` is already in use, start picks another loopback port, prints it, and points Vite's `/api` proxy at the backend port it used.

A second start while one run is recorded is refused. Stop first.

The harness ignores ambient `AXOFLOW_*`, `ANTHROPIC_*`, `DATABASE_URL` and `PG*` values, talks only to loopback, and does not pass `ANTHROPIC_API_KEY` to the backend.

## Stop

In another terminal, from the same checkout:

```bash
npm run test-env -- stop
```

That ends the backend and Vite, and removes only this run's containers (`axoflow-env-*`). It does not touch the throwaway containers `npm run check` starts (`axoflow-test-*`). You can start again on a new empty database.

If a run is killed hard, list leftovers with:

```bash
docker ps -a --filter label=axoflow-env
```

and remove only those names with `docker rm -f <name>`. Do not remove containers by that label in one shot: another checkout may be using one.

## What it does not do

- It does not call Claude, Langfuse, GlitchTip or Umami.
- It does not pull company boards.
- It does not start the apply worker.
- It does not use personal data from `private/`.
