//! Job screening rules: hard filters, the model-free pre-score, and the checks on the Scout's verdict.
//!
//! The rules are the same as the TypeScript they replace (see `docs/screening.md`).

pub mod screen;

pub use screen::*;
