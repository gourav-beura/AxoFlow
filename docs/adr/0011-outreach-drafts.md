# ADR-0011: Cold emails are drafts, and LinkedIn is not driven

Status: Proposed

## Decision

- A cold email is a draft. You paste the text of a person's LinkedIn profile, or of any page about them. The Outreach writer drafts the email from it, your profile and, if you name one, a job. Code saves it as an Outlook draft ([ADR-0014](0014-outlook.md)) and you send it yourself.
- Nothing logs into LinkedIn or drives it in a browser, CloakBrowser included. Your own profile is saved from LinkedIn's PDF export, not read from the site.
- The To address is left for you unless you give one. Looking addresses up needs a paid service, so ask first.

## Why

- AGENTS.md forbids automating a LinkedIn account. It is the account the job search runs on, and LinkedIn can restrict an account that automates. A browser that is harder to detect lowers the chance of being noticed. It does not remove the risk.
- Draft-only comes from never requesting permission to send, and sending email is an ask-first action.
- A cold email is read by a stranger. A draft you read before sending is the check against a wrong claim about you.

## Consequences

- You supply the profile text. The agent cannot open a profile from a link alone.
- Fact check runs on the draft: claims about you must come from your profile.
- To drive LinkedIn anyway, change the rule in AGENTS.md first and record why in a new ADR.
