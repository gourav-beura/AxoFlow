# Deploy

CI and the two sites are described in [ADR-0030](adr/0030-axoflow-path-urls.md). Which tree each environment publishes is in [ADR-0039](adr/0039-both-sites-react-dashboard.md).

| Event | What runs | Where |
|---|---|---|
| Pull request | `npm run check` | GitHub-hosted Ubuntu runner |
| Push to `dev` | Check, then deploy the site and the dev backend (below) | [dev](https://cephilab.tail6bc98a.ts.net/job-dev/) |
| Push to `main` | Check, then deploy | [prod](https://cephilab.tail6bc98a.ts.net/jobs/) |

Both URLs work only on the tailnet. `/job-dev` and `/jobs` redirect to those trailing-slash addresses. The `dev` site at `/job-dev/` and the `prod` site at `/jobs/` both serve the sample-data [React dashboard](../apps/dashboard/AGENTS.md) built so far (`packSite` stamps `site: "dashboard"`). A pack runs the Vite production build with `base` set to that environment's path so assets and client routes match the browser path after Forgejo nginx strips the prefix. Local `npm run dev --workspace @axoflow/dashboard` stays at `/`.

## One-time host setup

On cephi-server, from a checkout of this repo:

```bash
bash deploy/host-setup.sh
```

That starts the two site containers, joins them to the Forgejo Docker network, and adds `/job-dev/` and `/jobs/` to the existing nginx on `:443`. It leaves `/git/`, `/errors/` and `/analytics` alone.

## One-time GitHub and Tailscale setup

1. `dev` is the branch pull requests merge into. Keep `main` as prod.
2. In Tailscale, add `tag:ci` and a grant from `tag:ci` to `tag:axolab` on TCP 22. Create a federated identity with Auth Keys write, limited to `tag:ci`.
3. Add a deploy key for `cephi@cephilab`. Put the private key in `CEPHI_SSH_KEY`, and the server host keys in `CEPHI_KNOWN_HOSTS`.
4. Add repository secrets `TS_OAUTH_CLIENT_ID` and `TS_AUDIENCE` from the federated identity.
5. Create GitHub environments `dev` and `prod`.

The deploy job fails until those secrets exist. Pull request checks do not need them.

## Dev backend on cephi-server

The tools server and its Postgres run on cephi-server for `dev` only. Hermes on the ZBook calls `board` and `step` at `https://cephilab.tail6bc98a.ts.net:8444/mcp` with the dev token. The decision and the values are in [ADR-0040](adr/0040-backend-on-cephi-server.md) and `deploy/backend-env.sh`. Prod is not set up yet.

| Piece | Dev |
|---|---|
| Tailnet address (Tailscale Serve, not Funnel) | HTTPS port 8444 |
| Backend, on the server's loopback | `127.0.0.1:8111` |
| Postgres, on the server's loopback | `127.0.0.1:8121` |
| Containers | `axoflow-backend-dev`, `axoflow-db-dev` |
| Database volume (external, kept by `docker compose down -v`) | `axoflow-db-dev` |
| Folder | `/home/cephi/axoflow/dev/backend/` |

### The one-time setup, by hand

Nobody else does these steps. CI does not create secrets, change Tailscale, install the scripts or add the cron entry.

1. On cephi-server, from a checkout of the branch, run `bash deploy/backend-setup.sh dev`. It prints the plan and changes nothing. Read it.
2. Run `bash deploy/backend-setup.sh dev --apply`. That is the approval for the server changes it listed. It generates the token and the database password, writes `db.env` and `backend.env` (mode 600), copies the scripts, creates the volume, adds the nightly cron entry and asks Tailscale for HTTPS 8444. It prints no secret. Run it again to see that it keeps the secrets and adds no second cron entry.
3. In the Tailscale admin page, let only the ZBook reach `tag:axolab` on TCP 8444, and remove or narrow every wider rule that also covers that port. Rules only add access, so a new narrow rule does not cancel a wide one. Do not give `tag:ci` this port.

   ```json
   {
     "src": ["<ZBOOK_TAILSCALE_IP_OR_NAME>"],
     "dst": ["tag:axolab"],
     "ip": ["tcp:8444"]
   }
   ```

   To confirm that no wider rule remains, open the access controls in the admin page and search for `8444`, `443`, `*` and `tag:ci`. Every rule that matches TCP 8444 must name only the ZBook. The ZBook check below also proves it from the other side.
4. Merge the pull request into `dev`, after steps 1 to 3. CI runs the deploy.
5. On the ZBook, copy `AXOFLOW_TOOLS_TOKEN` from `/home/cephi/axoflow/dev/backend/backend.env` into Hermes' own configuration, with the address above and a timeout above 240 seconds. Hermes' MCP key names are in `hermes/README.md`. Do not paste the token into a chat or a commit.
6. Run the server checks in the table below, from the ZBook and from one other tailnet device.

### What CI does on a push to `dev`

After `npm run check` and `npm run check:deploy` pass, the `deploy-backend` job builds the image on the GitHub-hosted runner, joins the tailnet as `tag:ci`, and sends the image (`docker save`, gzipped) and a SHA-256 manifest of the five deploy scripts over the existing SSH connection, which checks the host key strictly. It then runs `backend-deploy.sh dev <commit>` on the server. That script:

- refuses to run when the setup is not applied, or when the installed scripts or Compose file differ from the commit's copies (it then says to run `deploy/backend-setup.sh dev --apply` from that commit);
- loads the image and checks that it carries the commit;
- makes a pre-change backup when the database exists; a failed backup stops the deploy and leaves the running version alone;
- starts the new image, and succeeds only when the container carries the commit and an authenticated `tools/list`, sent with the tailnet host name, returns exactly `board` and `step`;
- on failure, starts the previous version again and checks it. It never restores the database. If the old version cannot run on the migrated database, the output names the pre-change backup and the restore command.
- keeps the current image and the one before it, and removes this app's other images.

The site's `deploy` job is unchanged and does not wait for the backend.

### Secrets, and how to replace one

- `db.env` holds the Postgres user, name and password. `backend.env` holds `DATABASE_URL`, `AXOFLOW_TOOLS_TOKEN`, `AXOFLOW_TOOLS_HOSTS`, the listen address and the station setting. Both are in `/home/cephi/axoflow/dev/backend/`, mode 600, owned by `cephi`.
- The database container does not receive the token. The token is not in the repo, the image, GitHub, a log or a command's arguments.
- The existing CI deploy key logs in as `cephi`, so whoever holds it can read these files. Restricting that key is a separate decision.
- To replace the token: edit `AXOFLOW_TOOLS_TOKEN` in `backend.env` to a new value of at least 32 letters and digits. The backend reads its environment file only when its container is created, so recreate it on the commit it runs:

  ```bash
  cd /home/cephi/axoflow/dev/backend && . ./backend-env.sh && axoflow_backend_load dev
  axoflow_compose "axoflow-backend:$(cat current-commit)" up -d
  ```

  Then update Hermes. The same recreate applies after any change to `backend.env`.
- A database password cannot be changed by editing `db.env` alone: the volume keeps the old one. Change it inside Postgres (`ALTER USER axoflow PASSWORD '...'`, run with `docker exec -it axoflow-db-dev psql -U axoflow`), then put the same value in `db.env` and in `DATABASE_URL` in `backend.env`, and recreate the containers as above.
- If `db.env` or `backend.env` is lost while the volume exists, setup stops. New credentials would not open the existing database. Restore the files from a backup of the server instead.

### Backups and restore

- `backend-backup.sh dev nightly` runs from `cephi`'s crontab at 03:17. Each deploy and each restore runs `pre-change` first. Files go to `/home/cephi/axoflow/dev/backend/backups/` (folder mode 700, files mode 600) in custom format.
- A file appears under its final name only when it is complete and `pg_restore --list` reads it. A failure removes the partial file and removes no older backup.
- The newest 14 nightly and 10 pre-change files are kept. Older ones are removed only after the new one succeeded.
- Restore: `/home/cephi/axoflow/dev/backend/backend-restore.sh dev /home/cephi/axoflow/dev/backend/backups/<file>`. It checks the file first. A damaged or missing file stops it with nothing changed. Otherwise it takes a safety backup, stops the backend, restores into a new database, renames the current database to `axoflow_replaced_<stamp>` (kept, so drop it by hand when it is no longer needed), and starts the backend.
- The backups sit on the same server as the database. They cover a bad migration or a mistake, but not losing the server or its disk. That is accepted for dev, which holds test data only. Before prod holds real applications, a copy must go to another machine.

### Turning the address off

Run `tailscale serve --https=8444 off` on cephi-server, and remove the Tailscale rule for port 8444. The site and the Forgejo entries on `:443` are not touched by any of these steps.

### Server checks, with the expected answers

Run from the ZBook unless it says otherwise. Replace the token with the value in `backend.env`, and keep it out of shared shell history.

| Check | Command | Expected |
|---|---|---|
| The endpoint answers with the token | `curl -sS -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" --data '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' https://cephilab.tail6bc98a.ts.net:8444/mcp` | A JSON answer naming `board` and `step` |
| Without the token | the same command without the `Authorization` header | HTTP 401 |
| Another device is refused | the first command from a second tailnet device that is not the ZBook | a connection failure or HTTP 403, never a tool list |
| Hermes sees the tools | Hermes' MCP tool list | `board` and `step` |
| One step completes | `step` with `{"queue":"prepare"}` from Hermes | `result` is `moved` or `nothing_waiting` |
| The containers are up (cephi-server) | `docker ps --filter name=axoflow-` | `axoflow-backend-dev` and `axoflow-db-dev`, both Up |
| The nightly backup ran (cephi-server, next morning) | `ls -l /home/cephi/axoflow/dev/backend/backups/` | a `nightly-...dump` file, mode `-rw-------` |
| The containers return after a reboot (cephi-server) | reboot, then `docker ps` | both containers Up again |
| The :443 entry is unchanged (cephi-server) | `tailscale serve status` | the Forgejo, GlitchTip and Umami entries as before, and the new 8444 entry |

### What the tests prove, and where

The Mac runs the fast tests in `npm run check` and the container checks in `npm run check:deploy`. They prove the host setting and its refusals, the image's user, label and build, that the backend answers `board` and `step` with the tailnet host name, that data survives replacing the containers, the backup, the pruning, the restore, the failed-deploy rollback and the failed-backup refusal, and that setup prints a plan without `--apply`. The container checks run the backend in the database container's network, because Docker Desktop's host mode is not the server's.

Only the server proves the rest: the image on the server's processor, Tailscale Serve passing 8444 to the backend and keeping the host name, the ZBook getting an answer with the token and 401 without it, another tailnet device being refused, Hermes listing the tools, the cron entry producing a file, and the containers returning after a reboot. The table above lists them.
