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

The AxoFlow tools server is the MCP endpoint. The dev backend on cephi-server is at `https://cephilab.tail6bc98a.ts.net:8444/mcp`, reached through Tailscale, and only the ZBook may connect to that port ([ADR-0040](../docs/adr/0040-backend-on-cephi-server.md)). On the Mac it is `http://127.0.0.1:8787/mcp` (set `AXOFLOW_TOOLS_ADDR` if it differs). Add it under `mcp_servers`:

```yaml
mcp_servers:
  axoflow-dev:
    url: "https://cephilab.tail6bc98a.ts.net:8444/mcp"
    headers:
      Authorization: "Bearer <AXOFLOW_TOOLS_TOKEN from the server's backend.env>"
    timeout: 300
```

The token is the value of `AXOFLOW_TOOLS_TOKEN`. `timeout` is in seconds and must be above 240, because a step can run for up to 4 minutes. Give the cron jobs no shell.

## Running the tools server

The program is `apps/backend` (`axoflow-backend`). Run it from the repo root on the host, with the settings in the shell. It does not read the `.env` file: `.env.example` is a template, and its values must be exported before the command runs, for example with `set -a; . ./.env; set +a` from a file you have filled in (never commit it).

| Setting | Meaning |
|---|---|
| `DATABASE_URL` | Postgres at an IP address, such as `postgres://user:password@127.0.0.1:5432/axoflow` |
| `AXOFLOW_TOOLS_TOKEN` | At least 32 characters. Hermes sends it as `Bearer` |
| `AXOFLOW_TOOLS_ADDR` | Loopback only. Default `127.0.0.1:8787` |
| `AXOFLOW_TOOLS_HOSTS` | Extra `Host` names to accept, comma-separated, each with an optional port. The dev server uses `cephilab.tail6bc98a.ts.net:8444`. Empty keeps only the loopback names |
| `AXOFLOW_STATIONS` | Must be `stand-in` for now |

```bash
cargo run -p axoflow-backend -- serve
```

`serve` applies the migrations, then serves until Ctrl-C. It refuses to start, and names the setting, when one is missing or invalid.

Until the dashboard exists, the same program sets up jobs and the controls. Each command needs `DATABASE_URL` and applies the migrations first:

```bash
cargo run -p axoflow-backend -- add --platform greenhouse --company "Acme" --title "Senior Engineer" --url https://boards.greenhouse.io/acme/jobs/1
cargo run -p axoflow-backend -- pause 42        # or: pause --all
cargo run -p axoflow-backend -- resume 42       # or: resume --all
cargo run -p axoflow-backend -- cap 60
```

Quote values that have spaces. `board` on the endpoint shows the result.

With `ANTHROPIC_API_KEY` set, the backend also writes and reviews cover letters for the jobs you press Apply on, and `step` runs the same Writer and Reviewer on them ([ADR-0061](../docs/adr/0061-writer-and-reviewer.md)).

`add` and `add-test-jobs` act for the first account. `board` and `step` see every account's jobs that are not held, and the held jobs you pressed Apply on while their letter is written or checked. The other jobs AxoFlow finds are held, so Hermes does not see or move them ([ADR-0051](../docs/adr/0051-job-ingest.md), [ADR-0061](../docs/adr/0061-writer-and-reviewer.md)). Hermes needs no account. A forgotten dashboard password is reset with `reset-code <email>` ([deploy](../docs/deploy.md#a-forgotten-password)).
