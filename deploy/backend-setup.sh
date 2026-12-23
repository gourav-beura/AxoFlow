#!/usr/bin/env bash
# One-time setup of the dev backend on cephi-server. Run by the user, by hand, logged in as cephi, from a checkout of the
# commit:
#
#   bash deploy/backend-setup.sh dev            prints the plan and changes nothing
#   bash deploy/backend-setup.sh dev --apply    makes the changes the plan lists
#
# It checks first (the processor, the commands, the Compose plugin, the ports, Tailscale Serve and the crontab) and stops,
# changing nothing, when something is in the way. It never touches the :443 Tailscale Serve entry, the Forgejo nginx or
# the two site containers. It prints no secret. A second --apply keeps the existing secrets and volume and adds no second
# cron entry. See docs/deploy.md and docs/adr/0040-backend-on-cephi-server.md.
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
  local out status=0
  out=$(crontab -l 2>&1) || status=$?
  if (( status == 0 )); then
    printf '%s\n' "$out"
    return 0
  fi
  if [[ "$out" == *"no crontab for"* ]]; then
    return 0
  fi
  printf '%s\n' "$out" >&2
  return 1
}

write_cron() {
  if [[ -n "$cron_file" ]]; then
    cat >"$cron_file"
  else
    crontab -
  fi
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

container_exists() {
  "$AXOFLOW_DOCKER" container inspect "$1" >/dev/null 2>&1
}

# The lines of `tailscale serve status` that belong to one HTTPS port: the header line of each entry and its proxy lines.
# A header with no port is port 443.
serve_block() {
  printf '%s\n' "$serve_status" | awk -v want="$1" '
    /^https?:\/\// {
      split($1, parts, ":")
      port = parts[3]
      if (port == "") port = (parts[1] == "http") ? 80 : 443
      inside = (port == want)
    }
    inside { print }'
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

# The ports: a port this setup's own containers already hold is fine; another program's is not.
if ! container_exists "$AXOFLOW_DB_CONTAINER" && ! port_is_free "$AXOFLOW_DB_PORT"; then
  stop "port $AXOFLOW_DB_PORT (Postgres on 127.0.0.1) is used by something else"
fi
if ! container_exists "$AXOFLOW_BACKEND_CONTAINER" && ! port_is_free "$AXOFLOW_BACKEND_PORT"; then
  stop "port $AXOFLOW_BACKEND_PORT (the backend on 127.0.0.1) is used by something else"
fi

# Tailscale Serve: its status must be readable. The HTTPS port is ours when its entry already points at the backend.
# An entry that points elsewhere, or a program listening on the port without a Serve entry, stops the setup.
serve_status=$("$AXOFLOW_TAILSCALE" serve status 2>/dev/null) ||
  stop "Tailscale Serve status could not be read: Tailscale must be running and this user allowed to use it"
tailnet_block=$(serve_block "$AXOFLOW_TAILNET_PORT")
if [[ -n "$tailnet_block" ]]; then
  printf '%s\n' "$tailnet_block" | grep -Eq "proxy ${tailscale_target}( |\$)" ||
    stop "Tailscale Serve already uses HTTPS port $AXOFLOW_TAILNET_PORT for something else"
elif ! port_is_free "$AXOFLOW_TAILNET_PORT"; then
  stop "port $AXOFLOW_TAILNET_PORT is used by something else on this machine"
fi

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

# ---- the plan ----------------------------------------------------------------------------------------------------

echo "Plan for the dev backend on this host (no secret is printed):"
echo "  folders   $AXOFLOW_DIR, backups (mode 700), incoming (mode 700)"
if (( have_db_env == 0 )); then
  echo "  secrets   generate db.env and backend.env (mode 600, owner $(id -un))"
else
  echo "  secrets   keep the existing db.env and backend.env"
fi
echo "  files     copy backend-deploy.sh, backend-backup.sh, backend-restore.sh, backend-env.sh and backend.compose.yml"
if (( volume_exists == 1 )); then
  echo "  volume    keep $AXOFLOW_DB_VOLUME (it exists)"
else
  echo "  volume    create the external volume $AXOFLOW_DB_VOLUME"
fi
if printf '%s\n' "$current_cron" | grep -qF "$cron_marker"; then
  echo "  cron      keep the nightly backup entry (already there)"
else
  echo "  cron      add the nightly backup at 03:17: $cron_line"
fi
echo "  tailscale serve --bg --https=$AXOFLOW_TAILNET_PORT $tailscale_target  (HTTPS $AXOFLOW_TAILNET_PORT on the tailnet, not Funnel)"
echo "  not touched: the :443 Serve entry, the Forgejo nginx, the site containers, deploy/host-setup.sh"

if (( apply == 0 )); then
  echo ""
  echo "Nothing was changed. Run again with --apply to make these changes."
  exit 0
fi

# ---- apply ---------------------------------------------------------------------------------------------------------

umask 077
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
    "AXOFLOW_STATIONS=stand-in" >"$AXOFLOW_DIR/backend.env.tmp"
  chmod 600 "$AXOFLOW_DIR/db.env.tmp" "$AXOFLOW_DIR/backend.env.tmp"
  mv "$AXOFLOW_DIR/db.env.tmp" "$AXOFLOW_DIR/db.env"
  mv "$AXOFLOW_DIR/backend.env.tmp" "$AXOFLOW_DIR/backend.env"
  unset db_password token
  echo "generated the secrets files"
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

if ! printf '%s\n' "$current_cron" | grep -qF "$cron_marker"; then
  { printf '%s\n' "$current_cron" | sed '/^$/d'; printf '%s\n' "$cron_line"; } | write_cron
  echo "added the nightly backup entry"
fi

"$AXOFLOW_TAILSCALE" serve --bg --https="$AXOFLOW_TAILNET_PORT" "$tailscale_target" >/dev/null
echo "Tailscale Serve: HTTPS $AXOFLOW_TAILNET_PORT now passes to the backend"

date -u +%Y-%m-%dT%H:%M:%SZ >"$AXOFLOW_DIR/setup-done"

cat <<EOI

Setup is applied. Next steps, by hand, logged in as the cephi user who owns these files:
  1. In the Tailscale admin page, let only the ZBook reach tag:axolab on TCP $AXOFLOW_TAILNET_PORT, and remove or narrow every
     wider rule that also covers that port (docs/deploy.md has the example rule and how to check for wider ones).
  2. Merge the pull request into dev. CI builds the image and runs backend-deploy.sh.
  3. On the ZBook, copy AXOFLOW_TOOLS_TOKEN from $AXOFLOW_DIR/backend.env into Hermes' configuration, with the address
     https://$AXOFLOW_TAILNET_URL/mcp and a timeout above 240 seconds.
  4. Run the server checks in docs/deploy.md, from the ZBook and from one other tailnet device.
EOI
