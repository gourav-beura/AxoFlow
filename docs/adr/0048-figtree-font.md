# ADR-0048: The dashboard uses Figtree

Status: Accepted (2026-12-24)

## Decision

All dashboard text is set in [Figtree](https://github.com/erikdkennedy/figtree). The variable upright file is kept in `apps/dashboard/src/app/fonts/` with its licence (SIL OFL 1.1), taken from commit `032dfa7fe219ef3a02890d6d3add84eacc9aebfe`, and served with the site. No font is loaded from another host. The system fonts stay as the fallback, and code keeps the monospace stack.

## Why

The user asked for it.

## Consequences

- This changes one point of [ADR-0045](0045-dashboard-follows-the-prototype.md): the prototype uses the system font.
- The first visit downloads 28 KB more. Text shows in the fallback until it arrives.
- Italic text, if any is added, is slanted by the browser until the italic file is added too.
