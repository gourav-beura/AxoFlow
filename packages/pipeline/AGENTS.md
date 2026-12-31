# Pipeline

Stage rules, screening and station prompts. The stage rules are in `src/stage/` ([ADR-0033](../../docs/adr/0033-postgres-adapter-and-stage-rules.md)); screening is in `src/screen/`.

This is the core crate (`layer = "core"` in `Cargo.toml`): rules and types, with no input or output. [Engineering rules](../../docs/engineering-rules.md) apply. The crate is built without the standard library (`#![no_std]`, [ADR-0028](../../docs/adr/0028-core-without-std.md)), so import what the prelude does not give from `alloc`: `use alloc::{format, string::{String, ToString}, vec::Vec};` and so on. `scripts/crates.mjs` refuses `extern crate std`, `include!`, `#[path]`, `macro_rules!`, `env!` and `option_env!` in this crate's source, and a symbolic link in it, and default or unlisted features in its dependencies or its own `[features]` table. These checks catch mistakes; do not work around them. `clippy.toml` bans a list of named calls as a second check, not the main one. Tests and examples use the standard library, with a file-level exception and a reason where a lint needs one.

- `src/claim.rs`: the lease rules, with no clock: which stages each queue hands out, what an expired lease does, whether a start of submitting may go ahead, whether a job may be paused, and whether a claim survives a move ([ADR-0036](../../docs/adr/0036-job-leases.md)). It also holds the apply queue's rules: which job can be added, which is queued (`shortlisted` and held) and what a press does ([ADR-0060](../../docs/adr/0060-apply-queue.md)). Tests are in `tests/claim.rs`.
- `src/screen/place.rs`: how a saved place compares with a location, place by place, and which places come first ([ADR-0052](../../docs/adr/0052-places-in-locations.md)). It also completes a place from the state and country a board states (`complete_place`) and says whether a location says remote (`says_remote`, [ADR-0053](../../docs/adr/0053-places-the-boards-state.md)). Tests are in `tests/place.rs`.
- `src/screen/`: the model-free screen, in Rust (crate `axoflow-pipeline`). Hard filters, a pre-score, and the checks on the Scout's verdict. Each stop names its rule (`Rule`), and `screen_except` leaves out the rules a job was restored past. Tests are in `tests/`.
- `src/stage/`: the 15 stages, the job's state and the table of moves. `decide` is the only way to make a change, and a change's fields are private. Each pair in the table has a test, and so does each refusal ([tests/stage.rs](tests/stage.rs), [tests/restore.rs](tests/restore.rs)).
- `prompts/`: the instructions for each agent station.
- `scripts/try-feed.ts`: runs the screen over a public company feed to show what your criteria keep and drop. It starts the example `packages/feeds/examples/try-feed.rs` through Cargo, which reads the feed and the criteria file, and prints the report. The feed reader is the adapter crate `packages/feeds` ([ADR-0031](../../docs/adr/0031-feed-reader.md)).
- `criteria.example.json`: an example. Real criteria and profile go in `private/`, never here.

## Rules

- Only stated facts rule a job out. A missing location, date, salary or description never does.
- Every rule returns a reason a person can read.
- A signal with no evidence counts in the job's favor. Pay alone never rejects.
- When you add or change a rule, run `try-feed.ts` on two or three real feeds, read what it drops, and add a test for anything it got wrong. Note surprises in `MEMORIES.md`.
- The screen is Rust, and `cargo fmt`, `cargo clippy -D warnings` and `cargo test` run in the gate. Keep each rule's test cases when you change it.
- Scripts are TypeScript, run directly in Node with no build step: import with the `.ts` extension, use `import type` for types and avoid syntax Node cannot strip (enums, namespaces). Nothing type-checks them yet. The tests in `test/` run with `npm run check` in this package, and they never call a job board.
- Do not add a dependency without asking.
- The `regex` crate is not JavaScript. Its `\b`, `\d` and `\w` are Unicode, so write `(?-u:\b)` and `[0-9]` where the rule means ASCII. It has no look-around, so write those checks by hand.
- Rust's `trim` keeps U+FEFF, but JavaScript's `trim` strips it. Use `js_trim` in `src/screen/text.rs` for every trim in the screen, so a byte-order mark in a feed counts as blank as it did in TypeScript.
- In a `.ts` script, take a path from a file URL with `fileURLToPath`. `URL.pathname` keeps percent-encoding, so a checkout path with a space breaks.
- Logic adapted from career-ops keeps its notice in `THIRD_PARTY_NOTICES.md`.
- Fixed regular expressions are built through `compile` in `src/screen/pattern.rs`, the one place that holds the `expect` exception and its reason.
- `src/model_call.rs` holds the record of one call to a model and its cost in billionths of a dollar ([ADR-0055](../../docs/adr/0055-langfuse-traces.md)). The price table is there, and a price change is a code change. Nothing in it is about one task. The caller sets the call's tags and, when a model is called, the version of its instruction ([ADR-0056](../../docs/adr/0056-trace-users-and-sessions.md)); who made the call is not in the record.
- `src/scoring.rs` holds the rules of match scoring ([ADR-0058](../../docs/adr/0058-match-scores.md)): the allow lists of what is sent, the daily limit and the highest cost of a request, the checks on an answer and where a job's score stands. A question or profile field added later is not sent until someone adds it there.
- `src/account.rs` holds the rules for an email and a new password ([ADR-0047](../../docs/adr/0047-accounts.md)). Hashing is not in the core.
- `src/matching.rs` turns a candidate's application answers and profile into the screen's criteria and judges a posting for them ([ADR-0051](../../docs/adr/0051-job-ingest.md)). Without a saved job title there are no criteria.
- `src/fill.rs` holds the rules of filling a form ([ADR-0062](../../docs/adr/0062-live-filling.md)): whether a job can be filled, the form's address and which value goes in which box. A field with no rule gets no value. Tests are in `tests/fill.rs`.
- `src/formfill.rs` places contact details, location, street, a bare address, the postal code, the résumé and saved answers ([ADR-0064](../../docs/adr/0064-fill-the-whole-form.md), [ADR-0070](../../docs/adr/0070-location-address-by-code.md)). Models are not given the street or the postal code. Tests are in `tests/formfill.rs`.
- `src/letter.rs` holds the rules of the cover letter ([ADR-0061](../../docs/adr/0061-writer-and-reviewer.md)): the checks in code, how the Reviewer's answer becomes a result, the daily limit, the highest cost of a call and what the job page says. Tests are in `tests/letter.rs`.
