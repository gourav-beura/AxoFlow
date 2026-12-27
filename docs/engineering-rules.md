# Engineering rules

These are the design rules for the Rust backend and the dashboard. [AGENTS.md](../AGENTS.md) makes them mandatory for every code change, and a reviewer fails a change that breaks one. The decision is in [ADR-0027](adr/0027-engineering-rules.md). The table at the bottom lists each rule, the tool or the reviewer that checks it, and whether that check is active now.

## SOLID in practice

- **Single responsibility.** A crate or module does one job. Rules live in the core, talking to the outside world lives in an adapter, and wiring lives in an app. A function that both decides something and writes it is split in two.
- **Open for extension.** A new kind of job rule or a new source is added as a new function, type or adapter. Adding one must not mean editing a `match` that every caller repeats.
- **Substitutable.** Any implementation of a core trait gives the same results for the same input, and the core's tests run against every implementation.
- **Small interfaces.** A trait lists only what the core calls. A component's props list only the fields it reads.
- **Depend on the core, not the edge.** Code in the core names no database, no HTTP client and no file. The app passes the adapter in.

## Rust

- **Three kinds of crate.** `core` holds rules and types and does no input or output. `adapter` talks to one outside thing, such as Postgres or a job feed. `app` is a program that connects them. Directions: core depends on no workspace crate; adapter on core only; app on core and adapter. Adapters never depend on each other.
- **Each crate states its kind** with `[package.metadata.axoflow] layer` and inherits the shared lints with `[lints] workspace = true`.
- **Traits only at the edge.** A trait is defined in the core only where the core needs something from outside. An adapter implements it.
- **A new crate only when a job needs it.** Do not add a crate for a layer that has no code yet.
- **Typed errors.** The core and adapters return errors as typed values, never as strings or panics.
- **No panics in library code.** No `unwrap`, `expect`, `panic!`, `todo!` or `unimplemented!` outside tests. The one exception is where a written reason shows the call cannot fail, put on that item as `#[expect(..., reason = "...")]`.
- **Outside data is parsed at the edge.** Feed text, API bodies and model replies become types in an adapter. The core takes types, not raw JSON.
  The one exception today is `parse_scout_verdict` in `packages/pipeline/src/screen/score.rs`, which takes the Scout's raw reply. Its reply format is fixed by the screening prompt, and it is the only reader of that format. It moves to an adapter when a second caller needs the reply.
- **The core does no input or output, and is built without the standard library.** `packages/pipeline` is `#![no_std]`, so a file, network, process, environment, standard input or output, or clock call written in the ordinary way does not compile, whether or not anyone listed it. `scripts/crates.mjs` reads the source to stop that being undone by mistake; it does not stop someone working around it on purpose, so the reviewer still fails any input or output in the core. It checks: the crate root must have `#![no_std]` with no condition, the library source may name only `extern crate alloc` (outside `#[cfg(test)]`), and it may not use `include!`, `#[path]`, `env!` or `option_env!`. The core takes `String`, `Vec` and `format!` from `alloc`. `packages/pipeline/clippy.toml` bans a list of named calls, as a second check and not the main one: the list does not name every call, and the missing standard library is what blocks the rest. The checks refuse `macro_rules!`, symbolic links in the core's source, and default features or unlisted features on the core's normal dependencies, in their dependency lines and in the core's own `[features]` table. They do not cover the tests and examples (they use the standard library, with a file-level exception and a reason), what an allowed dependency does inside itself, or files read at compile time with `include_str!` or `include_bytes!`; the reviewer checks those. The decision is in [ADR-0028](adr/0028-core-without-std.md).
- **No `unsafe`.** The workspace forbids it.

## TypeScript

These rules also apply to `apps/worker` ([its rules](../apps/worker/AGENTS.md)). Its four-folder rule does not: that is the dashboard's layout.

- **Strict types.** `strict`, `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` are on. No `any`. Source is `.ts` or `.tsx`, never `.js` or `.jsx`.
- **Outside data is checked before use.** API responses and change notices are checked against their type before the code reads them.
- **Four folders, with import directions:**

  | Folder | May import from |
  |---|---|
  | `src/app` | `app`, any feature, `components`, `api` |
  | `src/features/<name>` | itself, `components`, `api`; never another feature |
  | `src/components` | `components` |
  | `src/api` | `api` |

- **The network is reached only from `src/api`.** `fetch`, `EventSource`, `XMLHttpRequest` and `WebSocket` are errors anywhere else, and every call to the backend goes through `src/api`.
- **Types come from the contract.** Request and response types come from `packages/api/openapi.json`, never from a second handwritten copy.

## Both

- **Tests for each behavior.** A new behavior has a test that fails without it. A test is not deleted, skipped or weakened unless the change asks for that.
- **No abstraction with one use.** Do not add an interface, trait or wrapper that has a single caller, unless it is one of the edges above.
- **A reason on every exception.** A lint or type exception (`#[expect]`, `// eslint-disable-next-line ... -- reason`, a `tsconfig` or `clippy.toml` exception) states its reason in the same place.

## What a reviewer must fail

Each item can be checked from the diff.

1. A workspace crate depends on another in a direction the "Three kinds of crate" bullet in the Rust section does not allow, including through a dev, build, optional, platform-specific or renamed dependency.
2. A crate has no valid `layer`, or lacks `[lints] workspace = true`.
3. Code contains `unsafe`.
4. Library code uses `unwrap`, `expect`, `panic!`, `todo!` or `unimplemented!` without an item-level `#[expect]` and a reason.
5. The core reads or writes a file, opens a network connection, starts a process, reads an environment variable or the clock, or uses standard input or output.
6. A trait is added to the core for something no outside source needs, or an adapter implements a trait that no core code uses.
7. Outside data reaches the core as raw JSON or text instead of a type parsed at the edge. The exception named in the Rust section is not a new case.
8. A new crate is added for a job that does not need it.
9. The TypeScript uses `any`, adds `@ts-ignore`, or adds a `.js` or `.jsx` file under `src/`.
10. A file calls `fetch`, `EventSource`, `XMLHttpRequest` or `WebSocket` outside `src/api`.
11. A feature imports another feature, or any file imports against the directions above.
12. A type for an API request or response is written by hand when `packages/api/openapi.json` already defines it.
13. A behavior has no test, or a test is deleted, skipped or weakened without the spec asking for it.
14. An abstraction with a single caller is added, outside the edges above.
15. An exception has no reason.
16. `Cargo.lock` changed and `npm run advisories` was not run, or an advisory is ignored in `deny.toml` without a reason.
17. A dependency is added without the owner's approval (AGENTS.md, Ask first).
18. Code outside `packages/pipeline/src/stage` builds a stage change, or a SQL statement changes a job's stage without taking its values from the core's change.

## What enforces each rule

"Now" means the check runs on the current repo. "First dashboard code" means it starts when the first `.ts` or `.tsx` file exists under `apps/dashboard/src`. The check runs on the dashboard source as soon as that file exists, and its tests run on temporary copies before then.

| Rule | Enforced by | Active |
|---|---|---|
| Crate has a `layer` and shared lints | `scripts/crates.mjs`, run by `npm run check` | now |
| Crate dependency directions; core allow-list | `scripts/crates.mjs` | now |
| Core built without the standard library: `#![no_std]` at the crate root, only `extern crate alloc`, no `include!`, `#[path]`, `macro_rules!`, `env!`, `option_env!` or symbolic link, default and unlisted features refused on normal dependencies and in the core's `[features]` table. Catches mistakes, not deliberate workarounds | `scripts/crates.mjs`, run by `npm run check`, and the reviewer | now |
| No `unsafe` | `unsafe_code = "forbid"` in the root `Cargo.toml` | now |
| No `unwrap`, `expect`, `panic`, `todo`, `unimplemented`, `dbg!` | Clippy lints in `[workspace.lints.clippy]` | now |
| Lint exceptions in Rust have a reason | Clippy `allow_attributes_without_reason` | now |
| Core does no input or output | `#![no_std]` in `packages/pipeline/src/lib.rs`, kept by `scripts/crates.mjs`; `packages/pipeline/clippy.toml` (Clippy `disallowed` lists) as a second check | now |
| Core's library alone passes Clippy, so no test feature reaches it | `npm run check`, which runs Clippy on `axoflow-pipeline --lib` | now |
| Advisories, yanked and unmaintained crates | `npm run advisories` (`cargo-deny`, with `deny.toml`) | now, as its own command |
| Stage changes come only from the core's `decide`, and one SQL statement writes a stage | `compile_fail` doctest on `Change` (private fields), `packages/db/tests/constraints.rs` (one `UPDATE jobs`), and the reviewer | now |
| Typed errors, traits only at edges, one-use abstractions, new crates | Reviewer | now |
| Tests for each behavior; no weakened tests | Reviewer, and the gate's own tests | now |
| Reasons on exceptions in TypeScript | Reviewer | first dashboard code |
| Strict types, no `any`, no floating promises, checked indexes | `tsc` and typescript-eslint `strictTypeChecked`, in the dashboard check | first dashboard code |
| Folders and import directions | `eslint-plugin-boundaries`, in the dashboard check | first dashboard code |
| Network calls only in `src/api` | ESLint `no-restricted-globals` and `no-restricted-properties` (`window.fetch`, `globalThis.fetch`) | first dashboard code |
| No `.js`, `.jsx`, `.mjs`, `.cjs`, `.mts` or `.cts` in `src/`; no file or folder outside the four folders; no import of a local file outside them, of any script extension | `apps/dashboard/scripts/check.mjs` for the files, `boundaries/no-unknown-files` and `boundaries/no-unknown-dependencies` for the imports (`boundaries/include` covers every script extension) | first dashboard code |
| Unused lint exceptions fail | ESLint `reportUnusedDisableDirectives` | first dashboard code |
| Types come from `openapi.json` | Reviewer until the generation job exists | first dashboard code |
| Outside data parsed at the edge (Rust) | Reviewer, with the one named exception | now |
| Outside data checked before use (TypeScript) | Reviewer | first dashboard code |
