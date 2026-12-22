# ADR-0028: The core is built without the standard library

Status: Accepted (2026-12-22)

## Decision

- `packages/pipeline`, the core crate, is built with `#![no_std]` and `extern crate alloc`. Its normal dependencies have their default features off, with only the features the library needs.
- `scripts/crates.mjs` keeps it that way. It fails the gate when the crate root has no unconditional `#![no_std]`; when the library source names an extern crate other than `alloc`, with or without an alias, including `extern crate std` and raw spellings; when the source uses `include!`, a use of `include` (a renamed `include!` is refused too), `#[path]` in any spelling, or `macro_rules!`, which could build any of these where the check cannot read them; when it uses `env!` or `option_env!`, which read the build machine's environment at compile time and compile under `no_std`; when a symbolic link sits in its source; or when a normal dependency has default features on, or turns on a feature not on its list, in its dependency line or in the core's own `[features]` table (`default = ["url/std"]` is refused). Extern crates under `#[cfg(test)]`, and text in comments or strings, do not count. Adapters and apps may use the standard library.
- `spin` 0.10 (MIT), with only its `lazy` feature, replaces `std::sync::LazyLock` for the fixed regular expressions. The owner approved this dependency.
- The Clippy ban list in `packages/pipeline/clippy.toml` stays, as a second check. It gains `url::Url::socket_addrs`, which a crate turning on `url`'s `std` feature would otherwise add.
- `npm run check` runs Clippy on the core's library alone, as well as on the whole workspace.
- The dashboard's import check covers imports of every script extension, not only `.ts` and `.tsx`.

## Why

A list of banned calls does not hold. It blocks only the calls someone thought to name, and the review found file, socket and environment calls that were not on it, such as `std::fs::exists`. The rules document said they were all blocked. `no_std` blocks the whole standard library, because a crate without it has none of those calls, whether or not anyone listed them. A trial on a copy of the repo showed the core builds this way, its tests and Clippy pass, and `std::fs::exists` fails to compile.

The trial also found three ways around it, which the checks above close: an `extern crate std` line, `include!` or `#[path]` bringing in a file the checker does not read, and a dependency feature (`std` on `serde_json`, through a dev-dependency) that the library build inherits when the tests are built with it.

`std::sync::LazyLock` is part of the standard library, so the fixed patterns need another lazy cell. `spin::Lazy` gives the same behaviour without `std`.

## Consequences

- The core cannot use anything from `std`, including its file, process, network, environment, standard stream and clock calls. Tests and examples still use the standard library, with their exceptions.
- A new dependency of the core must work with `alloc` alone, and must be on the allow-list in `scripts/crates.mjs`. The owner approves it first ([AGENTS.md](../../AGENTS.md)).
- The checker reads the core's source with a lexer for comments, strings, raw strings and character literals. It does not expand macros, so it refuses `macro_rules!` instead of reading what a macro would make.
- The source checks stop mistakes, not deliberate circumvention. Review found ways around them: a crate root with an extension other than `.rs`, unusual spellings that mislead the lexer, and a renamed `env!`. The reviewer covers these. The core uses none of them.
- Two things also stay outside the gate: `include_str!` and `include_bytes!` read files at compile time, and what an allowed dependency does inside itself. The reviewer checks both ([engineering-rules.md](../engineering-rules.md)).
- Core code imports `String`, `Vec` and `format!` from `alloc`.
- This ADR adds to [ADR-0027](0027-engineering-rules.md) and does not replace it: the three kinds of crate and the rules stay as they are.
