# Deploy

The path URLs are described in [ADR-0030](adr/0030-axoflow-path-urls.md), the prod site in [ADR-0039](adr/0039-both-sites-react-dashboard.md), and the `/job-dev/` redirect in [ADR-0050](adr/0050-job-dev-redirects-to-the-dev-app.md).

| Event | What runs | Where |
|---|---|---|
| Pull request | One job each, run in parallel: repo rules, format, lint and type check, JavaScript tests, Rust tests and the container checks (`npm run check:deploy`). The test jobs report coverage in the run summary (no minimum). The deploy jobs wait for all six | GitHub-hosted Ubuntu runner |
| Push to `dev` | Check, then deploy the dev backend with its dashboard (below) and check the `/job-dev/` redirect | [dev](https://cephilab.tail6bc98a.ts.net/job-dev/), which leads to port 8446 |
| Push to `main` | Check, then deploy | [prod](https://cephilab.tail6bc98a.ts.net/jobs/) |

Both URLs work only on the tailnet. `/job-dev/` is not a site: it answers 302 to the dev app at `https://cephilab.tail6bc98a.ts.net:8446/`, keeping the path and query. That app reads the API and shows no samples, and only the devices the 8446 rule allows can open it. `/jobs` redirects to `/jobs/`, which serves the [React dashboard](../apps/dashboard/AGENTS.md) on invented samples, with a "Sample data" label on every page and no API (`packSite` stamps `site: "dashboard"` and sets `VITE_AXOFLOW_DATA=samples` for its build). The pack runs the Vite production build with `base` `/jobs/`, so assets and client routes match the browser path after Forgejo nginx strips the prefix. Local `npm run dev --workspace @axoflow/dashboard` reads the API, at `/`, and needs the local backend ([API guide](../packages/api/README.md)); for samples locally, run `VITE_AXOFLOW_DATA=samples npm run dev --workspace @axoflow/dashboard` ([ADR-0042](adr/0042-dashboard-reads-the-api.md)).

## One-time host setup

On cephi-server, as `cephi`, from a checkout of this repo:

```bash
bash deploy/host-setup.sh
```

That starts the prod site container, joins it to the Forgejo Docker network, and adds the `/job-dev` redirect and `/jobs/` to the existing nginx on `:443`. It leaves `/git/`, `/errors/` and `/analytics` alone. Running it again is safe.

### Moving /job-dev/ from the sample site to the dev app

For a server that still serves the dev sample site ([ADR-0050](adr/0050-job-dev-redirects-to-the-dev-app.md)). The dev app already runs on 8446, so do this before the merge. `backend-setup.sh` need not run again for this change.

1. On cephi-server, as `cephi`, in the checkout of this repo, check out the pull request's commit:

   ```bash
   git fetch origin factory/job-dev-app && git checkout --detach FETCH_HEAD && git log -1 --oneline
   ```

   Expected: the last line is the pull request's newest commit.

   Then note what the other addresses answer:

   ```bash
   for p in jobs/ git/ errors/ analytics; do curl -sS -o /dev/null -w "$p %{http_code}\n" "https://cephilab.tail6bc98a.ts.net/$p"; done
   ```

   Expected: four lines, each with a status code. Keep them.
2. Run `bash deploy/host-setup.sh`. Expected: `changed /home/cephi/prog/forgejo/nginx/conf.d/forgejo.conf; the file before the change is ...` (keep that file name), then `nginx -t` passes, then `https://cephilab.tail6bc98a.ts.net/job-dev/ redirects to https://cephilab.tail6bc98a.ts.net:8446/`, and it exits 0. The container `axoflow-dev` is gone. It stops with a non-zero exit, and says why, when:
   - the `/job-dev` locations in the nginx file differ from the ones the repo installed: it changes nothing, so edit them by hand;
   - `nginx -t` fails: it puts the file back, does not reload and keeps the container;
   - the redirect check fails: it keeps the container, says what it got and names the backup. Running it again is safe.
3. On a device allowed on 8446, open `https://cephilab.tail6bc98a.ts.net/job-dev/` and log in. Expected: the address changes to port 8446 and shows the login screen, then the dashboard with no "Sample data" label. Run the command from step 1 again. Expected: the same four answers.
4. Merge the pull request into `dev`. Expected: CI deploys the backend, and its last step, "Check the /job-dev/ redirect", passes.

A push to `dev` from a branch without this change, between steps 2 and 4, fails its site `deploy` job, because the installed `ensure.sh` refuses `dev`. The sample site does not come back, and the backend job is not affected. A merge before step 2 still deploys the backend, and the redirect check fails with the command to run.

To undo the move, on cephi-server as `cephi`, in this order (the old location needs its container, or nginx cannot load):

1. Start the old container from the files left in `/home/cephi/axoflow/dev/`. Expected: `axoflow-dev` in `docker ps`.

   ```bash
   cd /home/cephi/axoflow/dev && AXOFLOW_HTTP_PORT=8101 AXOFLOW_CONTAINER=axoflow-dev docker compose -p axoflow-dev -f compose.yml up -d
   ```

2. Restore the nginx backup that step 2 of the move named. Its name may end in a time, so put the printed name in place of `BACKUP_NAME`. Later edits of the nginx file are lost, so compare the two first if it has changed since.

   ```bash
   cd /home/cephi/prog/forgejo/nginx/conf.d && cp BACKUP_NAME forgejo.conf
   ```

   Expected: no output. With the name not replaced, `cp` fails and the nginx file is unchanged.

3. `docker exec forgejo-nginx nginx -t`. Expected: `test is successful`.
4. `docker exec forgejo-nginx nginx -s reload`. Expected: `/job-dev/` shows the sample site again.

## One-time GitHub and Tailscale setup

1. `dev` is the branch pull requests merge into. Keep `main` as prod.
2. In Tailscale, add `tag:ci` and a grant from `tag:ci` to `tag:axolab` on TCP 22 and TCP 443. TCP 22 is the SSH publish. TCP 443 is the deploy jobs' HTTPS check on the tailnet URL: the `/job-dev/` redirect after a dev deploy, and `/jobs/release.json` after a prod deploy. Create a federated identity with Auth Keys write, limited to `tag:ci`.
3. Add a deploy key for `cephi@cephilab`. Put the private key in `CEPHI_SSH_KEY`, and the server host keys in `CEPHI_KNOWN_HOSTS`.
4. Add repository secrets `TS_OAUTH_CLIENT_ID` and `TS_AUDIENCE` from the federated identity.
5. Create GitHub environments `dev` and `prod`.

The deploy job fails until those secrets exist. Pull request checks do not need them.

## Dev backend on cephi-server

The tools server, its Postgres and its file store (MinIO) run on cephi-server for `dev` only. Hermes on the ZBook calls `board` and `step` at `https://cephilab.tail6bc98a.ts.net:8444/mcp` with the dev token. The same process serves the dashboard and its job list API at `https://cephilab.tail6bc98a.ts.net:8446`, behind an account and a password ([API guide](../packages/api/README.md), [ADR-0047](adr/0047-accounts.md)). The decision and the values are in [ADR-0040](adr/0040-backend-on-cephi-server.md) and `deploy/backend-env.sh`. Prod is not set up yet.

| Piece | Dev |
|---|---|
| Tailnet address for Hermes (Tailscale Serve, not Funnel) | HTTPS port 8444 |
| Tailnet address for the dashboard and its API ([ADR-0041](adr/0041-dashboard-address-and-login.md)) | HTTPS port 8446, the chosen devices, then an account |
| Tools listener, on the server's loopback | `127.0.0.1:8111` |
| Dashboard listener, on the server's loopback | `127.0.0.1:8131` |
| Postgres, on the server's loopback | `127.0.0.1:8121` |
| File store (MinIO), on the server's loopback ([ADR-0049](adr/0049-resume-files-in-minio.md)) | `127.0.0.1:8141`, console off, no Tailscale entry |
| Apply worker, on the server's loopback ([ADR-0062](adr/0062-live-filling.md)) | `127.0.0.1:8161`, no Tailscale entry |
| Containers | `axoflow-backend-dev`, `axoflow-db-dev`, `axoflow-minio-dev`, `axoflow-worker-dev` |
| Database volume (external, kept by `docker compose down -v`) | `axoflow-db-dev` |
| File store volume (external) | `axoflow-minio-dev` |
| Folder | `/home/cephi/axoflow/dev/backend/` |

### The one-time setup, by hand

Nobody else does these steps. CI does not create secrets, change Tailscale, install the scripts or add the cron entry. Do them in this order. Each step is for a server that has none of it yet; on a server where the tools endpoint is already set up, they add the dashboard address.

#### 1. Change the Tailscale policy

First, before you change anything, note what `/job-dev/`, `/jobs/`, `/git/`, `/errors/` and `/analytics` on `https://cephilab.tail6bc98a.ts.net` answer. The [server checks](#server-checks-with-the-expected-answers) compare with these answers.

Then, in the Tailscale admin page, before the server listens on anything new:

1. Take TCP 8446 out of the wide rule that covers every port of `tag:axolab` but 8444. In that rule's `ip` list, the two TCP entries become the three below. Keep its other entries, its sources and its destinations.

   ```json
   "ip": ["tcp:1-8443", "tcp:8445", "tcp:8447-65535"]
   ```

2. Keep one rule that lets only the ZBook reach TCP 8444, and add one that lets only the devices you open the dashboard from reach TCP 8446:

   ```json
   { "src": ["<ZBOOK_TAILSCALE_IP>"], "dst": ["tag:axolab"], "ip": ["tcp:8444"] },
   { "src": ["<CHOSEN_DEVICE_1_TAILSCALE_IP>", "<CHOSEN_DEVICE_2_TAILSCALE_IP>"], "dst": ["tag:axolab"], "ip": ["tcp:8446"] }
   ```

Rules only add access, so a new narrow rule does not cancel a wide one. Read every grant and ACL rule, not only the ones that show `8444` or `8446`. A rule matches a port when its port list has the port, a range that covers it such as `tcp:8000-9000` or `tcp:1-65535`, or `*`. A rule whose source is `*` or `autogroup:member` and whose destination covers `tag:axolab` also matches. Each rule that matches 8444 must name only the ZBook as its source, and each that matches 8446 only your chosen devices. Do not give `tag:ci` either port.

Add these to the policy's `hosts` and `tests`, so the admin page refuses a later change that opens 8446 again. Use your own devices' addresses in place of the placeholders:

```json
"hosts": {
  "dashboard-device": "<CHOSEN_DEVICE_1_TAILSCALE_IP>",
  "other-laptop": "<OTHER_PERSONS_LAPTOP_TAILSCALE_IP>"
},
"tests": [
  { "src": "dashboard-device", "proto": "tcp", "accept": ["tag:axolab:8446"] },
  { "src": "other-laptop", "proto": "tcp", "deny": ["tag:axolab:8446"] },
  { "src": "tag:ci", "proto": "tcp", "deny": ["tag:axolab:8446"] }
]
```

#### 2. Run the setup from the pull request's commit

1. On cephi-server, logged in as `cephi` (the user that owns these files and that CI connects as), from a checkout of the pull request's commit, run `bash deploy/backend-setup.sh dev`. It prints the plan and changes nothing. Read it.
2. Run `bash deploy/backend-setup.sh dev --apply`, still as `cephi`. That is the approval for the server changes it listed. When `backend.env` has no valid login, it asks on standard input for the one Tailscale login that may create the first account (for example `name@example.com`). On a new server it also generates the token and the database password and writes `db.env` and `backend.env` (mode 600). It writes the file store's credentials to `minio.env` (mode 600), adds the four `AXOFLOW_STORAGE_*` lines that `backend.env` does not have, and pulls the pinned MinIO image. It copies the scripts, creates the two volumes, adds the nightly cron entry, and asks Tailscale for HTTPS 8444 and 8446. It prints no secret and no login. A second run asks nothing and keeps everything.

Setup stops, changing nothing, when:

- 8111, 8121, 8131 or 8141 is used by anything but this backend, or 8161 by anything but the worker;
- 8444 or 8446 is used by anything but an HTTPS Serve entry that goes only to the backend: a TCP forward, another path, Funnel, or a program listening on any address;
- the login you type is missing or invalid (one `@`, no spaces, quotes, `$`, `#`, backslash, comma or `=`);
- the file store's volume exists but `minio.env` is missing, because new credentials would not open it.

If Tailscale refuses the Serve change at the end, setup says that it is not complete and what was done; run `--apply` again after fixing it.

Until step 3 is deployed, the running backend has no dashboard listener, so `https://cephilab.tail6bc98a.ts.net:8446` answers with a gateway error (502). That is expected.

#### 3. Merge the pull request into `dev`

CI runs the deploy.

#### 4. Give Hermes the token

On a new server, copy `AXOFLOW_TOOLS_TOKEN` from `/home/cephi/axoflow/dev/backend/backend.env` on the server into Hermes' own configuration on the ZBook. `hermes/README.md` has the entry: the address above, an `Authorization: Bearer` header carrying the token, and `timeout` above 240 seconds (Hermes times out a slow MCP tool after 300 seconds by default). Do not paste the token into a chat or a commit.

#### 5. Run the server checks

The [tables below](#server-checks-with-the-expected-answers), for both addresses.

### Turning on live filling

The worker fills employers' forms in Chromium ([ADR-0062](adr/0062-live-filling.md)). It runs as `axoflow-worker-dev` on its own network (`axoflow-worker-dev`, bridge `axoworker0`), published on `127.0.0.1:8161` only, with no Tailscale entry. Its folder is the backend's, and its only secret file is `worker.env`. It may use 6 processors and 8 GB. In this order, on cephi-server:

1. From a checkout of the pull request's commit, run `bash deploy/backend-setup.sh dev`, read the plan, then run it with `--apply`. It makes `worker.env` (mode 600) with the worker's token and the server's tailnet address, and adds `AXOFLOW_WORKER_URL` and `AXOFLOW_WORKER_TOKEN` to `backend.env`. If it says that `tailscale ip -4` gave no address, check Tailscale and run it again with `--apply`: the later run adds the address and keeps the token.
2. Install the firewall, once, from the same checkout:

   ```bash
   sudo bash deploy/worker-firewall.sh install
   ```

   Expected: `installed and applied`. It drops what the worker's network starts towards 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16, 100.64.0.0/10 and the server itself, and a systemd unit applies it again at every start. Without it the backend deploys and works, and the dashboard says filling is not set up.
3. Merge the pull request into `dev`. CI builds and sends both images. The deploy starts the worker after the backend is checked; a worker that does not start leaves the new version running and prints a warning.
4. Check, on cephi-server:

   ```bash
   sudo systemctl is-active axoflow-worker-firewall.service
   docker inspect --format '{{.State.Running}}' axoflow-worker-dev
   docker logs --tail 5 axoflow-worker-dev
   ```

   Expected: `active`, `true`, and `worker listening on 0.0.0.0:8161` with no `not ready` line after it. `not ready: walls` means the firewall is not applied or `AXOFLOW_WORKER_TAILNET_ADDRESS` in `worker.env` is empty. The worker checks again every 10 minutes, or at `docker restart axoflow-worker-dev`.

To turn filling off, `docker stop axoflow-worker-dev` (the next deploy starts it again), or remove the two `AXOFLOW_WORKER_` lines from `backend.env` and recreate the backend. `sudo bash deploy/worker-firewall.sh remove` takes the rules away; the worker then refuses to fill.

`AXOFLOW_DELEGATED_SUBMIT_MASTER` is the server master switch for a real delegated click ([ADR-0078](adr/0078-delegated-submit-gate.md), [ADR-0079](adr/0079-delegated-submit-click.md)). Leave it unset or `off`. Only `on` turns it on, and that needs Gourav's separate approval. Dry run does not need it. Landing the click job does not turn it on.

### Turning on accounts

For the deploy that adds accounts ([ADR-0047](adr/0047-accounts.md)), in this order. From step 3 until step 4 nobody can open the stored data; it is not lost.

1. Back up, on cephi-server: `/home/cephi/axoflow/dev/backend/backend-backup.sh dev pre-change`. The version before this one cannot run on the new database, so this backup is the way back.
2. From a checkout of the pull request's commit, run `bash deploy/backend-setup.sh dev --apply`. The deploy refuses to run with the older scripts.
3. Merge the pull request into `dev`. CI deploys.
4. At once, open `https://cephilab.tail6bc98a.ts.net:8446/` on a device signed in to Tailscale as the login in `AXOFLOW_DASHBOARD_LOGIN`, and create your account. That first account takes the stored profile, résumés and answers, and the jobs.
5. Check the Profile page: your details, your résumé's name and your answers are there.

### Turning on the file store

For the deploy that moves résumé files to MinIO ([ADR-0049](adr/0049-resume-files-in-minio.md)), in this order:

1. From a checkout of the pull request's commit, run `bash deploy/backend-setup.sh dev`, read the plan, then run it with `--apply`. It also makes `minio.env` and the store's volume and pulls the image. The deploy refuses to run with the older scripts.
2. Merge the pull request into `dev`. CI deploys: it makes the pre-change backup, starts MinIO, has the new image put and read back a file there, starts and checks the new version, then moves the PDFs out of Postgres.
3. Check that your résumé downloads and shows on the Profile page.

If the move fails, the new version stays up and the job fails. Run `docker exec axoflow-backend-dev /usr/local/bin/axoflow-backend move-resumes` again; it prints counts and row IDs only, and a second run moves what is left.

The version before this one cannot run on the migrated database. To go back, restore the pre-change backup this deploy made.

### A forgotten password

Check who is asking, then run this on cephi-server and give them the code. It works once, for 1 hour, on the login screen under "Use a reset code". A reset ends that account's sessions.

```bash
docker exec axoflow-backend-dev /usr/local/bin/axoflow-backend reset-code <their email>
```

### Letting another candidate in

1. In the Tailscale policy, add the candidate's device address to the `src` list of the rule for TCP 8446. If a `tests` entry denies that device 8446, remove it. Give them no other port.
2. They open the address and choose "Create an account". Their board stays empty until they save job titles under Profile, Application answers: the next search, at 6 AM, 12 PM or 6 PM Chicago time, then finds the jobs that match their answers.

### Changing the dashboard login

`AXOFLOW_DASHBOARD_LOGIN` only says who may create the first account, so changing it matters only while no account exists. Edit it in `backend.env` on the server, then recreate the backend container as under [Secrets](#secrets-and-how-to-replace-one). A restart is not enough: the container reads the file only when it is created.

### What CI does on a push to `dev`

After all six check jobs pass, the `deploy-backend` job builds the backend and worker images on the GitHub-hosted runner, joins the tailnet as `tag:ci`, and checks over the existing SSH connection that the server's setup marker and incoming folder exist. If they do not, the job fails and prints the command to run; if the SSH command itself fails, the job says so and shows SSH's message. Otherwise it sends the image (`docker save`, gzipped) and a SHA-256 manifest of the five deploy scripts, both named for the commit, with the host key checked strictly, and runs `backend-deploy.sh dev <commit>` on the server. That script:

- refuses to run when the setup is not applied, or when the installed scripts or Compose file differ from the commit's copies (it then says to run `deploy/backend-setup.sh dev --apply` from that commit);
- loads the image and checks that it carries the commit;
- makes a pre-change backup when the database exists, which means its data is in the volume: the database container is started first if it is not running, and a container that exists is not replaced before the backup. A failed or incomplete backup stops the deploy and leaves the running version alone;
- starts MinIO and has the new image put a small file there, read it back and compare it (`check-storage`). A failure stops the deploy before the new version is started;
- starts the new image, and succeeds only when the container carries the commit and an authenticated `tools/list`, sent with the tailnet host name, returns exactly `board` and `step`, and `/api/jobs` on the dashboard listener answers 403 without a Tailscale login and 401 with one and no session (the check creates no account);
- on failure, whether the new version cannot start or fails a check, says which check failed (for the dashboard, with the two HTTP codes it got), starts the previous version again and checks it by `board` and `step` alone (an image from before the dashboard has none), and says whether that worked. It never restores the database. If the old version cannot run on the migrated database, the output names this run's pre-change backup and the restore command; when no backup was made in the run, it says so. It records the version it started again, so a later restore starts that one.
- goes on if the SSH session drops or the job is cancelled, so it still checks the new version and goes back if it has to.
- keeps the current image and the one before it, and removes this app's other images;
- after the check, moves the PDFs still in Postgres to the file store (`move-resumes`). A failure leaves the new version running, fails the job and prints the command to run again.

The job's last step asks for `https://cephilab.tail6bc98a.ts.net/job-dev/` without following the redirect, and passes only on a 302 to `https://cephilab.tail6bc98a.ts.net:8446/`. Otherwise it fails and says that the backend is deployed and that `deploy/host-setup.sh` must be run on cephi-server.

The site `deploy` job runs for `main` only and does not wait for the backend.

Deploys, backups and restores take one lock, so only one runs at a time. A second one prints which process it waits for, and gives up after 10 minutes.

Docker Compose's messages can quote lines of `backend.env`, `db.env` and `minio.env`, so the scripts show them only in a terminal. A CI log gets the exit status and the command to run on the server. After editing one of these files by hand, check it there with `axoflow_compose "axoflow-backend:$(cat current-commit)" config --quiet` (the first line of the block below loads it). Without `--quiet` the command prints the secrets.

Changing the Postgres image to another major version is not an ordinary deploy: the new server does not read the old data directory, so it needs a dump and a restore planned for it.

### Secrets, and how to replace one

- `db.env` holds the Postgres user, name and password. `backend.env` holds `DATABASE_URL`, `AXOFLOW_TOOLS_TOKEN`, `AXOFLOW_TOOLS_HOSTS`, `AXOFLOW_DASHBOARD_LOGIN`, the listen address, the station setting, `AXOFLOW_PULL_JOBS` when the job pull is turned off, the four `AXOFLOW_STORAGE_*` settings, when calls are traced the three `AXOFLOW_LANGFUSE_*` settings ([Langfuse](#langfuse)), when errors and page views are reported `GLITCHTIP_DSN`, `UMAMI_URL` and `UMAMI_WEBSITE_ID` ([Error and usage reports](#error-and-usage-reports)) and, when résumés are read, `ANTHROPIC_API_KEY`. `minio.env` holds the file store's credentials, which the backend also has in `backend.env`. All three are in `/home/cephi/axoflow/dev/backend/`, mode 600, owned by `cephi`.
- The database container does not receive the token. The token is not in the repo, the image, GitHub, a log or a command's arguments.
- The existing CI deploy key logs in as `cephi`, so whoever holds it can read these files. Restricting that key is a separate decision.
- To replace the token: edit `AXOFLOW_TOOLS_TOKEN` in `backend.env` to a new value of at least 32 letters and digits. The backend reads its environment file only when its container is created, so recreate it on the commit it runs:

  ```bash
  cd /home/cephi/axoflow/dev/backend && . ./backend-env.sh && axoflow_backend_load dev
  axoflow_compose "axoflow-backend:$(cat current-commit)" up -d
  ```

  Then update Hermes. The same recreate applies after any change to `backend.env`. It also replaces the database container when its image, `db.env` or the Compose file changed, so run `./backend-backup.sh dev pre-change` first.
- The Claude API key also scores the found jobs, at most 1 US dollar a day, while the job pull is on ([ADR-0058](adr/0058-match-scores.md)). The database counts what was spent, so **a restored backup forgets what was spent since it was made**: keep the monthly spend limit on the key's Console workspace as a second guard. Migration 0008 adds the score tables, and migration 0009 the letter tables and the writing count. A version from before either cannot run on the new database, so going back means restoring the backup the deploy made first. A restored backup also forgets what was spent on writing and reviewing since it was made.
- The Claude API key reads résumés on the Profile page ([ADR-0044](adr/0044-resume-reading-and-profile.md)), scores found jobs, and writes and reviews cover letters within 3 US dollars a day ([ADR-0061](adr/0061-writer-and-reviewer.md)). Writing uses Opus 5.6, which needs 30-day data retention in the Console organization. Without it the page works by hand. Create a key in the Claude Console, preferably in its own workspace with a spend limit, add the line `ANTHROPIC_API_KEY=...` to `backend.env` in an editor on the server, and recreate the backend container as above. Do not paste the key into a chat, a commit or a command. To replace it, edit the line and recreate again. The image carries `ca-certificates`, which the server needs to check `api.anthropic.com`.
- The store's credentials cannot be changed by editing one file: put the same new values in `minio.env` and in the two `AXOFLOW_STORAGE_*_KEY` lines of `backend.env`, then recreate the containers as above.
- The database holds your profile and application answers, and the file store your résumés. The answers include race, gender, disability and veteran status if you answer them, and the backups hold all of it, unencrypted. A cleared answer stays in the backups until they are pruned ([ADR-0046](adr/0046-application-answers.md)).
- A database password cannot be changed by editing `db.env` alone: the volume keeps the old one. Change it inside Postgres without putting the value in a command or in psql's history: run `docker exec -it axoflow-db-dev psql -U axoflow -d postgres`, then at its prompt type `\password axoflow` and enter the new password twice. psql sends only a hash. Then put the same value in `db.env` and in `DATABASE_URL` in `backend.env`, and recreate the containers as above.
- The backups do not hold these three files. If a file is lost while the volume exists, setup stops, because new credentials would not open the existing database. Recover by hand instead:
  - Lost `backend.env` only: write the file again, mode 600, with these lines, then recreate the backend as above and update Hermes:
    - `AXOFLOW_TOOLS_TOKEN=` a new value of at least 32 letters and digits
    - `AXOFLOW_TOOLS_HOSTS=cephilab.tail6bc98a.ts.net:8444`, without which the backend answers Hermes with 403 and a deploy fails its check
    - `DATABASE_URL=postgres://axoflow:<current database password>@127.0.0.1:8121/axoflow`
    - `AXOFLOW_DASHBOARD_LOGIN=` the Tailscale login that may create the first account, without which the backend does not start
    - `AXOFLOW_STORAGE_ENDPOINT=http://127.0.0.1:8141` and `AXOFLOW_STORAGE_BUCKET=axoflow`
    - `AXOFLOW_STORAGE_ACCESS_KEY=` and `AXOFLOW_STORAGE_SECRET_KEY=`, with the values of `MINIO_ROOT_USER` and `MINIO_ROOT_PASSWORD` in `minio.env`
    - `ANTHROPIC_API_KEY=` a key, if résumés are read (see above)
    - `GLITCHTIP_DSN=`, `UMAMI_URL=` and `UMAMI_WEBSITE_ID=`, if errors and page views are reported ([Error and usage reports](#error-and-usage-reports)). Without them reporting is off, with no message
  - Lost `minio.env` only: write it again, mode 600, with `MINIO_ROOT_USER=` and `MINIO_ROOT_PASSWORD=` set to the values of `AXOFLOW_STORAGE_ACCESS_KEY` and `AXOFLOW_STORAGE_SECRET_KEY` in `backend.env`. If both files are lost, choose new values and put them in both, then recreate the containers as above.
  - Lost `db.env`: set a new password as in the bullet above. The container's own socket connection needs no password, so `docker exec -it axoflow-db-dev psql -U axoflow -d postgres` works without one. Then write `db.env` and `DATABASE_URL` with the new value and recreate the containers.

### Backups and restore

- `backend-backup.sh dev nightly` runs from `cephi`'s crontab at 03:17. Each deploy and each restore runs `pre-change` first. Each backup is one folder, `/home/cephi/axoflow/dev/backend/backups/<kind>-<UTC stamp>/` (folders mode 700, files mode 600), with `database.dump` (custom format), `files/` (the résumé PDFs that dump names) and `files.sha256`.
- A folder gets that name only when it is complete: `pg_restore --list` reads the dump and every file it names is there with its SHA-256. Any other failure removes the partial folder and removes no older backup. A backup never takes the name of an earlier one.
- When a résumé file is missing, damaged or unreadable (or MinIO is down), the dump and the good files are kept as `incomplete-<kind>-<stamp>/`, the script says how many files are missing and exits non-zero, and nothing is removed. Incomplete folders are never pruned: remove them by hand once a later backup is complete.
- A deploy writes what it did, the backup it made and any rollback to `backups/deploy.log`. Look there when CI lost the connection or was cancelled, because the deploy carries on. What a version that failed to start logged is kept in `backups/failed-<commit>.log`, mode 600, and is not shown in CI.
- The nightly run writes to `/home/cephi/axoflow/dev/backend/backups/backup.log`, failures with their time. Look there when a morning has no new `nightly-` folder.
- The newest 14 nightly and 10 pre-change backups are kept, counting the `.dump` files of earlier versions of the script. Older ones are removed only after the new one succeeded. Only names `<kind>-<UTC stamp>` (with or without `.dump`) are counted or removed, so a copy you rename stays.
- After a complete nightly backup, the script removes stored files that no résumé row names and that are over 1 day old: an upload that was never saved, or a replaced résumé.
- Restore: `/home/cephi/axoflow/dev/backend/backend-restore.sh dev /home/cephi/axoflow/dev/backend/backups/<backup folder>`, with the database container running. A `.dump` file from before the file store restores too, and its PDFs are moved to the store afterwards. A stopped container starts with `docker start axoflow-db-dev`. If the container does not exist, the script prints the command that creates it. The script checks the backup first (the dump reads back and each file has its SHA-256): if not, it stops with nothing changed. It then takes a safety backup, which removes nothing; an incomplete one is reported and does not stop the restore. It puts back the files that are missing or damaged in the store, reads them back and confirms that every file the dump names is there, and deletes no stored file. An `incomplete-` set is the exception: it is restored with the files that the set and the store have, and the script says how many are missing; those résumés cannot be downloaded. Then it stops the backend and restores into a new database. If that fails, it drops the unfinished database, and the current data and your backup stay. If it succeeds, it renames the current database to `axoflow_replaced_<stamp>` (kept, so drop it by hand when it is no longer needed), and starts the backend. It reports success only when the backend answers `board` and `step` on the restored database; it does not check the dashboard. **After a restore, delete every session**, because the backup brings back the sessions, reset codes and passwords of its time: `docker exec axoflow-db-dev psql -U axoflow -d axoflow -c 'DELETE FROM sessions; DELETE FROM reset_codes'`. Everyone then logs in again; a password that was reset after the backup needs a new code. A failure after the swap names the kept database, the safety backup and the commands to go back or to start the backend.
- A kept `axoflow_replaced_<stamp>` database may name files that the restored one does not, and a later nightly backup removes those from the store once they are over 1 day old. The safety backup the restore made still holds them, so go back with that backup, not by renaming the database.
- An interrupted restore (Ctrl-C or a dropped SSH session) puts the databases in order, starts the backend again and writes what it did to `backups/restore.log`. A power cut cannot be handled that way: if the backend then fails because the database `axoflow` is missing, list the databases with `docker exec axoflow-db-dev psql -U axoflow -d postgres -l`, and rename the `axoflow_replaced_<stamp>` one with `docker exec axoflow-db-dev psql -U axoflow -d postgres -c 'ALTER DATABASE "axoflow_replaced_<stamp>" RENAME TO "axoflow"'`.
- The backups sit on the same server, and the same disk, as the data. They cover a bad migration or a mistake, but not losing the server or its disk. That is accepted for dev, which holds test data only. Before prod holds real applications, a copy must go to another machine.

### Turning the address off

- The dashboard: run `tailscale serve --https=8446 off` on cephi-server, and remove the Tailscale rule for port 8446 and its `tests` entries. The backend keeps running for Hermes. Leave 8446 out of the wide rule.
- The tools endpoint: run `tailscale serve --https=8444 off` on cephi-server, and remove the Tailscale rule for port 8444.

The prod site, the `/job-dev/` redirect and the Forgejo entries on `:443` are not touched by any of these steps. With 8446 off, `/job-dev/` leads to a connection error.

### Server checks, with the expected answers

Run from the ZBook unless it says otherwise. The token is read into a shell variable without echoing, so it is in neither the command's arguments nor the history:

```bash
read -rs -p "dev token: " TOKEN; echo
```

The check sends the header through `curl --config -`, on stdin. Run it from a terminal, and do not paste the output of a command that shows the token.

| Check | Command | Expected |
|---|---|---|
| The endpoint answers with the token | `printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" \| curl -sS -w '\nHTTP %{http_code}\n' --config - -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" --data '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' https://cephilab.tail6bc98a.ts.net:8444/mcp` | A JSON answer naming `board` and `step`, then `HTTP 200` |
| Without the token | the same command with `--config` left out and no `Authorization` header: `curl -sS -w '\nHTTP %{http_code}\n' -H "Content-Type: application/json" --data '{}' https://cephilab.tail6bc98a.ts.net:8444/mcp` | `HTTP 401` on its own line, so the empty body is still visible |
| Another device is refused | on a second tailnet device that is not the ZBook, which never gets the token: `curl -sS -m 20 -w '\nHTTP %{http_code}\n' https://cephilab.tail6bc98a.ts.net:8444/mcp` | `HTTP 000` with curl's connection error (`Failed to connect` or a timeout). Any other HTTP code means that device reached port 8444, and the Tailscale rule is wrong |
| Hermes sees the tools | Hermes' MCP tool list | `board` and `step` |
| One step completes | `step` with `{"queue":"prepare"}` from Hermes | `result` is `moved` or `nothing_waiting` |
| The containers are up (cephi-server) | `docker ps --filter name=axoflow-` | `axoflow-backend-dev`, `axoflow-db-dev` and `axoflow-minio-dev`, all Up |
| The file store is on loopback only (cephi-server) | `ss -ltn` | 8141 on `127.0.0.1` only |
| The nightly backup ran (cephi-server, next morning) | `ls -l /home/cephi/axoflow/dev/backend/backups/` | a `nightly-...` folder, mode `drwx------`, holding `database.dump`, `files/` and `files.sha256` |
| The containers return after a reboot (cephi-server) | reboot, then `docker ps` | all containers Up again |
| The :443 entry is unchanged (cephi-server) | `tailscale serve status` | the Forgejo, GlitchTip and Umami entries as before, the 8444 entry, and the 8446 entry to `http://127.0.0.1:8131` |

The dashboard, after the merge is deployed:

| Check | Command | Expected |
|---|---|---|
| The dashboard asks for a login | on a chosen device, open `https://cephilab.tail6bc98a.ts.net:8446/` in a browser | The login screen. After you log in to the first account, the dashboard, with the jobs the API returns. No "Sample data" label. An empty list shows empty columns |
| The jobs need a session | on the same device: `curl -sS -w '\nHTTP %{http_code}\n' https://cephilab.tail6bc98a.ts.net:8446/api/jobs` (Tailscale adds the login) | The `signed_out` error, then `HTTP 401` |
| The other person's laptop cannot connect | on that laptop: `curl -sS -m 20 -w '\nHTTP %{http_code}\n' https://cephilab.tail6bc98a.ts.net:8446/api/jobs` | `HTTP 000` with curl's connection error. Any HTTP code means the Tailscale rule is wrong |
| A request with no login is refused (cephi-server) | `curl -sS -w '\nHTTP %{http_code}\n' http://127.0.0.1:8131/api/jobs` | The `forbidden` error, then `HTTP 403` |
| The other addresses are unchanged | open `/job-dev/`, `/jobs/`, `/git/`, `/errors/` and `/analytics` on `https://cephilab.tail6bc98a.ts.net` | Forgejo, GlitchTip, Umami and the prod site answer as before step 1, and `/job-dev/` leads to port 8446 |
| The tools endpoint is unchanged | the 8444 rows of the table above | As listed there |

The faster job list ([ADR-0059](adr/0059-faster-job-list.md)). Before the deploy, open the dev app on port 8446, sign in, open the browser's developer tools at Network, reload Home a few times, and note the size and time of `/api/jobs`. After the deploy, do the same. Do not put the session cookie in a command line for this.

| Check | Where to look | Expected |
|---|---|---|
| The list is compressed | the `/api/jobs` request after a reload | Status 200, `Content-Encoding: gzip`, a transferred size far below 106 KB |
| An unchanged list is not sent again | wait 30 seconds with the tab open | Status 304 and no body, when nothing changed |
| The server steps are shown | the request's Timing tab | `list`, `places`, `pull`, `candidate`, `titles`, `scores`, `summary`, `json` and `total`. Compare the total with the 150 ms measured before. `scores` is far shorter from the second request after a restart |

### What the tests prove, and where

The Mac runs the fast tests in `npm run check` and the container checks in `npm run check:deploy`. They prove each `/job-dev` redirect in a real nginx with `deploy/forgejo-locations.conf` loaded, the host setting and its refusals, the image's user, label and build, that the backend answers `board` and `step` with the tailnet host name, the dashboard's answers with and without a Tailscale login and its built files from the image, that data survives replacing the containers, the move of résumé files to MinIO, the backup, the pruning, the restore (into an emptied store, and of an older `.dump` file), the failed-deploy rollback and the failed-backup refusal, and that setup prints a plan without `--apply`. The container checks run the backend in the database container's network, because Docker Desktop's host mode is not the server's.

Only the server proves the rest: the image on the server's processor, Tailscale Serve passing 8444 and 8446 to the backend, keeping the host name and setting the login, the policy letting only the chosen devices reach 8446, the ZBook getting an answer with the token and 401 without it, another tailnet device being refused, Hermes listing the tools, the cron entry producing a file, and the containers returning after a reboot. The table above lists them.

### Test jobs on dev

The dev database starts empty. After the deploy, add the invented jobs by running this on cephi-server:

```bash
docker exec axoflow-backend-dev /usr/local/bin/axoflow-backend add-test-jobs
```

It prints how many it added. A second run adds nothing. The Hermes loop may pick up these jobs and move them.

To remove them again, and nothing else:

```bash
docker exec axoflow-backend-dev /usr/local/bin/axoflow-backend remove-test-jobs
```

It prints `removed 8 test jobs`, and 0 on a second run.

### The job pull

The image sets `AXOFLOW_PULL_JOBS=on`, so the backend reads the company boards at 6 AM, 12 PM and 6 PM Chicago time, once a candidate has saved job titles ([ADR-0051](adr/0051-job-ingest.md)). The first pull starts within a minute of the first saved title. "Run now" on Home starts a search of the same kind, with the waits in [ADR-0063](adr/0063-run-now.md). No server step is needed.

To stop pulling, add `AXOFLOW_PULL_JOBS=off` to `backend.env` and recreate the backend container, on cephi-server:

```bash
cd /home/cephi/axoflow/dev/backend && echo 'AXOFLOW_PULL_JOBS=off' >>backend.env
./backend-backup.sh dev pre-change
. ./backend-env.sh && axoflow_backend_load dev && axoflow_compose "axoflow-backend:$(cat current-commit)" up -d
```

Migration 0007 moves each job's posting into its own table, so a version from before it cannot run on the new database. Going back means restoring the backup the deploy made first ([Backups and restore](#backups-and-restore)).

## Langfuse

Langfuse shows a trace of each call to the Claude API: the instruction, the redacted answer, the tokens, the cost, the time and the outcome ([ADR-0055](adr/0055-langfuse-traces.md)). Each trace of a signed-in person's call also names them by their email address, which is the user ID, and their sign-in, which is the session ([ADR-0056](adr/0056-trace-users-and-sessions.md)). Contact details are still removed from the instruction and the answer. It runs on cephi-server, in containers of its own, at `https://cephilab.tail6bc98a.ts.net/llmops`. CI does none of the steps below: each is the person's to approve and run.

Know these three things before setting it up:

- It shares a browser origin with the other apps on `:443`.
- Access cannot be limited per device by port, so every device that reaches `:443` reaches its login page. The login is the protection.
- The web image is built on the server, and each upgrade means a rebuild.

### Set it up

In this order. Run the commands on cephi-server, logged in as `cephi`, from a checkout of the pull request's commit.

| # | Step | Expected result |
|---|---|---|
| 1 | `bash deploy/langfuse-setup.sh` | A plan: the build command, the images and limits, port 8151, the volumes, the secrets file, the retention of traces and of ClickHouse's query log, the three `backend.env` lines, the nginx lines, and "Nothing was changed". No secret is printed |
| 2 | Read the plan, then `bash deploy/langfuse-setup.sh --apply`. It builds the web image first, which takes a long time and needs the network, then starts the services, sets the retention, adds the three lines and, last, the nginx route | It ends with "Langfuse is running at ..." and exit 0 |
| 3 | At once, open `https://cephilab.tail6bc98a.ts.net/llmops` and sign up | You are in the organization AxoFlow as its owner, with the project `axoflow-dev`. The address bar keeps `/llmops` |
| 4 | `bash deploy/langfuse-setup.sh --close-sign-up` | "Sign-up is closed. Accounts that exist: 1". A new sign-up in a private window is refused. With no account yet, it refuses and changes nothing |
| 5 | Merge the pull request into `dev` | CI deploys, and the new backend container reads the three lines. To recreate it without a deploy, use the commands under [Secrets](#secrets-and-how-to-replace-one) |
| 6 | `docker exec axoflow-backend-dev /usr/local/bin/axoflow-backend check-tracing` | "Langfuse accepted the trace check-tracing", and within a minute that trace is in the project, marked `dev` |
| 7 | Upload a résumé on the Profile page, then open its trace | One generation `read-resume` with the model asked and the one that served it, start and end, the instruction and the PDF's size as input, the answer as output, token counts, a cost in USD and the request ID. Your name, email, phone, address and links read `[removed]`, as does any text that may hold a passport, ID or Social Security number (one with six or more digits close together, so also a large amount), and the PDF is not there |

Setup, with or without `--apply`, stops and changes nothing when Docker, Compose or Buildx does not work; Tailscale is not running; Funnel is on for HTTPS 443, which would open the sign-up page to the internet; port 8151 is used by another program; `langfuse.env` is missing while a Langfuse volume exists; the dev `backend.env` is missing; the shared nginx or its network is missing; or the nginx file has an `/llmops` location that differs from `deploy/langfuse-nginx.conf`. A failed build changes nothing else. A run that was interrupted is finished by running it again. A second `--apply` keeps the secrets, volumes, lines and a closed sign-up. When nginx could not be reloaded after the route was written, the next `--apply` tests and reloads it.

### Users, sessions and versions

For a server where Langfuse already runs. In this order, on cephi-server, logged in as `cephi`. Each upload is a paid Claude call.

1. Before merging, from a checkout of the pull request's commit, run `bash deploy/langfuse-setup.sh`, read the plan, then run `bash deploy/langfuse-setup.sh --apply`. It recreates ClickHouse, whose settings changed, and ends with "Langfuse is running at ..." and exit 0.
2. Merge, and wait for the deploy.
3. Run `docker exec axoflow-backend-dev /usr/local/bin/axoflow-backend check-tracing`. Its trace shows the release and the tag `check`, and no user.
4. Upload a résumé twice in one sign-in. Sign out, sign in and upload once more. These are three paid Claude calls.
5. In Langfuse, Users lists the email, and Sessions lists two sessions, with two traces and one.
6. The newest `read-resume` trace shows version `1`, the tag `profile` and a release equal to the output of `cat /home/cephi/axoflow/dev/backend/current-commit`.

Traces from before the change have no user, session or version, and expire within 30 days.

**The email is not deleted everywhere after 30 days.** Traces, the raw requests in MinIO's `events/` and ClickHouse's `system.query_log` are. These are accepted risks ([ADR-0056](adr/0056-trace-users-and-sessions.md)):

- Redis holds passing queue data and has no 30-day rule.
- The shared nginx's access log records the address of Langfuse's page for one user, which holds the email. That log belongs to the Forgejo setup.
- The logs of the Langfuse containers and ClickHouse's own log files can record a failed query. They are limited by size, not by age.
- What a person saves in Langfuse, such as a view filtered by user, a comment or a dataset, stays in its Postgres until it is deleted there.

### Server checks

| Check | Command | Expected |
|---|---|---|
| The containers are up | `docker ps --filter name=axoflow-langfuse-` | Six containers, all Up |
| Only one new port, on loopback | `ss -ltn`, compared with before step 2 | The one new line is `127.0.0.1:8151` |
| The other routes are unchanged | open `/git/`, `/errors/`, `/analytics`, `/jobs/` and `/job-dev/` | As before |
| Serve is unchanged | `tailscale serve status`, compared with before step 2 | The same entries |
| The nginx change | `diff <backup named by setup> /home/cephi/prog/forgejo/nginx/conf.d/forgejo.conf` | Only the lines of `deploy/langfuse-nginx.conf` |

### Looking after it

- **Settings.** `/home/cephi/axoflow/langfuse/langfuse.env` (mode 600) holds the database passwords, Langfuse's own keys and the project's key pair. The backend reads `AXOFLOW_LANGFUSE_URL`, `AXOFLOW_LANGFUSE_PROJECT_ID` and `AXOFLOW_LANGFUSE_SECRET_KEY` from the dev `backend.env`. With none of them set, tracing is off; with only some, the backend does not start and names the missing one.
- **Replace the project's key.** In an editor, give both `LANGFUSE_INIT_PROJECT_PUBLIC_KEY` (`pk-lf-` and new letters and digits) and `LANGFUSE_INIT_PROJECT_SECRET_KEY` (`sk-lf-` likewise) new values in `langfuse.env`; a new secret key alone is ignored. Run `--apply`, recreate the backend container, run `check-tracing`, then delete the old key in Langfuse under the project's API keys.
- **Update.** Change the version, the source commit and the worker image's digest (and any other digest) in `deploy/langfuse-env.sh` in a pull request, then run the preview and `--apply` from that commit. The web image is built again. Read the release notes first: a database migration cannot be undone, and there is no backup. Then check Langfuse's [retention page](https://langfuse.com/faq/all/self-hosted-delete-old-data-without-license) again: a new version can add a table that holds trace text, which would be kept past 30 days until setup gives it a TTL too. Remove the old web image with `docker image rm` once the new one works.
- **Turn tracing off.** Remove the three lines from `backend.env` and recreate the backend container. A later `--apply` adds them again.
- **Remove Langfuse.** Turn tracing off. Then, on cephi-server: `docker rm -f` the six `axoflow-langfuse-` containers; `docker volume rm` the four `axoflow-langfuse-` volumes (this deletes every trace and account); remove the `/llmops` lines from the shared nginx file, then `docker exec forgejo-nginx nginx -t` and `docker exec forgejo-nginx nginx -s reload`; `docker image rm axoflow-langfuse-web:4.105.0-llmops`; delete `/home/cephi/axoflow/langfuse/`.
- **A lost `langfuse.env`.** Setup stops, because new secrets would not open the volumes. There is no backup of the file. Keys that encrypt stored data cannot be recovered, so remove Langfuse as above, volumes included, and set it up again.
- **Not backed up.** Traces, accounts, `langfuse.env` and the built image. Losing the server's disk loses them. While Langfuse is down, the backend drops traces and logs how many.

## Error and usage reports

The backend sends its failures, and the dashboard's errors and page views, to the GlitchTip and Umami that already run on cephi-server ([ADR-0057](adr/0057-reporting-through-the-backend.md)). Dev only. Without the settings, reporting is off and nothing else changes, so nothing on the server changes before the merge. CI does none of the steps below: each is the person's to approve and run, after the deploy.

1. **GlitchTip.** Open `https://cephilab.tail6bc98a.ts.net/errors/`, log in, and create a project named `axoflow-dev`. Keep the project's IP address scrubbing on. Copy its DSN. It looks like `https://<key>@cephilab.tail6bc98a.ts.net/errors/<number>`. Check that the number is not the one Anydea uses (Anydea has project 1).
2. **Umami.** Open `https://cephilab.tail6bc98a.ts.net/analytics`, log in, and add a website named `AxoFlow dev` with domain `cephilab.tail6bc98a.ts.net`. Copy its website ID. Do not add the tracking script it offers.
3. **Server, with your approval.** In an editor on cephi-server, add these lines to `/home/cephi/axoflow/dev/backend/backend.env`. Do not paste the DSN into a chat, a commit or a command.

   ```
   GLITCHTIP_DSN=<the DSN>
   UMAMI_URL=https://cephilab.tail6bc98a.ts.net/analytics
   UMAMI_WEBSITE_ID=<the website ID>
   ```

   Then make a backup (`./backend-backup.sh dev pre-change`) and recreate the backend container, with the commands under [Secrets](#secrets-and-how-to-replace-one).
4. **Check.** Run `docker exec axoflow-backend-dev /usr/local/bin/axoflow-backend check-reporting`. Both lines say `sent`. One test error appears in the GlitchTip project and one view of `/check` in Umami. A line that says `failed` names why. A line that says `off` gives no reason: the setting is absent (check the spelling of its name), or it is wrong. A wrong setting is named on a separate line, without its value.

To turn a service off, remove its lines and recreate the container. nginx, Tailscale, GlitchTip, Umami and their shared settings are not changed. While a service is down its reports are lost, and the backend logs one line.
