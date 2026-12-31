# You can pick a search result on a held form

Status: Accepted (2026-12-31). The ADR number is assigned at landing, from the next free number on the latest `dev` after the four preview pages. Do not use 0073.

## Context

[ADR-0069](0069-fill-missing-answers.md) lets you fill empty text and choice fields on a held Needs-you form. A location or school search that chose nothing stayed listed with its reason. [ADR-0072](0072-share-live-control.md) added shared control.

## Decision

1. **A left search box gets a card** with a query input, **Show matches**, and then the option texts the live page returned. A pick fills the card. **Fill these** then chooses that option. A guessed string that was not picked is refused.
2. **Show matches** types the query, reads the `role=option` texts, and clicks none. Blocks stay on. The location autocomplete `GET` stays allowed.
3. **Fill these** types the same query if needed and clicks the picked option by the same option-click rules: read the list again if it moved, never force a click, never press Enter. If that text is gone, the field stays empty and the Live tab says why.
4. **The same hold and switch.** Fill these and Show matches are refused while the fill is taken over or in shared control. Take over and Take control wait while either runs. Answers, queries and result lists stay in memory and are not saved or logged.
5. **No schema change and no new dependency.**

## Consequences

The person can finish a search field on the held form before take-over. City-search match rules for the agent are unchanged.
