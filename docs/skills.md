# Skill map

What each part needs to know how to do, and where that knowledge lives.

## Kinds

| Kind | Lives in | Read by |
|---|---|---|
| Loop skill | `hermes/skills/` | Hermes, to run a loop |
| Station skill | `packages/pipeline/prompts/` | One station agent, as part of its pack |
| Repo skill | `.agents/skills/` | Coding agents working on this repo |

## Map

| Skill | Kind | Used by | Status |
|---|---|---|---|
| [Prepare applications](../hermes/skills/prepare-applications/SKILL.md) | Loop | Hermes | Written |
| [Apply](../hermes/skills/apply-job/SKILL.md) | Loop | Hermes | Written |
| [Intake a link](../hermes/skills/intake-link/SKILL.md) | Loop | Hermes | Written |
| [Track applications](../hermes/skills/track-applications/SKILL.md) | Loop | Hermes | Written |
| [Draft outreach](../hermes/skills/draft-outreach/SKILL.md) | Loop | Hermes | Written |
| [Scout](../packages/pipeline/prompts/scout.md) | Station | Scout | Written |
| Write like a person | Station | Writer, Outreach writer, Tracker | To write |
| Answer form questions | Station | Writer | To write |
| Review a brief | Station | Reviewer | To write. Cover letters are reviewed by an instruction in `packages/resume` ([ADR-0061](adr/0061-writer-and-reviewer.md)) |
| Read an unfamiliar form | Station | Page reader | To write |
| Fill an unfamiliar form | Station | Filler agent | To write |

## What the new skills cover

- **Write like a person:** your own voice, taken from samples you provide. Plain and specific, with no stock phrases. It changes wording, never facts.
- **Answer form questions:** work out what a question is really asking, answer from the profile and answer bank, match the field's type and length limit, and say "unknown" when the facts are not there.
- **Fill a form:** known platforms are filled by code, not a skill ([ADR-0005](adr/0005-fixed-code-apply-worker.md)). The skill is only for forms the code cannot handle, and the gate still applies.

## Who starts agents

The code does. `step` calls the station agent a job needs, and may run several jobs' preparing steps at once. Hermes does not spawn its own sub-agents for stations ([ADR-0007](adr/0007-agent-per-station.md)), so no skill is needed for it.
