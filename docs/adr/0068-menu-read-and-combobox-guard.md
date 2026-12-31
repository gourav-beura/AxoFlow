# ADR-0068: A late menu is read once more, and a text plan on a combobox is refused

Status: Accepted (2026-12-30)

## Context

[ADR-0064](0064-fill-the-whole-form.md) opens each combobox and stores the `role=option` texts of the list that input names. A static menu whose options arrive after `menuWait` is stored with no options, so code never plans that menu. A text plan sent to a combobox can type into the box and report `filled` while no option was chosen. Core already refuses Writer text unless the control is an input or a textarea; the worker still typed if a plan sent `value`.

Search versus menu is still inferred from whether opening showed options. A new report field for that classification was not accepted. Location combobox behaviour belongs to a later job.

## Decision

1. **One extra menu read.** When the first open of a combobox finds no options, the worker opens that same menu once more, with the same `menuWait`. A second empty read leaves `options` empty. `menuWait` is not lengthened. A field whose options were already read keeps them.
2. **A text plan on a combobox is refused.** The worker does not type that text. The field is `could_not_fill`. A chosen option is left as it was. A plain input still takes a text plan. Search, exact and choose plans on a combobox are unchanged.
3. **No new report field.** Classification stays inside the worker. The report shape does not change.

Clicks, ARIA option reads, host lists, Enter, and JavaScript value setting stay as ADR-0064 left them.

## Why

A late static menu can still be planned once its options are read. Typing into a combobox must not look like a successful choice.

## Consequences

- An ordinary menu that is still empty after the second read stays with the person, as before.
- A search box that shows nothing until a query is typed still has no options after the extra read, so a search plan can still fill it.
- Location labels, street placement, native location selects, timeout retry and `City of` matching are not changed here.
