# Hermes

Skills the running Hermes agent uses as orchestrator. Skills for coding agents working on this repo are in `.agents/skills` instead. The loops are described in [ARCHITECTURE.md](../ARCHITECTURE.md).

| Skill | Run by | Does |
|---|---|---|
| [prepare-applications](skills/prepare-applications/SKILL.md) | Cron | Scouts, writes and reviews |
| [apply-job](skills/apply-job/SKILL.md) | Cron | Fills and submits approved applications |
| [track-applications](skills/track-applications/SKILL.md) | Cron | Follows replies |
| [intake-link](skills/intake-link/SKILL.md) | Your message | Handles a link or text you send |
| [draft-outreach](skills/draft-outreach/SKILL.md) | Your message | Drafts a cold email from profile text |

All five are drafts: the tools they describe are not built.

## Setup

Add this folder to `~/.hermes/config.yaml` on the host:

```yaml
skills:
  external_dirs:
    - /path/to/AxoFlow/hermes/skills
```

The AxoFlow MCP server goes in the same file under `mcp_servers` once it exists. Give the cron jobs no shell.
