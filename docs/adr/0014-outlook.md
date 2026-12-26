# 14. Outlook mailbox

**Status:** Accepted, 2026-12-21

## Decision

The mailbox is Outlook, reached through Microsoft Graph. Never request `Mail.Send`.

## Why

It is the user's mailbox. Graph separates creating a draft (`Mail.ReadWrite`) from sending (`Mail.Send`), so draft-only is enforced by permission ([create message](https://learn.microsoft.com/en-us/graph/api/user-post-messages), checked 2026-12-21).

## Consequences

It needs an app registration with Microsoft. Whether the account is personal or work changes how that is set up, and a work account may need an administrator's consent.
