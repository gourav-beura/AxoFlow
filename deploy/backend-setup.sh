#!/usr/bin/env bash
# One-time setup of the dev backend on cephi-server. Run by the user, by hand, logged in as cephi, from a checkout of the
# commit:
#
#   bash deploy/backend-setup.sh dev            prints the plan and changes nothing
#   bash deploy/backend-setup.sh dev --apply    makes the changes the plan lists
#
# It checks first (the processor, the commands, the Compose plugin, the ports, Tailscale Serve and the crontab) and stops,
# changing nothing, when something is in the way. It asks for the dashboard's one login, the one that may create the first account, on standard input when backend.env
# has no valid one, checks it, and keeps it in backend.env only: it is printed nowhere. A blank or malformed login line is
# replaced; every other line is kept. It never touches the :443 Tailscale Serve
# entry, the Forgejo nginx or the two site containers. It prints no secret. A second --apply keeps the existing secrets and volumes and adds no second
# cron entry. It also makes the file store's secrets (minio.env) and volume, adds the storage lines that backend.env does
# not have, and pulls the store's image, so that a deploy needs no registry. See docs/deploy.md and
# docs/adr/0049-resume-files-in-minio.md. It makes the worker's token (worker.env) and tells the backend where the
# worker is, and says how to install the worker's firewall when it is missing (docs/adr/0062-live-filling.md).
set -euo pipefail

script_dir=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=backend-env.sh
source "$script_dir/backend-env.sh"

usage() {
  echo "usage: backend-setup.sh dev [--apply]" >&2
  exit 2
}

[[ $# -ge 1 ]] || usage
environment=$1
shift
apply=0
case "${1:-}" in
  "") ;;
  --apply) apply=1 ;;
  *) usage ;;
esac
[[ $# -le 1 ]] || usage
axoflow_backend_load "$environment" || exit 1

cron_marker="# axoflow-backend-$AXOFLOW_ENVIRONMENT nightly backup"
cron_line="17 3 * * * $AXOFLOW_DIR/backend-backup.sh $AXOFLOW_ENVIRONMENT nightly >>$AXOFLOW_DIR/backups/backup.log 2>&1 $cron_marker"
tailscale_target="http://127.0.0.1:$AXOFLOW_BACKEND_PORT"
dashboard_target="http://127.0.0.1:$AXOFLOW_DASHBOARD_PORT"
cron_file=${AXOFLOW_CRON_FILE:-}

stop() {
  echo "setup stopped, nothing was changed: $*" >&2
  exit 1
}

# Reads the current crontab, from the file the container check uses or from the user's crontab. A user with no crontab
# has an empty one. Any other failure is returned as a failure, so the caller stops instead of writing back a partial
# crontab, which would remove the user's other entries.
read_cron() {
  if [[ -n "$cron_file" ]]; then
    if [[ -f "$cron_file" ]]; then
      cat "$cron_file"
    fi
    return 0
  fi
  # Only the standard output is the crontab: a warning on stderr must not be written back into it.
  local out message
  if out=$(crontab -l 2>/dev/null); then
    printf '%s\n' "$out"
    return 0
  fi
  message=$(crontab -l 2>&1 >/dev/null) || true
  if [[ "$message" == *"no crontab for"* ]]; then
    return 0
  fi
  printf '%s\n' "$message" >&2
  return 1
}

write_cron() {
  if [[ -n "$cron_file" ]]; then
    cat >"$cron_file"
  else
    crontab -
  fi
}

# True when the one login is a valid login: exactly one @, text on both sides, and only visible ASCII that is not a quote,
# $, #, backslash, comma or =. The login is read from standard input, so it is in no argument.
login_is_valid() {
  python3 -c '
import sys
login = sys.stdin.read()
refused = set("\"\x27$#\\,=")
ok = (login.count("@") == 1 and not login.startswith("@") and not login.endswith("@")
      and all(0x21 <= ord(c) <= 0x7e and c not in refused for c in login))
sys.exit(0 if ok else 1)
' < <(printf '%s' "$1")
}

# True when nothing listens on 127.0.0.1 at this port. A program on all addresses or on loopback fails the bind.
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

# The body of the dashboard's refusal, as apps/backend/src/access.rs writes it (the fast tests compare the two).
dashboard_refusal='{"code":"forbidden","message":"This address may not use the dashboard."}'

# True when the dashboard's own refusal answers at its port: a request with no login gets 403 and exactly that body.
# A status alone is not enough, since another program may answer 403 too. Only a running dashboard passes.
dashboard_port_is_ours() {
  [[ "$(curl -s --max-time 3 -w '\n%{http_code}' "$dashboard_target/api/jobs" 2>/dev/null || true)" == "$dashboard_refusal"$'\n'403 ]]
}

# True when backend.env holds exactly one dashboard login line and `serve` accepts its value.
dashboard_login_is_set() {
  [[ "$(grep -c '^AXOFLOW_DASHBOARD_LOGIN=' "$1")" == 1 ]] &&
    login_is_valid "$(sed -n 's/^AXOFLOW_DASHBOARD_LOGIN=//p' "$1")"
}

# True when nothing listens at this port on any address of this machine, the tailnet address included.
port_is_free_everywhere() {
  python3 -c '
import errno, socket, sys
for family, address in ((socket.AF_INET, "0.0.0.0"), (socket.AF_INET6, "::")):
    try:
        s = socket.socket(family)
    except OSError:
        continue
    try:
        if family == socket.AF_INET6:
            s.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
        s.bind((address, int(sys.argv[1])))
    except OSError as error:
        if error.errno == errno.EADDRINUSE:
            sys.exit(1)
    finally:
        s.close()
' "$1"
}

# True when the container is running, and so is the one that holds its port. A stopped or restarting one does not.
container_running() {
  [[ "$("$AXOFLOW_DOCKER" inspect --format '{{.State.Status}}' "$1" 2>/dev/null || true)" == running ]]
}

# Reads `tailscale serve status --json` on stdin and says how one port is used: free, ours (one HTTPS entry whose only
# path goes to the backend, not on Funnel) or other (a TCP forward, another target or path, Funnel, a foreground serve).
serve_use() {
  python3 -c '
import json, sys
port, target = sys.argv[1], sys.argv[2]
config = json.load(sys.stdin) or {}

def parts(entry):
    tcp = (entry.get("TCP") or {}).get(port)
    web = [value for name, value in (entry.get("Web") or {}).items() if name.rsplit(":", 1)[-1] == port]
    funnel = [name for name, on in (entry.get("AllowFunnel") or {}).items() if on and name.rsplit(":", 1)[-1] == port]
    return tcp, web, funnel

tcp, web, funnel = parts(config)
foreground = any(any(parts(entry)) for entry in (config.get("Foreground") or {}).values())
if not (tcp or web or funnel or foreground):
    print("free")
elif (tcp == {"HTTPS": True} and web and not funnel and not foreground
      and all(value.get("Handlers") == {"/": {"Proxy": target}} for value in web)):
    print("ours")
else:
    print("other")
' "$1" "$2"
}

# ---- checks: every one stops the setup before any change --------------------------------------------------------

[[ "$AXOFLOW_MACHINE" == x86_64 ]] ||
  stop "this processor is $AXOFLOW_MACHINE; the image is built for x86_64 (amd64), as on the GitHub runner"
for command in "$AXOFLOW_DOCKER" "$AXOFLOW_TAILSCALE" curl python3 gzip; do
  if ! command -v "$command" >/dev/null 2>&1; then
    stop "$command is not installed or not on PATH"
  fi
done
if [[ -z "$cron_file" ]] && ! command -v crontab >/dev/null 2>&1; then
  stop "crontab is not installed"
fi
"$AXOFLOW_DOCKER" info >/dev/null 2>&1 || stop "Docker is not running"
"$AXOFLOW_DOCKER" compose version >/dev/null 2>&1 || stop "the Docker Compose plugin is not installed or not working"

# The ports: a port this setup's own running container holds is fine; another program's is not.
if ! container_running "$AXOFLOW_DB_CONTAINER" && ! port_is_free "$AXOFLOW_DB_PORT"; then
  stop "port $AXOFLOW_DB_PORT (Postgres on 127.0.0.1) is used by something else"
fi
if ! container_running "$AXOFLOW_BACKEND_CONTAINER" && ! port_is_free "$AXOFLOW_BACKEND_PORT"; then
  stop "port $AXOFLOW_BACKEND_PORT (the backend on 127.0.0.1) is used by something else"
fi
if ! container_running "$AXOFLOW_MINIO_CONTAINER" && ! port_is_free "$AXOFLOW_MINIO_PORT"; then
  stop "port $AXOFLOW_MINIO_PORT (the file store on 127.0.0.1) is used by something else"
fi
if ! container_running "$AXOFLOW_WORKER_CONTAINER" && ! port_is_free "$AXOFLOW_WORKER_PORT"; then
  stop "port $AXOFLOW_WORKER_PORT (the worker on 127.0.0.1) is used by something else"
fi
# The dashboard port: a running backend from before the dashboard does not hold it, so a running container is no proof.
# The port is ours only when it answers with the dashboard's own refusal.
if ! port_is_free "$AXOFLOW_DASHBOARD_PORT" && ! dashboard_port_is_ours; then
  stop "port $AXOFLOW_DASHBOARD_PORT (the dashboard on 127.0.0.1) is used by something else"
fi

# Tailscale Serve: its status must be readable. The HTTPS port is ours when its entry already goes to the backend and to
# nothing else. Any other use of it, or a program listening on the port without a Serve entry, stops the setup.
serve_status=$("$AXOFLOW_TAILSCALE" serve status --json 2>/dev/null) ||
  stop "Tailscale Serve status could not be read: Tailscale must be running and this user allowed to use it"
tailnet_use=$(serve_use "$AXOFLOW_TAILNET_PORT" "$tailscale_target" <<<"$serve_status" 2>/dev/null) ||
  stop "Tailscale Serve status could not be understood, so HTTPS port $AXOFLOW_TAILNET_PORT cannot be checked"
case "$tailnet_use" in
  ours) ;;
  free)
    port_is_free_everywhere "$AXOFLOW_TAILNET_PORT" ||
      stop "port $AXOFLOW_TAILNET_PORT is used by something else on this machine"
    ;;
  *) stop "Tailscale Serve already uses HTTPS port $AXOFLOW_TAILNET_PORT for something else" ;;
esac

# The dashboard's HTTPS port, checked the same way as the tools port, against the dashboard's own target.
dashboard_use=$(serve_use "$AXOFLOW_DASHBOARD_TAILNET_PORT" "$dashboard_target" <<<"$serve_status" 2>/dev/null) ||
  stop "Tailscale Serve status could not be understood, so HTTPS port $AXOFLOW_DASHBOARD_TAILNET_PORT cannot be checked"
case "$dashboard_use" in
  ours) ;;
  free)
    port_is_free_everywhere "$AXOFLOW_DASHBOARD_TAILNET_PORT" ||
      stop "port $AXOFLOW_DASHBOARD_TAILNET_PORT is used by something else on this machine"
    ;;
  *) stop "Tailscale Serve already uses HTTPS port $AXOFLOW_DASHBOARD_TAILNET_PORT for something else" ;;
esac

current_cron=$(read_cron) ||
  stop "the crontab could not be read, so no entry was changed (writing back a partial crontab would remove other entries)"

volume_exists=0
if "$AXOFLOW_DOCKER" volume inspect "$AXOFLOW_DB_VOLUME" >/dev/null 2>&1; then
  volume_exists=1
fi
have_db_env=0
have_backend_env=0
[[ -f "$AXOFLOW_DIR/db.env" ]] && have_db_env=1
[[ -f "$AXOFLOW_DIR/backend.env" ]] && have_backend_env=1
if (( have_db_env != have_backend_env )); then
  missing=backend.env
  (( have_backend_env == 1 )) && missing=db.env
  stop "$missing is missing from $AXOFLOW_DIR while the other secrets file exists; new credentials would not match"
fi
if (( have_db_env == 0 && volume_exists == 1 )); then
  stop "the database volume $AXOFLOW_DB_VOLUME exists but its secrets files are missing; new credentials would not open it"
fi

# The file store: its secrets and volume, the storage lines of backend.env, and its image.
minio_volume_exists=0
if "$AXOFLOW_DOCKER" volume inspect "$AXOFLOW_MINIO_VOLUME" >/dev/null 2>&1; then
  minio_volume_exists=1
fi
have_minio_env=0
[[ -f "$AXOFLOW_DIR/minio.env" ]] && have_minio_env=1
if (( have_minio_env == 0 && minio_volume_exists == 1 )); then
  stop "the file store's volume $AXOFLOW_MINIO_VOLUME exists but $AXOFLOW_DIR/minio.env is missing; new credentials would not open it"
fi
storage_names=(AXOFLOW_STORAGE_ENDPOINT AXOFLOW_STORAGE_BUCKET AXOFLOW_STORAGE_ACCESS_KEY AXOFLOW_STORAGE_SECRET_KEY)
need_storage_lines=0
for name in "${storage_names[@]}"; do
  if (( have_minio_env == 0 || have_backend_env == 0 )) || ! grep -q "^$name=" "$AXOFLOW_DIR/backend.env"; then
    need_storage_lines=1
  fi
done
have_image=0
if "$AXOFLOW_DOCKER" image inspect "$AXOFLOW_MINIO_IMAGE" >/dev/null 2>&1; then
  have_image=1
fi

# The worker's token is in worker.env, and backend.env names the worker and holds the same token.
have_worker_env=0
[[ -f "$AXOFLOW_DIR/worker.env" ]] && have_worker_env=1
need_worker_lines=0
for name in AXOFLOW_WORKER_URL AXOFLOW_WORKER_TOKEN; do
  if (( have_worker_env == 0 || have_backend_env == 0 )) || ! grep -q "^$name=" "$AXOFLOW_DIR/backend.env"; then
    need_worker_lines=1
  fi
done
# The worker tries to reach the server's tailnet address, and refuses to fill if it can. With no address it refuses too,
# so a worker.env that has none gets one on a later run.
tailnet_address=$("$AXOFLOW_TAILSCALE" ip -4 2>/dev/null | head -n 1 || true)
[[ "$tailnet_address" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || tailnet_address=""
add_tailnet_address=0
if (( have_worker_env == 1 )) && [[ -n "$tailnet_address" ]] &&
  ! grep -q '^AXOFLOW_WORKER_TAILNET_ADDRESS=.' "$AXOFLOW_DIR/worker.env"; then
  add_tailnet_address=1
fi
firewall_installed=0
if command -v "$AXOFLOW_SYSTEMCTL" >/dev/null 2>&1 &&
  "$AXOFLOW_SYSTEMCTL" is-active --quiet axoflow-worker-firewall.service >/dev/null 2>&1; then
  firewall_installed=1
fi

# The dashboard login: asked for only when backend.env has no valid one, and checked before any change. Only --apply
# reads it.
need_login=0
if (( have_backend_env == 0 )) || ! dashboard_login_is_set "$AXOFLOW_DIR/backend.env"; then
  need_login=1
fi
replace_login=0
if (( have_backend_env == 1 && need_login == 1 )) && grep -q '^AXOFLOW_DASHBOARD_LOGIN=' "$AXOFLOW_DIR/backend.env"; then
  replace_login=1
fi
dashboard_login=""
if (( apply == 1 && need_login == 1 )); then
  echo "Enter the one Tailscale login that may create the first account (for example name@example.com), then press Enter. It is kept in backend.env and not printed:" >&2
  IFS= read -r dashboard_login || true
  login_is_valid "$dashboard_login" ||
    stop "the dashboard login is not valid: give one login with a single @ and no spaces, quotes, dollar sign, #, backslash, comma or ="
fi

# ---- the plan ----------------------------------------------------------------------------------------------------

echo "Plan for the dev backend on this host (no secret is printed):"
echo "  folders   $AXOFLOW_DIR, backups (mode 700), incoming (mode 700)"
if (( have_db_env == 0 )); then
  echo "  secrets   generate db.env and backend.env (mode 600, owner $(id -un))"
else
  echo "  secrets   keep the existing db.env and backend.env"
fi
if (( have_minio_env == 0 )); then
  echo "  store     generate minio.env (mode 600) with the file store's credentials"
else
  echo "  store     keep the existing minio.env"
fi
if (( need_storage_lines == 1 )); then
  echo "  storage   add the file store's address, bucket and credentials to backend.env"
else
  echo "  storage   keep the storage lines in backend.env"
fi
if (( have_image == 1 )); then
  echo "  image     keep the file store image (already pulled): $AXOFLOW_MINIO_IMAGE"
else
  echo "  image     pull the file store image: $AXOFLOW_MINIO_IMAGE"
fi
echo "  port      the file store on 127.0.0.1:$AXOFLOW_MINIO_PORT only, with its console off and no Tailscale entry"
if (( minio_volume_exists == 1 )); then
  echo "  volume    keep $AXOFLOW_MINIO_VOLUME (it exists)"
else
  echo "  volume    create the external volume $AXOFLOW_MINIO_VOLUME"
fi
if (( have_worker_env == 0 )); then
  echo "  worker    generate worker.env (mode 600) with the worker's token"
else
  echo "  worker    keep the existing worker.env"
fi
if (( add_tailnet_address == 1 )); then
  echo "  worker    add the server's tailnet address to worker.env, which has none"
fi
if (( need_worker_lines == 1 )); then
  echo "  worker    add the worker's address and token to backend.env"
fi
echo "  port      the worker on 127.0.0.1:$AXOFLOW_WORKER_PORT only, with no Tailscale entry"
if (( firewall_installed == 0 )); then
  echo "  firewall  missing: filling stays off until you run, once: sudo bash $script_dir/worker-firewall.sh install"
fi
echo "  files     copy backend-deploy.sh, backend-backup.sh, backend-restore.sh, backend-env.sh and backend.compose.yml"
if (( volume_exists == 1 )); then
  echo "  volume    keep $AXOFLOW_DB_VOLUME (it exists)"
else
  echo "  volume    create the external volume $AXOFLOW_DB_VOLUME"
fi
if grep -qF -- "$cron_marker" <<<"$current_cron"; then
  echo "  cron      keep the nightly backup entry (already there)"
else
  echo "  cron      add the nightly backup at 03:17: $cron_line"
fi
if (( replace_login == 1 )); then
  echo "  login     the login line in backend.env is blank, malformed or given twice: ask for the dashboard's one login on standard input (with --apply), and replace that line"
elif (( need_login == 1 )); then
  echo "  login     ask for the dashboard's one login on standard input (with --apply), and keep it in backend.env"
else
  echo "  login     keep the dashboard login already in backend.env"
fi
echo "  tailscale serve --bg --https=$AXOFLOW_TAILNET_PORT $tailscale_target  (HTTPS $AXOFLOW_TAILNET_PORT on the tailnet, not Funnel)"
if [[ "$dashboard_use" == ours ]]; then
  echo "  keep the Serve entry for HTTPS $AXOFLOW_DASHBOARD_TAILNET_PORT (already there)"
else
  echo "  tailscale serve --bg --https=$AXOFLOW_DASHBOARD_TAILNET_PORT $dashboard_target  (HTTPS $AXOFLOW_DASHBOARD_TAILNET_PORT for the dashboard, not Funnel)"
fi
echo "  not touched: the :443 Serve entry, the Forgejo nginx, the site containers, deploy/host-setup.sh"

if (( apply == 0 )); then
  echo ""
  echo "Nothing was changed. Run again with --apply to make these changes."
  exit 0
fi

# ---- apply ---------------------------------------------------------------------------------------------------------

umask 077
# The setup counts as applied only when this run finishes.
rm -f "$AXOFLOW_DIR/setup-done"
mkdir -p "$AXOFLOW_DIR/backups" "$AXOFLOW_DIR/incoming"
chmod 700 "$AXOFLOW_DIR/backups" "$AXOFLOW_DIR/incoming"

if (( have_db_env == 0 )); then
  # Generated here, never printed. Letters and digits only, so DATABASE_URL keeps the shape the store accepts.
  db_password=$(python3 -c 'import secrets, string; print("".join(secrets.choice(string.ascii_letters + string.digits) for _ in range(40)))')
  token=$(python3 -c 'import secrets, string; print("".join(secrets.choice(string.ascii_letters + string.digits) for _ in range(48)))')
  printf '%s\n' \
    "POSTGRES_USER=$AXOFLOW_DB_USER" \
    "POSTGRES_DB=$AXOFLOW_DB_NAME" \
    "POSTGRES_PASSWORD=$db_password" >"$AXOFLOW_DIR/db.env.tmp"
  printf '%s\n' \
    "DATABASE_URL=postgres://$AXOFLOW_DB_USER:$db_password@127.0.0.1:$AXOFLOW_DB_CONNECT_PORT/$AXOFLOW_DB_NAME" \
    "AXOFLOW_TOOLS_ADDR=127.0.0.1:$AXOFLOW_BACKEND_PORT" \
    "AXOFLOW_TOOLS_HOSTS=$AXOFLOW_TAILNET_URL" \
    "AXOFLOW_TOOLS_TOKEN=$token" \
    "AXOFLOW_STATIONS=stand-in" \
    "AXOFLOW_DASHBOARD_LOGIN=$dashboard_login" >"$AXOFLOW_DIR/backend.env.tmp"
  chmod 600 "$AXOFLOW_DIR/db.env.tmp" "$AXOFLOW_DIR/backend.env.tmp"
  # The two files are put in place together: one without the other would stop every later run.
  trap '' HUP INT TERM
  mv "$AXOFLOW_DIR/db.env.tmp" "$AXOFLOW_DIR/db.env"
  mv "$AXOFLOW_DIR/backend.env.tmp" "$AXOFLOW_DIR/backend.env"
  trap - HUP INT TERM
  unset db_password token
  echo "generated the secrets files"
fi
if (( have_backend_env == 1 && need_login == 1 )); then
  # The one line is added at the end, after every other line, which are kept as they are. A line that held no valid login
  # is left out. A last line with no newline gets one first.
  sed '/^AXOFLOW_DASHBOARD_LOGIN=/d' "$AXOFLOW_DIR/backend.env" >"$AXOFLOW_DIR/backend.env.tmp"
  if [[ -s "$AXOFLOW_DIR/backend.env.tmp" && -n "$(tail -c 1 "$AXOFLOW_DIR/backend.env.tmp")" ]]; then
    echo >>"$AXOFLOW_DIR/backend.env.tmp"
  fi
  printf '%s\n' "AXOFLOW_DASHBOARD_LOGIN=$dashboard_login" >>"$AXOFLOW_DIR/backend.env.tmp"
  chmod 600 "$AXOFLOW_DIR/backend.env.tmp"
  mv "$AXOFLOW_DIR/backend.env.tmp" "$AXOFLOW_DIR/backend.env"
  unset dashboard_login
  if (( replace_login == 1 )); then
    echo "replaced the dashboard login in backend.env"
  else
    echo "added the dashboard login to backend.env"
  fi
fi

if (( have_minio_env == 0 )); then
  store_key=$(python3 -c 'import secrets, string; print("".join(secrets.choice(string.ascii_letters + string.digits) for _ in range(20)))')
  store_secret=$(python3 -c 'import secrets, string; print("".join(secrets.choice(string.ascii_letters + string.digits) for _ in range(48)))')
  printf '%s\n' "MINIO_ROOT_USER=$store_key" "MINIO_ROOT_PASSWORD=$store_secret" >"$AXOFLOW_DIR/minio.env.tmp"
  chmod 600 "$AXOFLOW_DIR/minio.env.tmp"
  mv "$AXOFLOW_DIR/minio.env.tmp" "$AXOFLOW_DIR/minio.env"
  unset store_key store_secret
  echo "generated minio.env"
fi
if (( need_storage_lines == 1 )); then
  # Every other line is kept as it is. Storage lines from an earlier store go when its credentials are new.
  if (( have_minio_env == 0 )); then
    sed '/^AXOFLOW_STORAGE_/d' "$AXOFLOW_DIR/backend.env" >"$AXOFLOW_DIR/backend.env.tmp"
  else
    cat "$AXOFLOW_DIR/backend.env" >"$AXOFLOW_DIR/backend.env.tmp"
  fi
  if [[ -s "$AXOFLOW_DIR/backend.env.tmp" && -n "$(tail -c 1 "$AXOFLOW_DIR/backend.env.tmp")" ]]; then
    echo >>"$AXOFLOW_DIR/backend.env.tmp"
  fi
  # Each value goes from file to file, so none is in an argument.
  for name in "${storage_names[@]}"; do
    grep -q "^$name=" "$AXOFLOW_DIR/backend.env.tmp" && continue
    case "$name" in
      AXOFLOW_STORAGE_ENDPOINT) echo "$name=$AXOFLOW_STORAGE_CONNECT" ;;
      AXOFLOW_STORAGE_BUCKET) echo "$name=$AXOFLOW_BUCKET" ;;
      AXOFLOW_STORAGE_ACCESS_KEY) sed -n "s/^MINIO_ROOT_USER=/$name=/p" "$AXOFLOW_DIR/minio.env" ;;
      AXOFLOW_STORAGE_SECRET_KEY) sed -n "s/^MINIO_ROOT_PASSWORD=/$name=/p" "$AXOFLOW_DIR/minio.env" ;;
    esac >>"$AXOFLOW_DIR/backend.env.tmp"
  done
  chmod 600 "$AXOFLOW_DIR/backend.env.tmp"
  mv "$AXOFLOW_DIR/backend.env.tmp" "$AXOFLOW_DIR/backend.env"
  echo "added the storage lines to backend.env"
fi

if (( have_worker_env == 0 )); then
  worker_token=$(python3 -c 'import secrets, string; print("".join(secrets.choice(string.ascii_letters + string.digits) for _ in range(48)))')
  printf '%s\n' "AXOFLOW_WORKER_TOKEN=$worker_token" "AXOFLOW_WORKER_TAILNET_ADDRESS=$tailnet_address" \
    >"$AXOFLOW_DIR/worker.env.tmp"
  chmod 600 "$AXOFLOW_DIR/worker.env.tmp"
  mv "$AXOFLOW_DIR/worker.env.tmp" "$AXOFLOW_DIR/worker.env"
  unset worker_token
  echo "generated worker.env"
fi
if (( add_tailnet_address == 1 )); then
  # The token stays, and goes from file to file.
  sed '/^AXOFLOW_WORKER_TAILNET_ADDRESS=/d' "$AXOFLOW_DIR/worker.env" >"$AXOFLOW_DIR/worker.env.tmp"
  echo "AXOFLOW_WORKER_TAILNET_ADDRESS=$tailnet_address" >>"$AXOFLOW_DIR/worker.env.tmp"
  chmod 600 "$AXOFLOW_DIR/worker.env.tmp"
  mv "$AXOFLOW_DIR/worker.env.tmp" "$AXOFLOW_DIR/worker.env"
  echo "added the tailnet address to worker.env"
fi
if (( need_worker_lines == 1 )); then
  # Every other line is kept as it is. The token goes from file to file, so it is in no argument.
  sed '/^AXOFLOW_WORKER_/d' "$AXOFLOW_DIR/backend.env" >"$AXOFLOW_DIR/backend.env.tmp"
  if [[ -s "$AXOFLOW_DIR/backend.env.tmp" && -n "$(tail -c 1 "$AXOFLOW_DIR/backend.env.tmp")" ]]; then
    echo >>"$AXOFLOW_DIR/backend.env.tmp"
  fi
  echo "AXOFLOW_WORKER_URL=http://127.0.0.1:$AXOFLOW_WORKER_PORT" >>"$AXOFLOW_DIR/backend.env.tmp"
  sed -n '/^AXOFLOW_WORKER_TOKEN=/p' "$AXOFLOW_DIR/worker.env" >>"$AXOFLOW_DIR/backend.env.tmp"
  chmod 600 "$AXOFLOW_DIR/backend.env.tmp"
  mv "$AXOFLOW_DIR/backend.env.tmp" "$AXOFLOW_DIR/backend.env"
  echo "added the worker lines to backend.env"
fi

install -m 755 "$script_dir/backend-deploy.sh" "$AXOFLOW_DIR/backend-deploy.sh"
install -m 755 "$script_dir/backend-backup.sh" "$AXOFLOW_DIR/backend-backup.sh"
install -m 755 "$script_dir/backend-restore.sh" "$AXOFLOW_DIR/backend-restore.sh"
install -m 644 "$script_dir/backend-env.sh" "$AXOFLOW_DIR/backend-env.sh"
install -m 644 "$script_dir/backend.compose.yml" "$AXOFLOW_DIR/backend.compose.yml"

if (( volume_exists == 0 )); then
  "$AXOFLOW_DOCKER" volume create --label axoflow-backend="$AXOFLOW_ENVIRONMENT" "$AXOFLOW_DB_VOLUME" >/dev/null
  echo "created the volume $AXOFLOW_DB_VOLUME"
fi

if (( minio_volume_exists == 0 )); then
  "$AXOFLOW_DOCKER" volume create --label axoflow-backend="$AXOFLOW_ENVIRONMENT" "$AXOFLOW_MINIO_VOLUME" >/dev/null
  echo "created the volume $AXOFLOW_MINIO_VOLUME"
fi
if (( have_image == 0 )); then
  "$AXOFLOW_DOCKER" pull "$AXOFLOW_MINIO_IMAGE" >/dev/null ||
    { echo "setup is NOT complete: the file store image could not be pulled. Run it again when the registry answers." >&2; exit 1; }
  echo "pulled the file store image"
fi

if ! grep -qF -- "$cron_marker" <<<"$current_cron"; then
  {
    if [[ -n "$current_cron" ]]; then printf '%s\n' "$current_cron"; fi
    printf '%s\n' "$cron_line"
  } | write_cron
  echo "added the nightly backup entry"
fi

# Tailscale's own output is shown: it may ask for HTTPS to be turned on for the tailnet, with a link to follow.
if ! "$AXOFLOW_TAILSCALE" serve --bg --https="$AXOFLOW_TAILNET_PORT" "$tailscale_target"; then
  echo "setup is NOT complete: Tailscale refused the Serve change (its message is above)." >&2
  echo "Done already: the folders, secrets, scripts, volume and cron entry. Not done: HTTPS $AXOFLOW_TAILNET_PORT and the setup-done marker, so CI does not deploy yet." >&2
  echo "Fix what Tailscale says (for access denied: sudo tailscale set --operator=$(id -un)), then run bash deploy/backend-setup.sh $AXOFLOW_ENVIRONMENT --apply again. It keeps the secrets and the volume and adds no second cron entry." >&2
  exit 1
fi
echo "Tailscale Serve: HTTPS $AXOFLOW_TAILNET_PORT now passes to the backend"

if [[ "$dashboard_use" != ours ]]; then
  if ! "$AXOFLOW_TAILSCALE" serve --bg --https="$AXOFLOW_DASHBOARD_TAILNET_PORT" "$dashboard_target"; then
    echo "setup is NOT complete: Tailscale refused the dashboard's Serve change (its message is above)." >&2
    echo "Done already: the folders, secrets, scripts, volume, cron entry and HTTPS $AXOFLOW_TAILNET_PORT. Not done: HTTPS $AXOFLOW_DASHBOARD_TAILNET_PORT and the setup-done marker, so CI does not deploy yet." >&2
    echo "Fix what Tailscale says, then run bash deploy/backend-setup.sh $AXOFLOW_ENVIRONMENT --apply again. It keeps the secrets and the volume and adds no second cron entry." >&2
    exit 1
  fi
  echo "Tailscale Serve: HTTPS $AXOFLOW_DASHBOARD_TAILNET_PORT now passes to the dashboard"
fi

date -u +%Y-%m-%dT%H:%M:%SZ >"$AXOFLOW_DIR/setup-done"

if ! grep -q '^AXOFLOW_WORKER_TAILNET_ADDRESS=.' "$AXOFLOW_DIR/worker.env"; then
  cat <<EOW

Filling forms is off: the worker will not fill without this server's tailnet address, and 'tailscale ip -4' gave none.
Check that Tailscale is up, then run this setup again with --apply, before the next deploy.
EOW
fi

if (( firewall_installed == 0 )); then
  cat <<EOW

Filling forms is off: the worker's firewall is not installed. The backend deploys and works without it. Run once:
  sudo bash $script_dir/worker-firewall.sh install
EOW
fi

cat <<EOI

Setup is applied. Next steps, by hand, logged in as the cephi user who owns these files:
  1. Check that the Tailscale policy step in docs/deploy.md is done (it comes before this setup): on tag:axolab, only
     the ZBook reaches TCP $AXOFLOW_TAILNET_PORT, only the devices you open the dashboard from reach TCP $AXOFLOW_DASHBOARD_TAILNET_PORT,
     and no wider rule covers either port.
  2. Merge the pull request into dev. CI builds the image and runs backend-deploy.sh.
  3. On the ZBook, copy AXOFLOW_TOOLS_TOKEN from $AXOFLOW_DIR/backend.env into Hermes' configuration, with the address
     https://$AXOFLOW_TAILNET_URL/mcp and a timeout above 240 seconds.
  4. Run the server checks in docs/deploy.md, for both addresses. Until the merge is deployed, $AXOFLOW_DASHBOARD_TAILNET_PORT
     answers with a gateway error (502).
EOI
