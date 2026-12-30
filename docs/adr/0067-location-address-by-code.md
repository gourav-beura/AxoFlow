# ADR-0067: Code places location, street, a bare address and the postal code

Status: Accepted (2026-12-30)

## Context

[ADR-0064](0064-fill-the-whole-form.md) placed location when the label was one of a short list. `Address` was not on that list, so an Address combobox was left for the person and an Address text box went to the Writer, who is not given the street. Street and postal code were on the profile and were never typed. A location native select was left. A location combobox that already showed options was Asked, so code would not search.

## Decision

1. **Location labels stay a short exact list**, and an Address, home address, current address or mailing address combobox or select is a location choice. An empty location combobox is still searched with the city, then `"{city} {region}"`.
2. **A native location select chooses the city** when exactly one option matches. Two matches leave the field.
3. **A location combobox that already shows options** chooses the city when exactly one shown option matches. Otherwise it is searched. If that search finds nothing, the Writer may still answer from the shown options, as it could when such a box was Asked. A location search that showed no options still does not go to the Writer after a miss.
4. **Street labels** (`street`, `street address`, `address line 1`, `address 1`) take the profile street. A bare `address`, `home address`, `current address` or `mailing address` text box takes street, city, region and postal code when the form has no separate city or location field; otherwise it takes the street. `Address Line 2` stays the person's. `email address` is not a street box.
5. **Postal code, ZIP and ZIP code** take the profile postal code.
6. **Models still see no street and no postal code**, including the Reviewer and Approver checks. A missing street or postal code is left with a profile reason; the Writer is not asked to invent one.

No Enter, no JavaScript value set, no wider host list, no new dependency, and no schema change. Timeout retry and `City of` matching stay with the city-search job. No search-versus-menu report field is added.

## Why

The street and postal code are contact values. Placing them by code fills the form without sending those values to a model. Choosing one matching city on a select or a shown list keeps unique-match safety. Searching when the shown list is not a unique city keeps a location search from becoming Ask only because open showed recent places. The Writer fallback after a failed search keeps a fixed employer Location menu from regressing silently.

## Consequences

- A form that uses an Address combobox for street autocomplete will skip rather than type a street, which is safer than sending the street to a model.
- The test environment's deterministic Needs you fixture must still fail after these placements. This job does not edit that harness. If the fixture used Address, street or postal code as the unanswered field, that work must keep a field that still needs the person.
