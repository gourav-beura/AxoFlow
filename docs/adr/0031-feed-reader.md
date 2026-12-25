# ADR-0031: Company feeds are read in Rust, in an adapter crate

Status: Accepted (2026-12-22)

## Decision

- The four company feeds (Greenhouse, Lever, Ashby and Workday) are read by the adapter crate `axoflow-feeds` in `packages/feeds`. It parses each reply into the core's `Job` type at the edge, and depends on `axoflow-pipeline` only ([ADR-0027](0027-engineering-rules.md)).
- `packages/pipeline/scripts/try-feed.ts` stays the command a person runs. It starts the example `packages/feeds/examples/try-feed.rs` through Cargo and prints the report. It no longer fetches a feed, reads a feed's fields or parses the criteria file. The bridge `packages/pipeline/examples/screen-jobs.rs` is removed.
- The HTTP client is `ureq` 3.6, blocking, with its default features (rustls and gzip). Real feeds are read over HTTPS only, and a redirect to plain HTTP is refused. A reply is limited to 100 MiB after decompression. Each request has a 60-second limit; a Workday read makes one request per page, so a whole read can take longer.
- Dates come from `time` 0.3, with only its `parsing` feature. The parsing reads the RFC 3339 dates of Greenhouse and Ashby, with their offsets.
- The core gets no new dependency and no new trait. The adapter takes the time as an argument, so the reads are testable.
- The tests read from a local server on a loopback address. A test-only entry point takes an origin, and it accepts HTTPS or a loopback HTTP address only. The command does not use that entry point, and the tests never call a job board.

## Why

Greenhouse and Ashby were read by TypeScript, which typed the feed as `any`. The rules say that feed text is parsed in an adapter, and the backend is to read all four feeds ([ADR-0022](0022-job-source-ingest.md)). A crate that talks to the job boards is an adapter in the sense of [ADR-0027](0027-engineering-rules.md), and it can be reused by the backend without the script.

`ureq` is blocking, has few dependencies, and reads a reply with a size limit. Its simple read methods stop at 10 MB, which a large board with descriptions can pass, so the reader uses the configured limit instead. Its default TLS is rustls. Building it compiles `aws-lc-sys`, so a build machine needs a C toolchain and CMake.

`time` reads the offsets in the feed dates without the rest of the standard date library. `serde_path_to_error` was considered for the criteria file's setting paths. It is not used: the reader checks the shape of each setting it needs (a list where an object belongs, a number written as text) itself, and names the setting and its line from the person's own text, so no dependency is added beyond the three the owner approved.

## Consequences

- Since [ADR-0052](0052-places-in-locations.md) a Workday read also asks for the details of the postings its caller wants, so both entry points take that choice as an argument.
- Building `axoflow-feeds` needs a C compiler and CMake, because of `aws-lc-sys` through rustls. A new checkout without them fails at the first build of the crate.
- The criteria file's setting shapes are listed in `packages/feeds/src/criteria.rs` (`SHAPES`). A new setting in the core's `Criteria` or `Profile` needs a line there, or its wrong type is reported as a plain message that names the file and the example, instead of a setting and its line.
- Workday's job list is not a documented public API. Its request is the one its own career sites make, so it may change. A read that stops at its page limit says so, and is never presented as the full list.
- The adapter's own tests cover each platform's fields, paging, errors and the criteria messages. The command's tests cover its usage, its messages and the report, with no job board.
- The criteria file's line numbers are found in the person's own text, so they match the file they open.
- Adding a fifth platform is a new module in `packages/feeds` and a new name in `Platform`. It does not touch the core.
