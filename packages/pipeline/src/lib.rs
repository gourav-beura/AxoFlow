//! Job screening rules: hard filters, the model-free pre-score, and the checks on the Scout's verdict. Also the stage
//! rules, and the candidate's profile with its rules (`profile`).
//!
//! The rules are the same as the TypeScript they replace (see `docs/screening.md`).
//!
//! The crate is built without the standard library, so it cannot read files, use the network, start processes,
//! read the environment or the clock. `scripts/crates.mjs` keeps it that way (docs/adr/0028-core-without-std.md).

#![no_std]

extern crate alloc;

pub mod claim;
pub mod profile;
pub mod screen;
pub mod stage;

pub use screen::*;
