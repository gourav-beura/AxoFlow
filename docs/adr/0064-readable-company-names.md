# ADR-0064: A pulled job shows the company name its board sent, or else a tidied web name

Status: Accepted (2026-12-27)

## Context

The board list (`packages/db/seed/job-boards.csv`) holds only each board's web name, such as `adaptivesecurity` or `abby-care`. Every feed reader copied it into the job's company, so people read web names, and a letter greeted "Dear abby-care team,". No feed reader, and no test fixture, read a company name, so nothing in the code showed whether a board sends one. Public documentation was checked for Greenhouse, Lever and Ashby (see the spec's table): Greenhouse's job list may carry `company_name`, Lever's and Ashby's documentation lists none, and Workday's name was not used.

The stored company is part of a posting's identity: the unique key on platform, company and requisition ID, the take-over of a posting by another board, and the digest that says whether a match score is older. Writing a readable name into it would disturb those, and could lead to paid re-scoring.

## Decision

1. **A new column, `postings.company_name`** (migration 0010, nullable, 1 to 200 characters), holds the name the board sent. `company` stays the board's web name and keeps the identity.
2. **The shown name is worked out where a job is read.** A pulled posting (source `company board`) shows its sent name, or else its web name tidied: split at `-`, `_` and white space, capitalise the first letter of each part, `ai` becomes "AI", a dot does not split. A job added by hand shows its stored company exactly. The rule is in the core (`axoflow_pipeline::company`); the adapter calls it in `Posting::shown_company`.
3. **Sent names are cleaned, checked and limited.** Control characters and byte-order marks are dropped, and runs of white space become one space. A name that holds a character that does not show (bidirectional overrides, zero-width and other format characters), a link, an email address, a phone number or a placeholder is treated as none, and so is a blank or longer than 200 characters name (the read stops once the limit is passed). The check is the letter's own code checks (`axoflow_pipeline::letter::code_findings`). A one-word name that is a host with no path, such as `Booking.com`, `monday.com` or `C3.ai`, is a brand and is kept; the letter's link check then takes it as its own name. A longer name that holds a host, such as `Acme evil.example`, gets no such exemption and is treated as none. The job then shows the tidied web name.
4. **A later read keeps the saved name** when it sends none. A take-over by another board (`TAKE_OVER`) replaces it with that board's name, or with none.
5. **The readable name is used in what a person reads and in cover letters**: the API, the tools server's board, the letter's greeting, the posting block the Writer and Reviewer see, and the letter's link check. **Match scoring keeps the stored name**, so no score turns older.
6. **Excluded companies** match either the web name or the sent name.
7. **Only the requests the searches already make are sent.** Greenhouse's job list is read as before, with one more field read from its reply.

## Why

A readable name is what a person and a letter need, and the identity and score digests need the stored web name. Keeping both, and tidying when the job is read, means existing jobs change at once and a better rule later needs no migration. A tidied web name such as "Adaptivesecurity" is accepted for now; a list of correct names is left for a later decision.

## Consequences

- A letter already written for a pulled job may show "posting changed", because the company it was written for differs from the one now sent.
- Workday's `hiringOrganization.name` is not used: it is unconfirmed and can be a legal entity.
