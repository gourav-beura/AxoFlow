#!/usr/bin/env bash
# Deploys one commit's backend image to the dev backend on cephi-server. CI runs it over SSH after it has sent the image
# and the scripts' manifest to $AXOFLOW_DIR/incoming. Usage: backend-deploy.sh dev <commit>.
#
# In order: it refuses a setup that is missing or scripts that differ from the commit's copies; it loads the image; it
# makes a pre-change backup when a database exists (a failed backup stops here, and the running version is untouched);
# it starts the new image and checks it (the container carries the commit, and an authenticated tools/list returns board
# and step); on failure it starts the previous image and checks that. The database is never restored here. See
# docs/adr/0040-backend-on-cephi-server.md and docs/deploy.md.
set -euo pipefail

script_dir=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=backend-env.sh
source "$script_dir/backend-env.sh"
axoflow_backend_load "${1:-}" || exit 1
commit=${2:-}
if [[ ! "$commit" =~ ^[0-9a-f]{40}$ ]]; then
  echo "usage: backend-deploy.sh dev <40-character commit>" >&2
  exit 2
fi

image="$AXOFLOW_IMAGE_REPO:$commit"
probe_timeout=${AXOFLOW_PROBE_SECONDS:-120}

say() {
  echo "deploy dev $commit: $*"
}

fail() {
  echo "deploy failed: $*" >&2
  exit 1
}

# The token is read here and handed to curl through stdin, so it never appears in a command's arguments or output.
token_config() {
  local token
  token=$(sed -n 's/^AXOFLOW_TOOLS_TOKEN=//p' "$AXOFLOW_DIR/backend.env" | head -n 1)
  printf 'header = "Authorization: Bearer %s"\n' "$token"
}

# True when the backend container runs the commit given, and answers tools/list with board and step only, sent with the
# tailnet host name. The check runs inside the container, where curl is installed and the loopback address is the one
# the server listens on.
answers_as() {
  local want=$1 running label names
  running=$("$AXOFLOW_DOCKER" inspect --format '{{.State.Running}}' "$AXOFLOW_BACKEND_CONTAINER" 2>/dev/null || echo false)
  label=$("$AXOFLOW_DOCKER" inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' \
    "$AXOFLOW_BACKEND_CONTAINER" 2>/dev/null || echo "")
  [[ "$running" == true && "$label" == "$want" ]] || return 1
  names=$(token_config | "$AXOFLOW_DOCKER" exec -i "$AXOFLOW_BACKEND_CONTAINER" curl -sS --max-time 10 --config - \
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

# Waits up to the probe timeout for the commit to answer. Returns 1 when it does not.
wait_for() {
  local want=$1 waited=0
  while (( waited < probe_timeout )); do
    if answers_as "$want"; then
      return 0
    fi
    sleep 2
    waited=$((waited + 2))
  done
  return 1
}

# Starts one commit's image with the compose file, and waits for it to answer.
start() {
  local which=$1
  axoflow_compose "$AXOFLOW_IMAGE_REPO:$which" up -d --remove-orphans >/dev/null
}

# Checks what the installed copies are before anything is loaded or started.
[[ -f "$AXOFLOW_DIR/setup-done" && -f "$AXOFLOW_DIR/db.env" && -f "$AXOFLOW_DIR/backend.env" ]] ||
  fail "the setup is not applied in $AXOFLOW_DIR: run deploy/backend-setup.sh dev --apply from this commit"
[[ -f "$AXOFLOW_DIR/incoming/image.tar.gz" && -f "$AXOFLOW_DIR/incoming/scripts.sha256" ]] ||
  fail "the image and the scripts manifest were not received in $AXOFLOW_DIR/incoming"
(cd "$AXOFLOW_DIR" && axoflow_sha256_check "$AXOFLOW_DIR/incoming/scripts.sha256") ||
  fail "the installed scripts or compose file differ from commit $commit: run deploy/backend-setup.sh dev --apply from that commit"

axoflow_lock || exit 1
trap 'rm -f "$AXOFLOW_DIR/incoming/image.tar.gz"; axoflow_unlock' EXIT

previous=$(cat "$AXOFLOW_DIR/current-commit" 2>/dev/null || true)

say "loading the image"
gunzip -c "$AXOFLOW_DIR/incoming/image.tar.gz" | "$AXOFLOW_DOCKER" load >/dev/null ||
  fail "the image could not be loaded; the running version is untouched"
revision=$("$AXOFLOW_DOCKER" image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image" 2>/dev/null || true)
[[ "$revision" == "$commit" ]] || fail "the loaded image is not commit $commit"

if "$AXOFLOW_DOCKER" container inspect "$AXOFLOW_DB_CONTAINER" >/dev/null 2>&1; then
  say "backing up the database before the change"
  AXOFLOW_LOCK_HELD=1 "$script_dir/backend-backup.sh" dev pre-change ||
    fail "the backup before the change failed; the running version is untouched"
fi

say "starting the new version"
start "$commit" || fail "compose could not start commit $commit; check it with docker compose logs"
if wait_for "$commit"; then
  printf '%s\n' "$commit" >"$AXOFLOW_DIR/current-commit.tmp"
  mv "$AXOFLOW_DIR/current-commit.tmp" "$AXOFLOW_DIR/current-commit"
  if [[ -n "$previous" && "$previous" != "$commit" ]]; then
    printf '%s\n' "$previous" >"$AXOFLOW_DIR/previous-commit"
  fi
  # Keep the current image and the one before it; remove the other images of this app.
  "$AXOFLOW_DOCKER" images --format '{{.Repository}}:{{.Tag}}' "$AXOFLOW_IMAGE_REPO" | while IFS= read -r tag; do
    case "$tag" in
      "$AXOFLOW_IMAGE_REPO:$commit" | "$AXOFLOW_IMAGE_REPO:$previous") ;;
      "$AXOFLOW_IMAGE_REPO:"*) "$AXOFLOW_DOCKER" rmi "$tag" >/dev/null 2>&1 || true ;;
    esac
  done
  rm -f "$AXOFLOW_DIR/incoming/scripts.sha256"
  say "running and checked"
  exit 0
fi

say "the new version did not answer; starting the previous version again"
newest_backup=$(ls -1 "$AXOFLOW_DIR/backups/pre-change-"*.dump 2>/dev/null | sort -r | head -n 1 || true)
if [[ -n "$previous" ]] && "$AXOFLOW_DOCKER" image inspect "$AXOFLOW_IMAGE_REPO:$previous" >/dev/null 2>&1; then
  start "$previous" || true
  if wait_for "$previous"; then
    say "the previous version ($previous) is running again and answers"
  else
    say "the previous version ($previous) did not answer either"
  fi
else
  say "there is no previous version to start"
fi
echo "the database was NOT restored. If the old version cannot run on the migrated database, restore the pre-change backup:" >&2
echo "  $AXOFLOW_DIR/backend-restore.sh dev ${newest_backup:-<no pre-change backup was written>}" >&2
fail "commit $commit did not become healthy"
