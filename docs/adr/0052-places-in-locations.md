# ADR-0052: Workday details are read for promising jobs, and places are compared as places

Status: Accepted (2026-12-24)

Note (2026-12-25): [ADR-0053](0053-places-the-boards-state.md) completes Ashby and Lever places from the boards' own fields before these rules read them. It also narrows one rule: a code that is also a country's is that country only as the first word of the whole place.

## Context

Workday's job list gives a job in several places as a count, such as "3 Locations", and has no description. The reader turned the count into no location, and the location rule lets a job with no location through, so most matched Workday jobs had none and many were in unwanted places. Places were also compared as whole words, so a saved "Santa Clara, CA" did not match "US-CA-Santa-Clara".

## Decision

- **One more request for a promising Workday job.** The details (`GET https://{host}/wday/cxs/{tenant}/{site}{externalPath}`) are read for a posting that matches some candidate on what the list says. They give the description and every location (`location`, then `additionalLocations`). A quarter second passes between requests. One site gets at most 200 detail reads in a pull, and none after a 429, a timeout, an unreachable host or three other failures in a row. A failed detail read does not fail the board.
- **Without details, the link's place is used**: the part after `/job/` when another part follows it. A stated location stays.
- **A detail address is built only on the board's own host**, from a path under `/job/` with no `..` part, `?`, `#`, backslash, space or control character.
- **Places are judged one by one.** A location is split at ` · `, `;`, `|` and line breaks. It passes when one place is wanted and not excluded. A saved city and state, state, country or "Remote, country" matches the ways boards write it; anything else matches its words, without case, accents or punctuation. A two-letter state code is only a state, and counts in a location only in capitals.
- **Each place is read on its own, then compared.** Its words are split where "or", "and", "/" and lists join several places, and each part gets its states, provinces and countries from its own words only, with codes before or after the town. A code set apart by punctuation outranks a state's name. The full table is in [screening](../screening.md).
- **Feed text is bounded before it is read.** A detail reply holds at most 1 MiB, and what is kept of it is cut. The rules read only the start of a long location and of each place, because comparing takes longer the longer the text is.
- **What is saved starts with the places somebody wants**, cut at a whole place to 500 characters. The dashboard puts the signed-in person's places first.
- **A read without a description keeps the saved one.**

## Why

The description and the places come in one reply, so the description costs no extra request. Reading details only for promising jobs keeps the requests to a few hundred a pull. Keeping a job whose place is unknown is what filled the board with wrong jobs, so the link's place decides when the details cannot be read.

## Consequences

- A job in several places whose link names an unwanted one is left out until a later pull reads its details.
- Some two-letter codes are ambiguous: "Bangalore, IN" reads as Indiana and matches "United States". It never matches a saved city and state for another city. Fixing this needs a list of world cities.
- A state's name counts wherever it stands, so "Austin Texas" is in Texas. A town named after a state with nothing else to say so ("Washington Township") reads as the state. The few towns the rules know by name are listed in the code; there is no list of world cities.
- The reply's shape was seen once, on one public board (2026-12-24). It is not a documented API and may change. A reply without `jobPostingInfo` counts as a failed read.
