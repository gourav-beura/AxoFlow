# Product

## Goal

Apply to suitable jobs with as little manual work as possible, truthfully, and always know where the search stands.

## The story

You are a candidate who needs help finding jobs.

1. **It finds openings.** Every day it searches job boards and company career pages. You can also send any career page or posting you come across. LinkedIn is a minor source at most: it fights bots, so nothing here logs into it or drives it, and LinkedIn jobs are guided.
2. **It applies every day, at a time you set.** It works through the approved queue up to a daily cap, and the dashboard updates as it goes.
3. **You watch it on a board.** Every job is a card on a Kanban board, from found to replied, and a card shows what is happening to it now. Click a card to open that application. While its form is being filled, you watch it filled live.
4. **You can fill one together.** Paste a job link. If the platform is supported, the agent fills it while you watch and take over where needed. If not, it guides you: it reads the questions, drafts the answers, and you fill the form yourself.
5. **It keeps track.** It follows every application's replies in your mailbox. You can open a reply and read it. Each day it tells you where the search stands.
6. **It writes cold emails.** Paste the text of a LinkedIn profile and get a draft email written from your own profile. You send it. Your own LinkedIn profile is saved from its PDF export.

Forms are filled in plain Chromium on the server ([ADR-0062](adr/0062-live-filling.md)). Nothing hides that it is automated, so some sites may refuse it, and you then apply in your own browser.

## Where each part stands

| Part | Where | Status |
|---|---|---|
| Finds openings daily | Ingest loop, [job sources](job-sources.md), [screening](screening.md) | Company boards built, web search designed |
| Send any link or page | [intake-link](../hermes/skills/intake-link/SKILL.md) | Designed |
| Applies daily at a set time | Apply loop | Designed |
| Cover letter written, checked and approved by you | [ADR-0061](adr/0061-writer-and-reviewer.md) | Built |
| Kanban board, live card | Dashboard | Designed |
| The whole Greenhouse form filled and checked while you watch | [ADR-0064](adr/0064-fill-the-whole-form.md) | Built. AxoFlow submits nothing |
| Take over the form and submit it yourself | [ADR-0065](adr/0065-take-over.md) | Built. Not tried on a real form |
| Fill together, guided for other platforms | [ADR-0010](adr/0010-guided-mode.md) | Proposed |
| Tracks replies, daily digest | Reply watch, Tracker, Digest | Designed |
| Cold-email drafts, saved profile | [ADR-0011](adr/0011-outreach-drafts.md) | Proposed |

## Four roles

| Role | Does |
|---|---|
| Scout | Finds employers and openings that match the criteria |
| Applier | Prepares and submits applications, or guides you through one |
| Tracker | Follows replies, keeps status current and tells you where things stand |
| Outreach | Drafts cold emails from a profile you share |

## First version

Greenhouse and Ashby, starting in dry run. Any other link is guided.
