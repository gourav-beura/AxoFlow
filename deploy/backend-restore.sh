#!/usr/bin/env bash
# Restores the dev database from one backup file: backend-restore.sh dev <file>.
#
# It first checks that the file reads back with pg_restore --list, and stops with nothing changed if it does not. It makes
# a pre-change backup of the current data. It stops the backend, restores into a new database, and swaps it in: the
# current database is renamed to axoflow_replaced_<UTC stamp> and kept, so a mistake here can be undone by hand. It starts
# the backend again. If the restore fails, the new database is dropped, the current data is unchanged and the backend runs.
# See docs/adr/0040-backend-on-cephi-server.md and docs/deploy.md.
set -euo pipefail

script_dir=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=backend-env.sh
source "$script_dir/backend-env.sh"
axoflow_backend_load "${1:-}" || exit 1
file=${2:-}
if [[ -z "$file" || ! -f "$file" || ! -r "$file" ]]; then
  echo "usage: backend-restore.sh dev <backup file>: the file must exist and be readable" >&2
  exit 2
fi
if ! "$AXOFLOW_DOCKER" container inspect "$AXOFLOW_DB_CONTAINER" >/dev/null 2>&1; then
  echo "the database container $AXOFLOW_DB_CONTAINER does not exist: start the backend first" >&2
  exit 1
fi

axoflow_lock || exit 1
cleanup() {
  axoflow_unlock
}
trap cleanup EXIT

say() {
  echo "restore dev: $*"
}

psql_admin() {
  "$AXOFLOW_DOCKER" exec "$AXOFLOW_DB_CONTAINER" psql --username="$AXOFLOW_DB_USER" --dbname=postgres \
    --set=ON_ERROR_STOP=1 --quiet --no-align --tuples-only -c "$1"
}

backend_running() {
  [[ "$("$AXOFLOW_DOCKER" inspect --format '{{.State.Running}}' "$AXOFLOW_BACKEND_CONTAINER" 2>/dev/null || echo false)" == true ]]
}

# Starts the backend again with the commit it ran before, so a failed restore leaves it running.
start_backend() {
  local commit
  commit=$(cat "$AXOFLOW_DIR/current-commit" 2>/dev/null || true)
  if [[ -z "$commit" ]]; then
    echo "the current commit is not recorded, so the backend was not started again" >&2
    return 1
  fi
  axoflow_compose "$AXOFLOW_IMAGE_REPO:$commit" up -d >/dev/null
}

say "checking the file"
cat "$file" | "$AXOFLOW_DOCKER" exec -i "$AXOFLOW_DB_CONTAINER" pg_restore --list >/dev/null 2>&1 ||
  {
    echo "restore refused: the file does not read back with pg_restore --list; nothing was changed" >&2
    exit 1
  }

say "taking a safety backup of the current data"
AXOFLOW_LOCK_HELD=1 "$script_dir/backend-backup.sh" "$AXOFLOW_ENVIRONMENT" pre-change ||
  {
    echo "restore refused: the safety backup failed; nothing was changed" >&2
    exit 1
  }

stamp=$(date -u +%Y%m%dT%H%M%SZ)
restored="axoflow_restore_$stamp"
replaced="axoflow_replaced_$stamp"
was_running=false
backend_running && was_running=true || true

say "stopping the backend"
"$AXOFLOW_DOCKER" stop "$AXOFLOW_BACKEND_CONTAINER" >/dev/null 2>&1 || true

restore_into_new_database() {
  psql_admin "CREATE DATABASE \"$restored\" OWNER \"$AXOFLOW_DB_USER\"" >/dev/null
  cat "$file" | "$AXOFLOW_DOCKER" exec -i "$AXOFLOW_DB_CONTAINER" pg_restore --exit-on-error --no-owner \
    --no-privileges --username="$AXOFLOW_DB_USER" --dbname="$restored"
}

if ! restore_into_new_database; then
  psql_admin "DROP DATABASE IF EXISTS \"$restored\"" >/dev/null 2>&1 || true
  if [[ "$was_running" == true ]]; then
    start_backend || true
  fi
  echo "restore failed: the new database was dropped; the current data is unchanged" >&2
  exit 1
fi

say "swapping the restored database in"
if ! psql_admin "ALTER DATABASE \"$AXOFLOW_DB_NAME\" RENAME TO \"$replaced\"" >/dev/null ||
  ! psql_admin "ALTER DATABASE \"$restored\" RENAME TO \"$AXOFLOW_DB_NAME\"" >/dev/null; then
  # Put the old name back if the first rename went through and the second did not.
  psql_admin "ALTER DATABASE \"$replaced\" RENAME TO \"$AXOFLOW_DB_NAME\"" >/dev/null 2>&1 || true
  psql_admin "DROP DATABASE IF EXISTS \"$restored\"" >/dev/null 2>&1 || true
  if [[ "$was_running" == true ]]; then
    start_backend || true
  fi
  echo "restore failed during the swap: the current data is unchanged" >&2
  exit 1
fi

say "starting the backend"
commit=$(cat "$AXOFLOW_DIR/current-commit" 2>/dev/null || true)
start_backend || {
  echo "the database was restored, but the backend did not start: run deploy/backend-deploy.sh again or start it with docker compose" >&2
  exit 1
}
# Success needs the same check as a deploy: the container carries the commit and answers tools/list with board and step
# on the restored database. A container that starts and stops again is not a restore.
if ! axoflow_wait_for_answer "$commit"; then
  echo "the database was restored, but the backend does not answer on it (docker logs $AXOFLOW_BACKEND_CONTAINER shows why)" >&2
  exit 1
fi
say "restored from $file. The earlier database is kept as $replaced; drop it by hand when it is no longer needed."
