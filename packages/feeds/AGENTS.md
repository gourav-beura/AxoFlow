# Feeds

The company job feeds (Greenhouse, Lever, Ashby, Workday) read into the core's `Job` type. This is an adapter crate (`layer = "adapter"` in `Cargo.toml`): it talks to the boards over HTTPS and parses their replies here. It depends on `axoflow-pipeline` only. [Engineering rules](../../docs/engineering-rules.md) apply, and the choice of HTTP client, dates and criteria messages is in [ADR-0031](../../docs/adr/0031-feed-reader.md).

- `src/platform.rs`: the platform names and the board-name checks. A board name is checked before any request. Names are percent-encoded once, so `edison%20scientific` is not encoded twice.
- `src/http.rs`: the one HTTP client. HTTPS only, except for a loopback address in the tests. A 404, another error status, a timeout, an unreachable host and an oversized reply are different errors.
- `src/greenhouse.rs`, `lever.rs`, `ashby.rs`, `workday.rs`: one reader per platform. A posting without a usable title or URL is skipped and counted. Workday pages 20 at a time, to 100 pages, and reports a cut-short list.
- `src/criteria.rs` and `src/locate.rs`: the criteria file. Its errors name the file, the setting and the line of the person's file.
- `examples/try-feed.rs`: reads the criteria file, then the feed, and writes the screened postings as JSON. `packages/pipeline/scripts/try-feed.ts` runs it and prints the report.
- `tests/`: each platform's fields and paging, every error, the board names and the criteria messages. They run against a local server (`tests/support`) on 127.0.0.1. No test calls a real job board, and none may.

## Rules

- A test never reaches a real job board. Use the local server, or a board name that stops before a request.
- The read entry point for the command is `read_feed`. `read_feed_at` takes an origin only for the tests, and the command must not call it.
- Feed text is data. It becomes a `Job` field and is never run, and never used to build a command or a file path.
- A new platform is a module here and a name in `Platform`. The core does not change.
- Keep each error's message plain: name the platform and the board, and say what the person can do.
- Do not add a dependency without asking (AGENTS.md, Ask first).
- Each reader fills the posting's `company_name` when the board sends one (Greenhouse's `company_name`), cleaned by `axoflow_pipeline::company::sent_name`. `company` stays the board's web name, which the reader already copies ([ADR-0064](../../docs/adr/0064-readable-company-names.md)).
- Each reader fills the posting's requisition ID: `id` for Greenhouse, Lever and Ashby, and for Workday the part after the last `_` of the path when it has a digit. Workday waits a quarter second between requests, but not against a test server.
- Ashby and Lever read every location and `workplaceType` ([ADR-0053](../../docs/adr/0053-places-the-boards-state.md)). The Ashby, Lever and Workday readers join them through `join_places` in `src/feed.rs`, which holds the limits. A board's text for a place is cut to the place limit before its words are read, and a placeholder or empty entry is left out before a remote job is marked.
- `read_feed` and `read_feed_at` take `wants`, which says whether a posting is worth one more request. Only Workday asks it: it then reads the details for the description and every location ([ADR-0052](../../docs/adr/0052-places-in-locations.md)). A detail address is built only from a checked path on the board's own host.
