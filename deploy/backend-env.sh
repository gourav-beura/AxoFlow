# The values of the dev backend, in one place. Sourced by backend-setup.sh, backend-deploy.sh, backend-backup.sh and
# backend-restore.sh, which all sit in the same folder once installed. Run `axoflow_backend_load dev` after sourcing.
#
# Every value below can be overridden by a variable of the same name set before the call. The server uses the
# defaults. The container check (scripts/check-deploy.mjs) overrides names, ports and the root folder so that it never
# touches a real container, volume, port or file. See docs/adr/0040-backend-on-cephi-server.md.

# Loads the values for one environment. Only dev is set up. prod is refused until its own job adds it.
axoflow_backend_load() {
  case "${1:-}" in
    dev) ;;
    prod)
      echo "prod is not set up yet: its backend, database, token and address come in a later job" >&2
      return 1
      ;;
    *)
      echo "unknown environment '${1:-}': only dev is set up so far, so pass dev (for example: backend-setup.sh dev)" >&2
      return 1
      ;;
  esac

  AXOFLOW_ENVIRONMENT=dev
  AXOFLOW_ROOT="${AXOFLOW_ROOT:-/home/cephi/axoflow}"
  AXOFLOW_DIR="${AXOFLOW_DIR:-$AXOFLOW_ROOT/$AXOFLOW_ENVIRONMENT/backend}"
  AXOFLOW_PROJECT="${AXOFLOW_PROJECT:-axoflow-backend-dev}"
  AXOFLOW_BACKEND_CONTAINER="${AXOFLOW_BACKEND_CONTAINER:-axoflow-backend-dev}"
  AXOFLOW_DB_CONTAINER="${AXOFLOW_DB_CONTAINER:-axoflow-db-dev}"
  AXOFLOW_DB_VOLUME="${AXOFLOW_DB_VOLUME:-axoflow-db-dev}"
  AXOFLOW_IMAGE_REPO="${AXOFLOW_IMAGE_REPO:-axoflow-backend}"
  AXOFLOW_BACKEND_PORT="${AXOFLOW_BACKEND_PORT:-8111}"
  AXOFLOW_DB_PORT="${AXOFLOW_DB_PORT:-8121}"
  # The dashboard: the API and the built page, on its own loopback port. Tailscale Serve sends its own HTTPS port to it.
  AXOFLOW_DASHBOARD_PORT="${AXOFLOW_DASHBOARD_PORT:-8131}"
  AXOFLOW_DASHBOARD_TAILNET_PORT="${AXOFLOW_DASHBOARD_TAILNET_PORT:-8446}"
  AXOFLOW_TAILNET_HOST="${AXOFLOW_TAILNET_HOST:-cephilab.tail6bc98a.ts.net}"
  AXOFLOW_TAILNET_PORT="${AXOFLOW_TAILNET_PORT:-8444}"
  # The port the database answers on as seen from the backend. With host networking that is the published port.
  AXOFLOW_DB_CONNECT_PORT="${AXOFLOW_DB_CONNECT_PORT:-$AXOFLOW_DB_PORT}"
  # host on the server, so the backend listens on the server's loopback. The container check sets
  # container:<database> to share the database's network instead, because Docker Desktop's host mode differs.
  AXOFLOW_BACKEND_NETWORK_MODE="${AXOFLOW_BACKEND_NETWORK_MODE:-host}"
  AXOFLOW_DB_IMAGE="${AXOFLOW_DB_IMAGE:-postgres:18.7-bookworm@sha256:d010eedf02d9fddccef1645e12d6ea4154b2b412606e130bc2149740613fcbc0}"
  # The object store that holds the résumé files (docs/adr/0049-resume-files-in-minio.md): its own MinIO, published on
  # loopback only, with the console off. The bucket is made by the backend and by a restore.
  AXOFLOW_MINIO_CONTAINER="${AXOFLOW_MINIO_CONTAINER:-axoflow-minio-dev}"
  AXOFLOW_MINIO_VOLUME="${AXOFLOW_MINIO_VOLUME:-axoflow-minio-dev}"
  AXOFLOW_MINIO_PORT="${AXOFLOW_MINIO_PORT:-8141}"
  AXOFLOW_MINIO_IMAGE="${AXOFLOW_MINIO_IMAGE:-cgr.dev/chainguard/minio@sha256:c993248207127cc1e7d551822093bfc1c23b11b23fa27dea9b97544de95571b7}"
  AXOFLOW_BUCKET=axoflow
  # The worker that fills forms (docs/adr/0062-live-filling.md): its image, published on loopback only, and the bridge
  # that deploy/worker-firewall.sh walls off.
  AXOFLOW_WORKER_REPO="${AXOFLOW_WORKER_REPO:-axoflow-worker}"
  AXOFLOW_WORKER_CONTAINER="${AXOFLOW_WORKER_CONTAINER:-axoflow-worker-dev}"
  AXOFLOW_WORKER_PORT="${AXOFLOW_WORKER_PORT:-8161}"
  AXOFLOW_WORKER_NETWORK="${AXOFLOW_WORKER_NETWORK:-axoflow-worker-dev}"
  AXOFLOW_WORKER_BRIDGE="${AXOFLOW_WORKER_BRIDGE:-axoworker0}"
  # Processors the worker may use, for five browsers.
  AXOFLOW_WORKER_CPUS="${AXOFLOW_WORKER_CPUS:-6}"
  AXOFLOW_SYSTEMCTL="${AXOFLOW_SYSTEMCTL:-systemctl}"
  # The store's address as seen from the backend. With host networking that is the published port.
  AXOFLOW_STORAGE_CONNECT="${AXOFLOW_STORAGE_CONNECT:-http://127.0.0.1:$AXOFLOW_MINIO_PORT}"
  AXOFLOW_DB_NAME=axoflow
  AXOFLOW_DB_USER=axoflow
  AXOFLOW_BACKUP_KEEP_NIGHTLY=14
  AXOFLOW_BACKUP_KEEP_CHANGE=10
  AXOFLOW_TAILNET_URL="$AXOFLOW_TAILNET_HOST:$AXOFLOW_TAILNET_PORT"
  AXOFLOW_DASHBOARD_TAILNET_URL="$AXOFLOW_TAILNET_HOST:$AXOFLOW_DASHBOARD_TAILNET_PORT"

  # The commands the scripts use. The container check replaces the ones that change the server.
  AXOFLOW_DOCKER="${AXOFLOW_DOCKER:-docker}"
  AXOFLOW_TAILSCALE="${AXOFLOW_TAILSCALE:-tailscale}"
  AXOFLOW_MACHINE="${AXOFLOW_MACHINE:-$(uname -m)}"
  export AXOFLOW_ENVIRONMENT AXOFLOW_ROOT AXOFLOW_DIR AXOFLOW_PROJECT AXOFLOW_BACKEND_CONTAINER AXOFLOW_DB_CONTAINER
  export AXOFLOW_DB_VOLUME AXOFLOW_IMAGE_REPO AXOFLOW_BACKEND_PORT AXOFLOW_DB_PORT AXOFLOW_TAILNET_HOST
  export AXOFLOW_TAILNET_PORT AXOFLOW_DB_CONNECT_PORT AXOFLOW_BACKEND_NETWORK_MODE AXOFLOW_DB_IMAGE
  export AXOFLOW_DB_NAME AXOFLOW_DB_USER AXOFLOW_TAILNET_URL
  export AXOFLOW_DASHBOARD_PORT AXOFLOW_DASHBOARD_TAILNET_PORT AXOFLOW_DASHBOARD_TAILNET_URL
  export AXOFLOW_MINIO_CONTAINER AXOFLOW_MINIO_VOLUME AXOFLOW_MINIO_PORT AXOFLOW_MINIO_IMAGE AXOFLOW_BUCKET
  export AXOFLOW_STORAGE_CONNECT
  export AXOFLOW_WORKER_REPO AXOFLOW_WORKER_CONTAINER AXOFLOW_WORKER_PORT AXOFLOW_WORKER_NETWORK AXOFLOW_WORKER_BRIDGE AXOFLOW_WORKER_CPUS
  return 0
}

# Checks the SHA-256 sums in a manifest, `sha256sum -c` on Linux and `shasum -a 256 -c` on macOS. Run it in the folder
# whose files the manifest names.
axoflow_sha256_check() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -c "$1" >/dev/null 2>&1
  else
    shasum -a 256 -c "$1" >/dev/null 2>&1
  fi
}

# The boot ID of this machine, or nothing where the system has none (macOS). A lock made before a reboot is stale.
axoflow_boot_id() {
  cat /proc/sys/kernel/random/boot_id 2>/dev/null || true
}

# The time, for messages that end up in a log.
axoflow_now() {
  date -u +%Y-%m-%dT%H:%M:%SZ
}

# Messages that must never stop a script. When an SSH session drops, the reader of the output goes away; a script that
# has ignored SIGPIPE then gets a failed write, which `set -e` would otherwise turn into an exit halfway through.
axoflow_say() {
  echo "$*" 2>/dev/null || true
}

axoflow_warn() {
  echo "$*" >&2 || true
}

# True when a process with this ID runs, whoever owns it. `kill -0` alone also fails for another user's live process.
axoflow_process_is_alive() {
  kill -0 "$1" 2>/dev/null || [[ -d "/proc/$1" ]] || ps -p "$1" >/dev/null 2>&1
}

# True when the lock folder's owner is gone: its process is not running, or the machine has rebooted since. A lock with
# no owner file is stale only once it is over a minute old, because its holder may still be writing it.
axoflow_lock_is_stale() {
  local owner="$1/owner" pid boot now_boot
  if [[ ! -f "$owner" ]]; then
    [[ -n "$(find "$1" -maxdepth 0 -mmin +1 2>/dev/null)" ]]
    return
  fi
  pid=$(sed -n 's/^pid=//p' "$owner" | head -n 1)
  boot=$(sed -n 's/^boot=//p' "$owner" | head -n 1)
  now_boot=$(axoflow_boot_id)
  if [[ -n "$boot" && -n "$now_boot" && "$boot" != "$now_boot" ]]; then
    return 0
  fi
  [[ -n "$pid" ]] && ! axoflow_process_is_alive "$pid"
}

# Removes a stale lock. Only the holder of the claim folder removes locks, and it judges the lock again once it holds the
# claim: another waiter may have removed the dead lock and taken a new one since the first judgement.
axoflow_remove_stale_lock() {
  local lock=$1 claim="$1.claim" stale="$1.stale.$$"
  mkdir "$claim" 2>/dev/null || return 1
  if axoflow_lock_is_stale "$lock" && mv "$lock" "$stale" 2>/dev/null; then
    axoflow_warn "$(axoflow_now) removed a lock left by a job that is no longer running: $lock"
    rm -rf "$stale" || true
  fi
  rmdir "$claim" 2>/dev/null || true
}

# Takes the lock: a folder made with mkdir, which macOS and Ubuntu both have. A lock whose owner is gone is removed at
# once. Otherwise a second holder says that it waits, waits for up to 10 minutes and then fails with a message. Returns 1
# when the lock is not got.
axoflow_lock() {
  local lock="$AXOFLOW_DIR/.lock" waited=0 limit=${AXOFLOW_LOCK_WAIT_SECONDS:-600} holder
  if [[ ! -d "$AXOFLOW_DIR" ]]; then
    axoflow_warn "the backend folder $AXOFLOW_DIR does not exist: run deploy/backend-setup.sh $AXOFLOW_ENVIRONMENT --apply first"
    return 1
  fi
  while ! mkdir "$lock" 2>/dev/null; do
    if axoflow_lock_is_stale "$lock" && axoflow_remove_stale_lock "$lock" && [[ ! -d "$lock" ]]; then
      continue
    fi
    if (( waited >= limit )); then
      axoflow_warn "$(axoflow_now) another deploy, backup or restore has held the lock for $limit seconds: $lock (remove it, and $lock.claim if it is there, only if no such job runs)"
      return 1
    fi
    if (( waited % 60 == 0 )); then
      holder=$(sed -n 's/^pid=//p' "$lock/owner" 2>/dev/null | head -n 1)
      axoflow_warn "$(axoflow_now) waiting for the lock held by process ${holder:-unknown} (a deploy, backup or restore), for up to $limit seconds: $lock"
    fi
    sleep 1
    waited=$((waited + 1))
  done
  # Readable by everyone, so a lock taken with sudo can still be judged by cephi.
  if ! { printf 'pid=%s\nboot=%s\n' "$$" "$(axoflow_boot_id)" >"$lock/owner" && chmod 755 "$lock" && chmod 644 "$lock/owner"; }; then
    rm -rf "$lock"
    axoflow_warn "the lock's owner file could not be written (is the disk full?): $lock"
    return 1
  fi
  AXOFLOW_LOCKED_BY_US=1
  return 0
}

axoflow_unlock() {
  if [[ "${AXOFLOW_LOCKED_BY_US:-0}" == 1 ]]; then
    rm -rf "$AXOFLOW_DIR/.lock"
    AXOFLOW_LOCKED_BY_US=0
  fi
}

# True when the database container is running.
axoflow_database_running() {
  [[ "$("$AXOFLOW_DOCKER" inspect --format '{{.State.Running}}' "$AXOFLOW_DB_CONTAINER" 2>/dev/null || echo false)" == true ]]
}

# Waits up to 60 seconds for Postgres to answer on its TCP port inside the database container. The image's first start
# listens on its socket alone, so only the real server passes this.
axoflow_wait_for_database() {
  local waited=0
  while (( waited < 60 )); do
    if "$AXOFLOW_DOCKER" exec "$AXOFLOW_DB_CONTAINER" pg_isready -q -h 127.0.0.1 -p 5432 -U "$AXOFLOW_DB_USER" -d "$AXOFLOW_DB_NAME" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
    waited=$((waited + 1))
  done
  return 1
}

# The token, as a curl config line on stdout. It goes to curl through stdin, so it never appears in an argument.
axoflow_token_config() {
  local token
  token=$(sed -n 's/^AXOFLOW_TOOLS_TOKEN=//p' "$AXOFLOW_DIR/backend.env" | head -n 1)
  printf 'header = "Authorization: Bearer %s"\n' "$token"
}

# True when the backend container runs the commit given and answers tools/list with board and step only, sent with the
# tailnet host name. The check runs inside the container, where curl is installed and the loopback address is the one
# the server listens on.
axoflow_answers_as() {
  local want=$1 running label names
  running=$("$AXOFLOW_DOCKER" inspect --format '{{.State.Running}}' "$AXOFLOW_BACKEND_CONTAINER" 2>/dev/null || echo false)
  label=$("$AXOFLOW_DOCKER" inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' \
    "$AXOFLOW_BACKEND_CONTAINER" 2>/dev/null || echo "")
  [[ "$running" == true && "$label" == "$want" ]] || return 1
  names=$(axoflow_token_config | "$AXOFLOW_DOCKER" exec -i "$AXOFLOW_BACKEND_CONTAINER" curl -sS --max-time 10 --config - \
    -H "Host: $AXOFLOW_TAILNET_URL" -H "Content-Type: application/json" \
    -H "Accept: application/json, text/event-stream" \
    --data '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
    "http://127.0.0.1:$AXOFLOW_BACKEND_PORT/mcp" 2>/dev/null) || return 1
  printf '%s' "$names" | python3 -c '
import json, sys
try:
    tools = json.load(sys.stdin)["result"]["tools"]
except Exception:
    sys.exit(1)
sys.exit(0 if sorted(tool["name"] for tool in tools) == ["board", "step"] else 1)
'
}

# The dashboard's check, run in the container with the tailnet host name: /api/jobs answers 403 without the Tailscale
# login and 401 with it, because no session is sent. The check creates no account. The login is read from backend.env and sent to curl through stdin, so it is in no argument and no output.
# Only a deploy of the new commit runs it; a rollback or a restore judges the older image by board and step alone.
axoflow_dashboard_answers() {
  local login code_without code_with
  login=$(sed -n 's/^AXOFLOW_DASHBOARD_LOGIN=//p' "$AXOFLOW_DIR/backend.env" | head -n 1)
  if [[ -z "$login" ]]; then
    AXOFLOW_DASHBOARD_FAILURE="backend.env has no dashboard login"
    return 1
  fi
  code_without=$({
    printf 'header = "Host: %s"\n' "$AXOFLOW_DASHBOARD_TAILNET_URL"
  } | "$AXOFLOW_DOCKER" exec -i "$AXOFLOW_BACKEND_CONTAINER" curl -sS -o /dev/null -w '%{http_code}' --max-time 10 \
    --config - "http://127.0.0.1:$AXOFLOW_DASHBOARD_PORT/api/jobs" 2>/dev/null) || true
  code_with=$({
    printf 'header = "Host: %s"\n' "$AXOFLOW_DASHBOARD_TAILNET_URL"
    printf 'header = "Tailscale-User-Login: %s"\n' "$login"
  } | "$AXOFLOW_DOCKER" exec -i "$AXOFLOW_BACKEND_CONTAINER" curl -sS -o /dev/null -w '%{http_code}' --max-time 10 \
    --config - "http://127.0.0.1:$AXOFLOW_DASHBOARD_PORT/api/jobs" 2>/dev/null) || true
  [[ "$code_without" == 403 && "$code_with" == 401 ]] && return 0
  AXOFLOW_DASHBOARD_FAILURE="/api/jobs answered HTTP ${code_without:-000} without the login and ${code_with:-000} with it (expected 403 and 401)"
  return 1
}

# Waits up to AXOFLOW_PROBE_SECONDS (120 by default) for a commit to answer. With a second argument, "dashboard", the
# dashboard check must pass too. Returns 1 when it does not.
# On failure, AXOFLOW_FAILED_CHECK says which check the last try failed.
axoflow_wait_for_answer() {
  local want=$1 limit=${AXOFLOW_PROBE_SECONDS:-120} waited=0 dashboard=${2:-}
  while (( waited < limit )); do
    if ! axoflow_answers_as "$want"; then
      AXOFLOW_FAILED_CHECK="the new version did not answer"
    elif [[ "$dashboard" == dashboard ]] && ! axoflow_dashboard_answers; then
      AXOFLOW_FAILED_CHECK="the new version answers board and step, but its dashboard check failed: $AXOFLOW_DASHBOARD_FAILURE"
    else
      return 0
    fi
    sleep 2
    waited=$((waited + 2))
  done
  return 1
}

# ---- the file store ------------------------------------------------------------------------------------------------
# MinIO's own client appears in these scripts only. It is in the store's image, so a backup and a restore need no backend
# image. The credentials are the container's own variables, expanded inside it, so none is in an argument on this machine.

axoflow_mc_run='MC_HOST_local="http://$MINIO_ROOT_USER:$MINIO_ROOT_PASSWORD@127.0.0.1:9000" exec mc --config-dir /tmp/.mc "$@"'

# Runs mc in the store's container, with no standard input, so that a caller's loop keeps its own.
axoflow_mc() {
  "$AXOFLOW_DOCKER" exec "$AXOFLOW_MINIO_CONTAINER" sh -c "$axoflow_mc_run" mc "$@" </dev/null
}

# As axoflow_mc, with standard input passed to mc.
axoflow_mc_stdin() {
  "$AXOFLOW_DOCKER" exec -i "$AXOFLOW_MINIO_CONTAINER" sh -c "$axoflow_mc_run" mc "$@"
}

# Waits up to 60 seconds for the file store to list its buckets.
axoflow_wait_for_storage() {
  local waited=0
  while (( waited < 60 )); do
    if axoflow_mc ls local >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
    waited=$((waited + 1))
  done
  return 1
}

# The SHA-256 of one file, or of standard input, in hex.
axoflow_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum ${1+"$1"} | cut -d' ' -f1
  else
    shasum -a 256 ${1+"$1"} | cut -d' ' -f1
  fi
}

# Prints the names of the stored files that a dump names, one on each line. They are read from the dump itself, so they
# are those of the moment the dump was made. A dump from before the file store names none.
axoflow_dump_keys() {
  "$AXOFLOW_DOCKER" exec -i "$AXOFLOW_DB_CONTAINER" pg_restore --data-only --table=resumes --file=- <"$1" |
    python3 -c '
import re, sys
column = None
rows = False
for line in sys.stdin:
    line = line.rstrip("\n")
    header = re.match(r"COPY public\.resumes \((.*)\) FROM stdin;$", line)
    if header:
        names = header.group(1).split(", ")
        column = names.index("storage_key") if "storage_key" in names else None
        rows = True
    elif line == "\\.":
        rows = False
    elif rows and column is not None:
        key = line.split("\t")[column]
        if key == "\\N":
            continue
        if not re.fullmatch(r"resumes/[0-9a-f]{32}-[0-9a-f]{64}", key):
            sys.exit("a résumé row of the dump names a file this script cannot read")
        print(key)
'
}

# Runs docker compose for the dev backend, with the values above exported for the compose file. Compose's own messages
# can quote lines of backend.env, db.env and minio.env (a parse error, a `$` in a value), so they are shown only in a terminal: the
# output of a CI job or of cron gets the exit status and the command that shows them on the server.
axoflow_compose() {
  AXOFLOW_BACKEND_IMAGE="$1"
  shift
  export AXOFLOW_BACKEND_IMAGE AXOFLOW_BACKEND_CONTAINER AXOFLOW_DB_CONTAINER AXOFLOW_DB_VOLUME AXOFLOW_DB_IMAGE
  export AXOFLOW_BACKEND_PORT AXOFLOW_DB_PORT AXOFLOW_BACKEND_NETWORK_MODE AXOFLOW_DASHBOARD_PORT
  export AXOFLOW_DASHBOARD_TAILNET_URL AXOFLOW_MINIO_CONTAINER AXOFLOW_MINIO_VOLUME AXOFLOW_MINIO_IMAGE
  export AXOFLOW_MINIO_PORT
  # The worker's image is the one of the same commit.
  AXOFLOW_WORKER_IMAGE="$AXOFLOW_WORKER_REPO:${AXOFLOW_BACKEND_IMAGE##*:}"
  export AXOFLOW_WORKER_IMAGE AXOFLOW_WORKER_CONTAINER AXOFLOW_WORKER_PORT AXOFLOW_WORKER_NETWORK AXOFLOW_WORKER_BRIDGE AXOFLOW_WORKER_CPUS
  if [[ -t 2 ]]; then
    (cd "$AXOFLOW_DIR" && "$AXOFLOW_DOCKER" compose -p "$AXOFLOW_PROJECT" -f backend.compose.yml "$@")
    return
  fi
  local status=0
  (cd "$AXOFLOW_DIR" && "$AXOFLOW_DOCKER" compose -p "$AXOFLOW_PROJECT" -f backend.compose.yml "$@") 2>/dev/null || status=$?
  if (( status != 0 )); then
    axoflow_warn "docker compose failed (exit $status). Its messages are not shown, because they can quote backend.env, db.env or minio.env. To see what it says about the files, run in a terminal on the server: cd $AXOFLOW_DIR && . ./backend-env.sh && axoflow_backend_load $AXOFLOW_ENVIRONMENT && axoflow_compose $AXOFLOW_BACKEND_IMAGE config --quiet"
  fi
  return "$status"
}
