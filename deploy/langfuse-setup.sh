#!/usr/bin/env bash
# Sets up Langfuse on cephi-server. Run by the person, by hand, logged in as cephi, from a checkout of the commit:
#
#   bash deploy/langfuse-setup.sh                  prints the plan and changes nothing
#   bash deploy/langfuse-setup.sh --apply          makes the changes the plan lists
#   bash deploy/langfuse-setup.sh --close-sign-up  after the first account, refuses every new sign-up
#
# It checks first and stops, changing nothing, when something is in the way. --apply builds the web image for /llmops,
# makes the secrets and volumes, starts the services, sets and checks the retention, adds the three tracing lines to the dev
# backend.env, and adds /llmops to the shared nginx last. It prints no secret and passes none as an argument. A second
# --apply keeps the secrets, volumes and lines and changes only what differs from the repo. See docs/deploy.md and
# docs/adr/0055-langfuse-traces.md.
set -euo pipefail

script_dir=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=backend-env.sh
source "$script_dir/backend-env.sh"
# shellcheck source=langfuse-env.sh
source "$script_dir/langfuse-env.sh"

mode=plan
case "${1:-}" in
  "") ;;
  --apply) mode=apply ;;
  --close-sign-up) mode=close ;;
  *) mode=usage ;;
esac
if [[ "$mode" == usage || $# -gt 1 ]]; then
  echo "usage: langfuse-setup.sh [--apply | --close-sign-up]" >&2
  exit 2
fi
axoflow_backend_load dev
axoflow_langfuse_load
backend_env="$AXOFLOW_DIR/backend.env"
ready_url="http://127.0.0.1:$LF_PORT$LF_BASE_PATH/api/public/ready"

stop() {
  echo "setup stopped, nothing was changed: $*" >&2
  exit 1
}

fail() {
  echo "setup is NOT complete: $*" >&2
  exit 1
}

port_is_free() {
  python3 -c '
import socket, sys
s = socket.socket()
try:
    s.bind(("127.0.0.1", int(sys.argv[1])))
except OSError:
    sys.exit(1)
finally:
    s.close()
' "$1"
}

container_state() {
  "$AXOFLOW_DOCKER" inspect --format '{{.State.Status}}' "$1" 2>/dev/null || true
}

volume_exists() {
  "$AXOFLOW_DOCKER" volume inspect "$1" >/dev/null 2>&1
}

image_is_built() {
  [[ "$("$AXOFLOW_DOCKER" image inspect --format '{{index .Config.Labels "axoflow.langfuse.commit"}}' "$LF_WEB_IMAGE" 2>/dev/null || true)" == "$LF_SOURCE_COMMIT" ]]
}

# Runs a command, quietly, for at most $1 seconds.
run_at_most() {
  python3 -c '
import subprocess, sys
try:
    done = subprocess.run(sys.argv[2:], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=int(sys.argv[1]))
except subprocess.TimeoutExpired:
    sys.exit(1)
sys.exit(done.returncode)
' "$@"
}

# Waits until the web service and the worker say they are ready. The limit is on the clock, so a service that accepts a
# connection and does not answer cannot stretch it.
wait_until_ready() {
  local end=$((SECONDS + ${AXOFLOW_LANGFUSE_WAIT_SECONDS:-300})) each
  while true; do
    each=$((end - SECONDS))
    (( each < 5 )) || each=5
    (( each > 0 )) || each=1
    if [[ "$(curl -s -o /dev/null --max-time "$each" -w '%{http_code}' "$ready_url" 2>/dev/null || true)" == 200 ]] &&
      run_at_most "$each" "$AXOFLOW_DOCKER" exec "$LF_WORKER_CONTAINER" wget -q -O /dev/null -T 5 http://127.0.0.1:3030/api/health; then
      return 0
    fi
    (( SECONDS < end )) || return 1
    sleep 2
  done
}

# Reads `tailscale status --json` on stdin and succeeds when Tailscale is connected.
tailscale_is_running() {
  python3 -c 'import json, sys; sys.exit(json.load(sys.stdin).get("BackendState") != "Running")' 2>/dev/null
}

# Reads `tailscale serve status --json` on stdin and prints on or off: whether Funnel, which opens an address to the
# whole internet, is on for HTTPS 443, where the shared nginx is served.
funnel_on_443() {
  python3 -c '
import json, sys
config = json.load(sys.stdin) or {}
entries = [config, *(config.get("Foreground") or {}).values()]
on = any(on and name.rsplit(":", 1)[-1] == "443" for entry in entries for name, on in (entry.get("AllowFunnel") or {}).items())
print("on" if on else "off")
' 2>/dev/null
}

# Writes the new shared nginx file to $1, or fails when the file has an /llmops location this repo did not put there.
plan_nginx() {
  python3 -I - "$LF_NGINX_CONF" "$script_dir/langfuse-nginx.conf" "$1" <<'PY'
from pathlib import Path
import re
import sys

conf, snippet, out = (Path(arg) for arg in sys.argv[1:])
text = conf.read_bytes().decode()
new = snippet.read_text()
if new not in text:
    if re.search(r"(?m)^[ \t]*location[ \t]+(?:(?:=|\^~|~\*?)[ \t]+)?\^?/llmops", text):
        raise SystemExit(f"{conf} has an /llmops location that differs from deploy/langfuse-nginx.conf")
    trimmed = text.rstrip()
    if not trimmed.endswith("}"):
        raise SystemExit(f"{conf} does not end with a server block")
    text = trimmed[:-1] + "\n" + new + "}\n"
out.write_bytes(text.encode())
PY
}

# ---- checks: every one stops the setup before any change --------------------------------------------------------

for command in "$AXOFLOW_DOCKER" "$AXOFLOW_TAILSCALE" curl python3; do
  command -v "$command" >/dev/null 2>&1 || stop "$command is not installed or not on PATH"
done
"$AXOFLOW_DOCKER" info >/dev/null 2>&1 || stop "Docker is not running"
"$AXOFLOW_DOCKER" compose version >/dev/null 2>&1 || stop "the Docker Compose plugin is not installed or not working"
"$AXOFLOW_DOCKER" buildx version >/dev/null 2>&1 || stop "the Docker Buildx plugin, which builds the web image, is not installed or not working"

have_env=0
[[ -f "$LF_DIR/langfuse.env" ]] && have_env=1

if [[ "$mode" == close ]]; then
  (( have_env == 1 )) || stop "$LF_DIR/langfuse.env does not exist: run --apply first"
  [[ -f "$LF_DIR/langfuse.compose.yml" && -f "$LF_DIR/langfuse-clickhouse.xml" ]] ||
    stop "the installed files are missing in $LF_DIR: run --apply first"
  accounts=$("$AXOFLOW_DOCKER" exec "$LF_POSTGRES_CONTAINER" psql -U langfuse -d langfuse -tAc 'select count(*) from users' 2>/dev/null) ||
    stop "the accounts could not be counted: is Langfuse running?"
  [[ "$accounts" =~ ^[0-9]+$ ]] || stop "the accounts could not be counted"
  (( accounts > 0 )) || stop "nobody has signed up yet, and closing sign-up now would lock you out. Sign up at $LF_PUBLIC_URL first"

  umask 077
  { sed '/^AUTH_DISABLE_SIGNUP=/d' "$LF_DIR/langfuse.env"; echo "AUTH_DISABLE_SIGNUP=true"; } >"$LF_DIR/langfuse.env.tmp"
  mv "$LF_DIR/langfuse.env.tmp" "$LF_DIR/langfuse.env"
  axoflow_langfuse_compose up -d axoflow-langfuse-web axoflow-langfuse-worker || fail "the web service could not be recreated, so sign-up may still be open. Run it again."
  wait_until_ready || fail "Langfuse did not become ready, so check that sign-up is refused once it is"
  echo "Sign-up is closed. Accounts that exist: $accounts"
  if (( accounts > 1 )); then
    echo "WARNING: more than one account exists. Check the organization's members in Langfuse and remove any you do not know."
  fi
  exit 0
fi

# Langfuse is served at the :443 address, which only the tailnet may reach: its first sign-up owns it.
"$AXOFLOW_TAILSCALE" status --json 2>/dev/null | tailscale_is_running ||
  stop "Tailscale is not running, or this user is not allowed to use it"
serve_status=$("$AXOFLOW_TAILSCALE" serve status --json 2>/dev/null) ||
  stop "Tailscale Serve status could not be read: Tailscale is not running, or this user is not allowed to use it"
funnel=$(funnel_on_443 <<<"$serve_status") ||
  stop "Tailscale Serve status could not be understood, so Funnel on HTTPS 443 cannot be checked"
[[ "$funnel" == off ]] ||
  stop "Funnel is on for HTTPS 443, which would put Langfuse and its sign-up on the public internet. Turn Funnel off first"

[[ -f "$backend_env" ]] || stop "the dev backend is not set up: $backend_env does not exist (run deploy/backend-setup.sh dev --apply)"

web_state=$(container_state "$LF_WEB_CONTAINER")
if [[ "$web_state" != running && "$web_state" != restarting ]] && ! port_is_free "$LF_PORT"; then
  stop "port $LF_PORT (Langfuse on 127.0.0.1) is used by something else"
fi
if (( have_env == 0 )); then
  for volume in "${LF_VOLUMES[@]}"; do
    ! volume_exists "$volume" ||
      stop "the volume $volume exists but $LF_DIR/langfuse.env is missing; new secrets would not open it"
  done
fi

"$AXOFLOW_DOCKER" network inspect "$LF_NETWORK" >/dev/null 2>&1 || stop "the Docker network $LF_NETWORK does not exist"
[[ "$(container_state "$LF_NGINX_CONTAINER")" == running ]] || stop "the shared nginx, $LF_NGINX_CONTAINER, is not running"
[[ -r "$LF_NGINX_CONF" && -w "$LF_NGINX_CONF" ]] || stop "the shared nginx file $LF_NGINX_CONF cannot be read and written"
work=$(mktemp -d)
trap 'rm -rf "$work"; axoflow_unlock' EXIT
plan_nginx "$work/nginx.conf" || stop "edit the shared nginx file by hand: see deploy/langfuse-nginx.conf"

# ---- the plan ----------------------------------------------------------------------------------------------------

echo "Plan for Langfuse on this host (no secret is printed):"
if image_is_built; then
  echo "  build     keep the web image $LF_WEB_IMAGE, built from commit $LF_SOURCE_COMMIT"
else
  echo "  build     build the web image $LF_WEB_IMAGE from $LF_SOURCE"
  echo "            with NEXT_PUBLIC_BASE_PATH=$LF_BASE_PATH (this takes a long time, and each upgrade builds again)"
fi
echo "  images    web     $LF_WEB_IMAGE  (3 GiB, 2 CPUs)"
echo "            worker  $LF_WORKER_IMAGE  (3 GiB, 2 CPUs)"
echo "            clickhouse  $LF_CLICKHOUSE_IMAGE  (6 GiB, 4 CPUs)"
echo "            postgres    $LF_POSTGRES_IMAGE  (2 GiB, 2 CPUs)"
echo "            redis       $LF_REDIS_IMAGE  (1 GiB, 1 CPU)"
echo "            minio       $LF_MINIO_IMAGE  (1 GiB, 1 CPU)"
echo "  port      127.0.0.1:$LF_PORT for the web service only; the web service also joins the network $LF_NETWORK"
for volume in "${LF_VOLUMES[@]}"; do
  if volume_exists "$volume"; then
    echo "  volume    keep $volume (it exists)"
  else
    echo "  volume    create the external volume $volume"
  fi
done
if (( have_env == 0 )); then
  echo "  secrets   generate $LF_DIR/langfuse.env (mode 600, folder 700), with the project and its keys"
else
  echo "  secrets   keep $LF_DIR/langfuse.env"
fi
echo "  kept      traces for $LF_RETENTION_DAYS days (a ClickHouse TTL and an expiry rule in MinIO); no backup"
echo "            ClickHouse's query log for $LF_RETENTION_DAYS days; its older copies, system.query_log_<number>, are dropped"
echo "  backend   add or update these lines in $backend_env; the backend reads them when it is next recreated:"
echo "              AXOFLOW_LANGFUSE_URL=http://127.0.0.1:$LF_PORT$LF_BASE_PATH"
echo "              AXOFLOW_LANGFUSE_PROJECT_ID=<the project's ID>"
echo "              AXOFLOW_LANGFUSE_SECRET_KEY=<the project's secret key>"
if cmp -s "$work/nginx.conf" "$LF_NGINX_CONF"; then
  echo "  nginx     keep $LF_NGINX_CONF, which already has /llmops"
else
  echo "  nginx     back up $LF_NGINX_CONF, add these lines to its server block, test and reload. No other route changes:"
  sed 's/^/              /' "$script_dir/langfuse-nginx.conf"
fi
echo "  address   $LF_PUBLIC_URL, open to every device that reaches :443; Langfuse's login is its protection"

if [[ "$mode" == plan ]]; then
  echo ""
  echo "Nothing was changed. Run again with --apply to make these changes."
  exit 0
fi

# ---- apply ---------------------------------------------------------------------------------------------------------

umask 077

# The build is first: when it fails, nothing else has changed.
if ! image_is_built; then
  "$AXOFLOW_DOCKER" build --build-arg "NEXT_PUBLIC_BASE_PATH=$LF_BASE_PATH" --label "axoflow.langfuse.commit=$LF_SOURCE_COMMIT" \
    -t "$LF_WEB_IMAGE" -f web/Dockerfile "$LF_SOURCE" || fail "the web image could not be built. Nothing else was changed."
  echo "built $LF_WEB_IMAGE"
fi

mkdir -p "$LF_DIR"
chmod 700 "$LF_DIR"
if (( have_env == 0 )); then
  # Written to a temporary file and renamed, so an interrupted run leaves no half file. The values have no quotes:
  # Langfuse would read them as part of a LANGFUSE_INIT_ value.
  python3 -c '
import secrets, string
def word(length):
    return "".join(secrets.choice(string.ascii_letters + string.digits) for _ in range(length))
for name, value in [
    ("AUTH_DISABLE_SIGNUP", "false"),
    ("POSTGRES_PASSWORD", word(40)),
    ("CLICKHOUSE_PASSWORD", word(40)),
    ("REDIS_PASSWORD", word(40)),
    ("MINIO_ROOT_PASSWORD", word(48)),
    ("SALT", word(48)),
    ("ENCRYPTION_KEY", secrets.token_hex(32)),
    ("NEXTAUTH_SECRET", word(48)),
    ("LANGFUSE_INIT_ORG_ID", "axoflow"),
    ("LANGFUSE_INIT_PROJECT_ID", "axoflow-dev"),
    ("LANGFUSE_INIT_PROJECT_PUBLIC_KEY", "pk-lf-" + word(32)),
    ("LANGFUSE_INIT_PROJECT_SECRET_KEY", "sk-lf-" + word(48)),
]:
    print(f"{name}={value}")
' >"$LF_DIR/langfuse.env.tmp"
  chmod 600 "$LF_DIR/langfuse.env.tmp"
  mv "$LF_DIR/langfuse.env.tmp" "$LF_DIR/langfuse.env"
  echo "generated langfuse.env"
fi

install -m 644 "$script_dir/langfuse.compose.yml" "$LF_DIR/langfuse.compose.yml"
install -m 644 "$script_dir/langfuse-clickhouse.xml" "$LF_DIR/langfuse-clickhouse.xml"
for volume in "${LF_VOLUMES[@]}"; do
  if ! volume_exists "$volume"; then
    "$AXOFLOW_DOCKER" volume create --label axoflow-langfuse=1 "$volume" >/dev/null
    echo "created the volume $volume"
  fi
done

axoflow_langfuse_compose up -d --remove-orphans || fail "the services could not be started. Run --apply again after fixing it."
echo "waiting for Langfuse to be ready"
wait_until_ready || fail "Langfuse was not ready in time. Look at: docker logs $LF_WEB_CONTAINER and docker logs $LF_WORKER_CONTAINER"

# ---- retention: Langfuse's own setting needs a paid licence, so the databases delete old traces themselves ---------

# Each table and the column its age is counted from (https://langfuse.com/faq/all/self-hosted-delete-old-data-without-license).
ttl_tables=(events_full:start_time events_core:start_time observations:start_time traces:timestamp scores:timestamp blob_storage_file_log:created_at)

clickhouse_query() {
  # The client takes the user and password from the container's own environment.
  "$AXOFLOW_DOCKER" exec "$LF_CLICKHOUSE_CONTAINER" clickhouse-client --query "$1"
}

# Whether the table $1 of the database $2, default when not given, deletes its rows after the retention.
has_ttl() {
  local engine
  engine=$(clickhouse_query "SELECT engine_full FROM system.tables WHERE database = '${2:-default}' AND name = '$1'") || return 1
  [[ "$engine" == *" TTL "*"toIntervalDay($LF_RETENTION_DAYS)"* ]]
}

for entry in "${ttl_tables[@]}"; do
  table=${entry%%:*}
  has_ttl "$table" ||
    clickhouse_query "ALTER TABLE $table MODIFY TTL toDate(${entry#*:}) + INTERVAL $LF_RETENTION_DAYS DAY DELETE" >/dev/null ||
    fail "the retention of the ClickHouse table $table could not be set"
done
for entry in "${ttl_tables[@]}"; do
  has_ttl "${entry%%:*}" || fail "the ClickHouse table ${entry%%:*} has no $LF_RETENTION_DAYS-day TTL"
done

# ClickHouse's own query log can hold a user's email. Its TTL is in langfuse-clickhouse.xml, and the table takes it at the
# first flush after ClickHouse starts with that file, when the table as it was is renamed to query_log_<number>. Those
# copies have no TTL, so they are dropped.
clickhouse_query "SYSTEM FLUSH LOGS" >/dev/null || fail "ClickHouse's logs could not be flushed"
has_ttl query_log system || fail "the ClickHouse table system.query_log has no $LF_RETENTION_DAYS-day TTL"
old_logs=$(clickhouse_query "SELECT name FROM system.tables WHERE database = 'system' AND match(name, '^query_log_[0-9]+\$')") ||
  fail "the older copies of the ClickHouse table system.query_log could not be listed"
for table in $old_logs; do
  [[ "$table" =~ ^query_log_[0-9]+$ ]] || fail "ClickHouse listed a table that is no older copy of system.query_log"
  clickhouse_query "DROP TABLE IF EXISTS system.$table SYNC" >/dev/null || fail "the ClickHouse table system.$table could not be dropped"
done

# An import replaces every rule of the bucket, so a second run adds no second rule.
printf '{"Rules":[{"ID":"axoflow-events","Status":"Enabled","Filter":{"Prefix":"events/"},"Expiration":{"Days":%s}}]}\n' "$LF_RETENTION_DAYS" |
  AXOFLOW_MINIO_CONTAINER="$LF_MINIO_CONTAINER" axoflow_mc_stdin ilm rule import local/langfuse >/dev/null ||
  fail "the expiry rule of the MinIO events/ prefix could not be set"
AXOFLOW_MINIO_CONTAINER="$LF_MINIO_CONTAINER" axoflow_mc ilm rule export local/langfuse | python3 -c '
import json, sys
days = int(sys.argv[1])
for rule in json.load(sys.stdin).get("Rules") or []:
    prefix = (rule.get("Filter") or {}).get("Prefix") or rule.get("Prefix")
    if rule.get("Status") == "Enabled" and prefix == "events/" and (rule.get("Expiration") or {}).get("Days") == days:
        sys.exit(0)
sys.exit(1)
' "$LF_RETENTION_DAYS" || fail "the MinIO expiry rule for events/ is missing"
echo "traces are deleted after $LF_RETENTION_DAYS days"

# ---- the backend's three lines, from file to file, while no deploy runs -------------------------------------------

axoflow_lock || fail "the deploy lock was not got, so backend.env was not changed"
python3 -I - "$LF_DIR/langfuse.env" "$backend_env" "http://127.0.0.1:$LF_PORT$LF_BASE_PATH" <<'PY' || fail "backend.env was not changed"
import os, stat, sys

source, target, url = sys.argv[1:]
values = dict(line.split("=", 1) for line in open(source).read().splitlines() if "=" in line)
wanted = {
    "AXOFLOW_LANGFUSE_URL": url,
    "AXOFLOW_LANGFUSE_PROJECT_ID": values["LANGFUSE_INIT_PROJECT_ID"],
    "AXOFLOW_LANGFUSE_SECRET_KEY": values["LANGFUSE_INIT_PROJECT_SECRET_KEY"],
}
before = open(target, "rb").read()
lines, seen = [], set()
for line in before.splitlines(keepends=True):
    name = line.split(b"=", 1)[0].decode(errors="replace")
    if name not in wanted:
        lines.append(line)
    elif name not in seen:
        seen.add(name)
        ending = line[len(line.rstrip(b"\r\n")):]
        lines.append(f"{name}={wanted[name]}".encode() + ending)
missing = [name for name in wanted if name not in seen]
if missing and lines and not lines[-1].endswith(b"\n"):
    lines[-1] += b"\n"
lines += [f"{name}={wanted[name]}\n".encode() for name in missing]
after = b"".join(lines)
if after != before:
    temporary = target + ".tmp"
    with open(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "wb") as file:
        file.write(after)
    os.chmod(temporary, stat.S_IMODE(os.stat(target).st_mode))
    os.replace(temporary, target)
    print("updated the tracing lines in backend.env")
PY
axoflow_unlock

# ---- the route, last --------------------------------------------------------------------------------------------

# The new file is worked out again from the file as it is now: the build and the wait take long, and a route that was
# added in that time must stay.
plan_nginx "$work/nginx.conf" || fail "the route was not added: edit the shared nginx file by hand, see deploy/langfuse-nginx.conf"

# Says that the file is changed and nginx may not have loaded it, so that a run after a stop or a failed reload does.
pending="$LF_DIR/nginx-reload-pending"
reload_nginx() {
  "$AXOFLOW_DOCKER" exec "$LF_NGINX_CONTAINER" nginx -s reload ||
    fail "nginx could not be reloaded. $LF_NGINX_CONF holds the new route: fix what stopped the reload, then run --apply again"
  rm -f "$pending"
}

# The file is written in place, so the bind mount of it keeps working. No earlier backup is overwritten.
if ! cmp -s "$work/nginx.conf" "$LF_NGINX_CONF"; then
  backup="$LF_NGINX_CONF.bak.axoflow-llmops"
  if [[ -e "$backup" ]] && ! cmp -s "$backup" "$LF_NGINX_CONF"; then
    backup="$backup.$(date -u +%Y%m%dT%H%M%SZ)"
  fi
  cp -p "$LF_NGINX_CONF" "$backup"
  : >"$pending"
  cat "$work/nginx.conf" >"$LF_NGINX_CONF"
  echo "changed $LF_NGINX_CONF; the file before the change is $backup"
  if ! "$AXOFLOW_DOCKER" exec "$LF_NGINX_CONTAINER" nginx -t; then
    cat "$backup" >"$LF_NGINX_CONF"
    rm -f "$pending"
    fail "nginx -t failed: $LF_NGINX_CONF is put back as it was, and nginx was not reloaded"
  fi
  reload_nginx
elif [[ -e "$pending" ]]; then
  "$AXOFLOW_DOCKER" exec "$LF_NGINX_CONTAINER" nginx -t ||
    fail "nginx -t failed, so nginx was not reloaded. Fix $LF_NGINX_CONF, then run --apply again"
  reload_nginx
fi

answer=""
for _ in 1 2 3 4 5 6 7 8 9 10; do
  answer=$(curl -s -o /dev/null --max-time 5 -w '%{http_code}' "$LF_PUBLIC_URL/api/public/ready" 2>/dev/null || true)
  [[ "$answer" == 200 ]] && break
  sleep 1
done
[[ "$answer" == 200 ]] || fail "$LF_PUBLIC_URL/api/public/ready answered HTTP ${answer:-000}, not 200"

echo ""
echo "Langfuse is running at $LF_PUBLIC_URL."
if grep -qx 'AUTH_DISABLE_SIGNUP=true' "$LF_DIR/langfuse.env"; then
  echo "Sign-up is closed."
  exit 0
fi
cat <<EOI
Next steps, by hand:
  1. Now, sign up at $LF_PUBLIC_URL, if you have not. Until sign-up is closed, anyone who reaches that address can sign up.
  2. Run bash deploy/langfuse-setup.sh --close-sign-up.
  3. Follow the rest of "Langfuse" in docs/deploy.md.
EOI
