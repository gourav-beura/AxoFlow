# ADR-0059: The job list is compressed, not sent again when unchanged, and timed

Status: Accepted (2026-12-25)

## Context

Home and the board read `GET /api/jobs` when they open and every 30 seconds ([ADR-0042](0042-dashboard-reads-the-api.md)). With 166 jobs it took about 0.4 s from the person's Mac: about 70 ms of network round trip, 150 ms on the server and 160 ms to download 106 KB. The list was sent uncompressed, downloaded again also when nothing had changed, and nothing said what the server's 150 ms was spent on.

## Decision

The user approved compression with the `tower-http` crate, sending nothing for an unchanged list, and timing the server's steps to fix the slowest one.

1. **Only `GET /api/jobs` is compressed**, with gzip, by a layer on that one route. The answer holds no password, token or code and repeats nothing from the request, so its compressed size gives no secret away. The session, account, password-reset, profile, résumé and answers routes hold secrets or personal data or answer typed input, and stay uncompressed. The one-job route and the built files are left for later.
2. **`Cache-Control: no-store` stays** on the 200 and the 304, and the request keeps `cache: "no-store"`, so no browser or proxy cache holds a list. The page keeps the last checked list in memory with its tag, sends the tag as `If-None-Match`, and forgets both on a login, a logout or another account.
3. **The tag is weak**, `W/"<hex>"`, because it names the compressed and the plain body. It is a SHA-256 over a fixed label, the account's ID and the exact body. The account's ID keeps two accounts with equal lists apart.
4. **A 304 saves the download, not the server's work.** The server checks the session and builds the list on every request, then compares. It keeps no list or tag between requests, so no change can be missed.
5. **Each 200 and 304 has a `Server-Timing` header** with the milliseconds of `list`, `places`, `pull`, `candidate`, `titles`, `scores`, `summary`, `json` and `total`, and nothing else. An error answer has none.

## Timing

`apps/backend/tests/list_timing.rs` fills a throwaway database with 344 invented pulled jobs, about 2 MB of descriptions, 300 of them scored, and a saved profile and answers. It prints the median of each step over 20 requests after a warm-up, and the plan of `store.score_jobs`. It is run by hand, as a release build on cephi-server:

```bash
node scripts/with-test-db.mjs -- cargo test --release -p axoflow-backend --test list_timing --locked -- --ignored --nocapture
```

It has not been run yet, so no step has been changed. The numbers before and after the fix, the slowest step and its cause go here.

## Consequences

- An unchanged list costs one short answer. While a pull runs, `boardsRead` changes, so those reloads are full downloads.
- If a proxy drops the tag or the compression, the list still loads in full. No test covers Tailscale Serve; the check after the deploy does ([deploy.md](../deploy.md)).
- `tower-http` adds no new crate to `Cargo.lock`: `reqwest` already used it.
