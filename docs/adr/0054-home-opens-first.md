# ADR-0054: Home opens first, and the board moves to /jobs

Status: Accepted (2026-12-25)

## Context

The pull finds real jobs, about 85 for the first account, and the only place to see them was one narrow Found column on the board, with a text search and no filters. Home was a placeholder, although [ARCHITECTURE.md](../../ARCHITECTURE.md) says it is the first page.

## Decision

- **Home is at `/` and the Jobs board at `/jobs`.** The old `/home` address goes to `/`. With no saved profile, the app still opens on the profile page.
- **What each page is for.** Home is for looking through what was found: search, filters by source, location and remote, newest first, as cards or a list. Jobs is for following an application as it moves from Found to Replies.
- **Home has no API of its own.** It filters what `GET /api/jobs` returns, in the browser, and keeps its choices in its own address. A job opened from Home carries them as `from=home`, so the way back keeps them. Neither page's search reaches the other.
- **Left out until they are real:** the match score, pay, the status buttons, the right-hand column and the side panel. "Read description" opens the job page.

## Why

The list already holds every job at once (300 at most), so filtering needs no request and no database change. The address keeps the choices through a reload without browser storage.

## Consequences

- Links to the board use `/jobs`. Under the `/jobs/` base of the sample site, the board is `/jobs/jobs`.
- Past 300 found jobs, search and filters cover the loaded ones only, and Home says how many more match.

## Later

[ADR-0058](0058-match-scores.md) made the match score real, so Home shows it and orders by it, with "Newest" as the other order.

[ADR-0060](0060-apply-queue.md) added Apply and Take back to a card, so a card is no longer one link. Home cards later put the company and status on top, with the body as the link.
