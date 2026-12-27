//! Job screening rules: hard filters, the model-free pre-score, and the checks on the Scout's verdict. Also the stage
//! rules, the candidate's profile with its rules (`profile`), the answers to the questions application forms ask
//! (`answers`), the record and the cost of a model call (`model_call`), what an account's email and password may be (`account`), the rules of match scoring (`scoring`), of cover letters (`letter`) of filling an employer's form (`fill`) and of answering a whole one
//! (`formfill`).
//!
//! The rules are the same as the TypeScript they replace (see `docs/screening.md`).
//!
//! The crate is built without the standard library, so it cannot read files, use the network, start processes,
//! read the environment or the clock. `scripts/crates.mjs` keeps it that way (docs/adr/0028-core-without-std.md).

#![no_std]

extern crate alloc;

pub mod account;
pub mod answers;
pub mod claim;
pub mod fill;
pub mod formfill;
pub mod letter;
pub mod matching;
pub mod model_call;
pub mod profile;
pub mod scoring;
pub mod screen;
pub mod stage;

pub use screen::*;
