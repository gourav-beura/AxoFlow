# Hermes

Skills the running Hermes agent uses as orchestrator. Skills for coding agents working on this repo are in `.agents/skills` instead. The loops are described in [ARCHITECTURE.md](../ARCHITECTURE.md).

| Skill | Run by | Does |
|---|---|---|
| [prepare-applications](skills/prepare-applications/SKILL.md) | Cron | Scouts, writes and reviews |
| [apply-job](skills/apply-job/SKILL.md) | Cron | Fills and submits approved applications |
| [track-applications](skills/track-applications/SKILL.md) | Cron | Follows replies |
| [intake-link](skills/intake-link/SKILL.md) | Your message | Handles a link or text you send |
| [draft-outreach](skills/draft-outreach/SKILL.md) | Your message | Drafts a cold email from profile text |

Prepare runs on the tools server's `board` and `step`, with stand-in stations. The other four are drafts: their tools are not built.

## Setup

Add this folder to `~/.hermes/config.yaml` on the host:

```yaml
skills:
  external_dirs:
    - /path/to/AxoFlow/hermes/skills
```

The AxoFlow tools server is the MCP endpoint at `http://127.0.0.1:8787/mcp` (set `AXOFLOW_TOOLS_ADDR` if it differs). Add it under `mcp_servers`, send the token from `AXOFLOW_TOOLS_TOKEN` as a `Bearer` header, and raise its timeout above 240 seconds. Check the key names against Hermes' MCP documentation. Give the cron jobs no shell.
