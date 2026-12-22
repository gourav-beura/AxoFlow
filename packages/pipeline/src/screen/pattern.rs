use regex::Regex;

/// Compiles one of the fixed patterns in this module. Each pattern is a literal in the source
/// and the tests use it, so a failure here is a bug in the source, never in the input.
#[expect(
    clippy::expect_used,
    reason = "the patterns are fixed literals that the tests compile, so a failure is a source bug and not input"
)]
pub(super) fn compile(source: &str) -> Regex {
    Regex::new(source).expect("a fixed pattern in src/screen must compile")
}
