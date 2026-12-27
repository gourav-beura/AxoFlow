# ADR-0045: The dashboard follows the prototype, with real data only

Status: Accepted (2026-12-24)

## Context

The React dashboard looked and behaved very differently from [the prototype](../../apps/dashboard/design/prototype/): no icons, no mascot, no motion and another layout. The user asked for the app to follow the prototype.

## Decision

- **Reference.** The prototype is the reference for how the app looks and moves: the shell, toolbar, tab bar, cards, job page, two-column profile, colours and theme button.
- **Real data only.** A part of the prototype is left out when the app has no real data or action for it, such as match scores, the next run, progress steps, Ask Axo or Run now. No sample value stands in for it, and every button does something.
- **Mascot.** It is decoration: what a state says is always also in text. When several apply, the first wins:
  - listen: a file is over an upload card that can read it
  - work: a résumé is being read, a profile saved, or a job on the open page is being submitted and is not paused
  - recall: a page's first load, or a Retry
  - talk: for 2.2 seconds after a résumé is read or a profile saved
  - idle: otherwise. A refresh in the background changes nothing.
- **Motion.** Only the mascot, the light around a card being submitted and the "Reading your résumé" line repeat. Under reduced motion nothing moves, and the mascot still changes pose.
- **React Bits.** Four small effects, adapted to CSS with no new package: SpotlightCard, ShinyText, Counter and StarBorder.

## Consequences

- A change to how a screen looks starts from the prototype. Where the prototype and [ARCHITECTURE.md](../../ARCHITECTURE.md) or another ADR differ on behaviour, those still win.
- The mascot follows the prototype's code, so its drawing is held to `mascot.js` by a test.
- Home follows the prototype's Home page, without the parts that have no real data ([ADR-0054](0054-home-opens-first.md)).

[ADR-0063](0063-run-now.md) puts "Run now" on Home, beside the search line, which the prototype keeps in the toolbar.
