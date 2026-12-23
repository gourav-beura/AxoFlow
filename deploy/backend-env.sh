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
      echo "usage: dev (the only environment set up so far)" >&2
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
  AXOFLOW_TAILNET_HOST="${AXOFLOW_TAILNET_HOST:-cephilab.tail6bc98a.ts.net}"
  AXOFLOW_TAILNET_PORT="${AXOFLOW_TAILNET_PORT:-8444}"
  # The port the database answers on as seen from the backend. With host networking that is the published port.
  AXOFLOW_DB_CONNECT_PORT="${AXOFLOW_DB_CONNECT_PORT:-$AXOFLOW_DB_PORT}"
  # host on the server, so the backend listens on the server's loopback. The container check sets
  # container:<database> to share the database's network instead, because Docker Desktop's host mode differs.
  AXOFLOW_BACKEND_NETWORK_MODE="${AXOFLOW_BACKEND_NETWORK_MODE:-host}"
  AXOFLOW_DB_IMAGE="${AXOFLOW_DB_IMAGE:-postgres:18.7-bookworm@sha256:d010eedf02d9fddccef1645e12d6ea4154b2b412606e130bc2149740613fcbc0}"
  AXOFLOW_DB_NAME=axoflow
  AXOFLOW_DB_USER=axoflow
  AXOFLOW_BACKUP_KEEP_NIGHTLY=14
  AXOFLOW_BACKUP_KEEP_CHANGE=10
  AXOFLOW_TAILNET_URL="$AXOFLOW_TAILNET_HOST:$AXOFLOW_TAILNET_PORT"

  # The commands the scripts use. The container check replaces the ones that change the server.
  AXOFLOW_DOCKER="${AXOFLOW_DOCKER:-docker}"
  AXOFLOW_TAILSCALE="${AXOFLOW_TAILSCALE:-tailscale}"
  AXOFLOW_MACHINE="${AXOFLOW_MACHINE:-$(uname -m)}"
  export AXOFLOW_ENVIRONMENT AXOFLOW_ROOT AXOFLOW_DIR AXOFLOW_PROJECT AXOFLOW_BACKEND_CONTAINER AXOFLOW_DB_CONTAINER
  export AXOFLOW_DB_VOLUME AXOFLOW_IMAGE_REPO AXOFLOW_BACKEND_PORT AXOFLOW_DB_PORT AXOFLOW_TAILNET_HOST
  export AXOFLOW_TAILNET_PORT AXOFLOW_DB_CONNECT_PORT AXOFLOW_BACKEND_NETWORK_MODE AXOFLOW_DB_IMAGE
  export AXOFLOW_DB_NAME AXOFLOW_DB_USER AXOFLOW_TAILNET_URL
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

# Waits for a lock folder, made with mkdir, which macOS and Ubuntu both have. A second holder waits for up to 10 minutes and then
# fails with a message. Returns 1 when the lock is not got.
axoflow_lock() {
  local lock="$AXOFLOW_DIR/.lock" waited=0
  if [[ ! -d "$AXOFLOW_DIR" ]]; then
    echo "the backend folder $AXOFLOW_DIR does not exist: run deploy/backend-setup.sh dev --apply first" >&2
    return 1
  fi
  while ! mkdir "$lock" 2>/dev/null; do
    if (( waited >= 600 )); then
      echo "another deploy, backup or restore has held the lock for 10 minutes: $lock (remove it only if no such job runs)" >&2
      return 1
    fi
    sleep 1
    waited=$((waited + 1))
  done
  AXOFLOW_LOCKED_BY_US=1
  return 0
}

axoflow_unlock() {
  if [[ "${AXOFLOW_LOCKED_BY_US:-0}" == 1 ]]; then
    rmdir "$AXOFLOW_DIR/.lock" 2>/dev/null || true
    AXOFLOW_LOCKED_BY_US=0
  fi
}

# Runs docker compose for the dev backend, with the values above exported for the compose file.
axoflow_compose() {
  AXOFLOW_BACKEND_IMAGE="$1"
  shift
  export AXOFLOW_BACKEND_IMAGE AXOFLOW_BACKEND_CONTAINER AXOFLOW_DB_CONTAINER AXOFLOW_DB_VOLUME AXOFLOW_DB_IMAGE
  export AXOFLOW_BACKEND_PORT AXOFLOW_DB_PORT AXOFLOW_BACKEND_NETWORK_MODE
  (cd "$AXOFLOW_DIR" && "$AXOFLOW_DOCKER" compose -p "$AXOFLOW_PROJECT" -f backend.compose.yml "$@")
}
