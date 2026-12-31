# ADR-0069: You can fill the missing answers on a held form before take-over

Status: Accepted (2026-12-30)

## Context

[ADR-0065](0065-take-over.md) holds a finished form for 30 minutes so you can take it over. The Live tab still listed empty fields as plain text, and the only way to finish them was take-over or your own browser. Search pick from live results is a later job. The ADR number is assigned at landing.

## Decision

1. **On a held finished Needs-you fill that you have not taken over, the Live tab shows a card for each empty text, long text, select, radio, checkbox, or menu whose options were already read.** Search boxes get a pick card in [the search-picks ADR](pick-search-results.md). File boxes and follow-ups that do not apply get no card. Required cards come first; optional empty cards sit behind a disclosure.
2. **Fill these** puts only the keys you answered into that same browser. A choice card has no free-text input: a few options are selectable buttons, more than six use a dropdown, a lone checkbox is a checkbox, and long text is a textarea. The answers are not saved to the profile, the application-answers list, or any other store.
3. **The worker has one person-fill door.** It accepts a plan only while the fill is held `done` and not taken over, fills those keys with the same choose rules and the same foreign-text rule, rereads, and returns to `done`. A combobox with no options is not queued. A CAPTCHA during that fill stays `needs_you`; clearing it does not type again. Take-over and that door cannot both enter: the fill leaves `done` before the first await. The body is at most 256 KiB.
4. **Take-over stays one-way.** After Take over, missing-answer fill is refused. While Fill these runs, Take over is refused. Unsent drafts are discarded if you confirm Take over.
5. **No-submit stays on** for every browser you have not taken over. No Writer, Reviewer or Approver call runs on your answers. When every required field is filled, the Live tab says the form is complete and offers Take over to review and submit. It does not call the form Approver-approved.
6. **No schema change and no new dependency.** Values live in the fill's memory, as today's answers do.

## Consequences

Search pick from live results is [the search-picks ADR](pick-search-results.md). The 30-minute hold is take-over's; a Fill these in progress is not cut off by that close.
