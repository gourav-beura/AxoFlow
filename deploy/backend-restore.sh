#!/usr/bin/env bash
# Restores the dev database from one backup file: backend-restore.sh dev <file>.
#
# It first checks that the file reads back with pg_restore --list, and stops with nothing changed if it does not. It makes
# a pre-change backup of the current data, which removes no older backup. It stops the backend, restores into a new
# database, and swaps it in: the current database is renamed to axoflow_replaced_<UTC stamp> and kept, so a mistake here
# can be undone. It starts the backend again. If it fails or is interrupted (Ctrl-C, a dropped SSH session) after the
# backend was stopped, it looks at which databases there are, puts the current one back under its name if the swap was
# half done, drops the unfinished one, starts the backend and says what it did, also in backups/restore.log.
# See docs/adr/0040-backend-on-cephi-server.md and docs/deploy.md.
set -euo pipefail
# A reader that goes away must not stop the script halfway.
trap '' PIPE
# Kept so that the exit handler can speak even when a signal lands inside a command whose output is thrown away.
exec 3>&1 4>&2

script_dir=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=backend-env.sh
source "$script_dir/backend-env.sh"
axoflow_backend_load "${1:-}" || exit 1
file=${2:-}
if [[ -z "$file" || ! -f "$file" || ! -r "$file" ]]; then
  axoflow_warn "usage: backend-restore.sh dev <backup file>: the file must exist and be readable"
  exit 2
fi
start_by_hand="cd $AXOFLOW_DIR && . ./backend-env.sh && axoflow_backend_load $AXOFLOW_ENVIRONMENT && axoflow_compose \"$AXOFLOW_IMAGE_REPO:\$(cat current-commit)\" up -d"
if ! "$AXOFLOW_DOCKER" container inspect "$AXOFLOW_DB_CONTAINER" >/dev/null 2>&1; then
  if [[ -f "$AXOFLOW_DIR/current-commit" ]]; then
    axoflow_warn "restore refused: the database container $AXOFLOW_DB_CONTAINER does not exist, so nothing was checked or changed. Start the backend first: $start_by_hand"
  else
    axoflow_warn "restore refused: the database container $AXOFLOW_DB_CONTAINER does not exist and no commit has been deployed yet: run the deploy-backend job in CI first"
  fi
  exit 1
fi
if ! axoflow_database_running; then
  axoflow_warn "restore refused: the database container $AXOFLOW_DB_CONTAINER is not running, so nothing was checked or changed. Start it with: docker start $AXOFLOW_DB_CONTAINER, then run the restore again"
  exit 1
fi

log="$AXOFLOW_DIR/backups/restore.log"
changing=0
was_running=false
safety=""
restored=""
replaced=""

record() {
  (umask 077 && printf '%s %s\n' "$(axoflow_now)" "$1" >>"$log") 2>/dev/null || true
}

say() {
  record "restore dev: $*"
  axoflow_say "restore dev: $*"
}

warn() {
  record "restore dev: $*"
  axoflow_warn "$*"
}

psql_admin() {
  "$AXOFLOW_DOCKER" exec "$AXOFLOW_DB_CONTAINER" psql --username="$AXOFLOW_DB_USER" --dbname=postgres \
    --set=ON_ERROR_STOP=1 --quiet --no-align --tuples-only -c "$1"
}

databases() {
  psql_admin "SELECT datname FROM pg_database"
}

# True when the first argument, a list of database names, holds the second.
holds() {
  grep -qxF -- "$2" <<<"$1"
}

backend_running() {
  [[ "$("$AXOFLOW_DOCKER" inspect --format '{{.State.Running}}' "$AXOFLOW_BACKEND_CONTAINER" 2>/dev/null || echo false)" == true ]]
}

# Starts the backend with the commit it ran before. It leaves the database container alone.
start_backend() {
  local commit
  commit=$(cat "$AXOFLOW_DIR/current-commit" 2>/dev/null || true)
  if [[ -z "$commit" ]]; then
    warn "the current commit is not recorded, so the backend was not started"
    return 1
  fi
  axoflow_compose "$AXOFLOW_IMAGE_REPO:$commit" up -d --no-deps backend >/dev/null
}

# What to do when the restored data is in place and something after that failed.
ways_back() {
  warn "The database $AXOFLOW_DB_NAME now holds the data from $file. The data from before is kept as the database $replaced, and in the safety backup $safety"
  warn "To go back to it: $AXOFLOW_DIR/backend-restore.sh $AXOFLOW_ENVIRONMENT $safety"
  warn "To start the backend by hand: $start_by_hand"
}

# Brings the databases and the backend back to a working state, from what is really there.
settle() {
  local names
  if ! names=$(databases); then
    warn "the database does not answer, so nothing more was changed. Look with: docker exec $AXOFLOW_DB_CONTAINER psql -U $AXOFLOW_DB_USER -d postgres -l. The live database is named $AXOFLOW_DB_NAME; if only $replaced is there, it holds your data. The safety backup is $safety"
    return
  fi
  if holds "$names" "$replaced" && ! holds "$names" "$AXOFLOW_DB_NAME"; then
    if ! psql_admin "ALTER DATABASE \"$replaced\" RENAME TO \"$AXOFLOW_DB_NAME\"" >/dev/null; then
      warn "there is no database named $AXOFLOW_DB_NAME: your data is in $replaced, and the safety backup is $safety"
      warn "Give it its name back: docker exec $AXOFLOW_DB_CONTAINER psql -U $AXOFLOW_DB_USER -d postgres -c 'ALTER DATABASE \"$replaced\" RENAME TO \"$AXOFLOW_DB_NAME\"'"
      warn "Then start the backend: $start_by_hand"
      return
    fi
    names=$(databases) || names=$AXOFLOW_DB_NAME
  fi
  if holds "$names" "$replaced"; then
    ways_back
  else
    if holds "$names" "$restored"; then
      psql_admin "DROP DATABASE IF EXISTS \"$restored\" WITH (FORCE)" >/dev/null ||
        warn "the unfinished database $restored could not be dropped; drop it by hand"
    fi
    warn "the current data is unchanged"
  fi
  if [[ "$was_running" == true ]]; then
    if start_backend; then
      say "the backend was started again"
    else
      warn "the backend did not start. Start it by hand: $start_by_hand"
    fi
  fi
}

finish() {
  local status=$?
  exec 1>&3 2>&4
  set +e
  trap '' HUP INT TERM
  if (( changing == 1 )); then
    warn "the restore did not finish (exit $status)"
    settle
  fi
  axoflow_unlock
  exit "$status"
}

axoflow_lock || exit 1
trap finish EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

say "checking the file $file"
if ! problem=$("$AXOFLOW_DOCKER" exec -i "$AXOFLOW_DB_CONTAINER" pg_restore --list <"$file" 2>&1 >/dev/null); then
  warn "restore refused: the file does not read back with pg_restore --list; nothing was changed. It said: $problem"
  exit 1
fi

say "taking a safety backup of the current data"
if ! backup_out=$(AXOFLOW_KEEP_ALL=1 AXOFLOW_LOCK_HELD=1 "$script_dir/backend-backup.sh" "$AXOFLOW_ENVIRONMENT" pre-change); then
  warn "restore refused: the safety backup failed; nothing was changed"
  exit 1
fi
safety=$(printf '%s\n' "$backup_out" | sed -n 's/^backup written: //p' | tail -n 1)
say "safety backup written: $safety"

# Names that no earlier restore has used, so that what is found under them afterwards is from this run.
names=$(databases) || {
  warn "restore refused: the databases could not be listed; nothing was changed"
  exit 1
}
stamp=$(date -u +%Y%m%dT%H%M%SZ)
while holds "$names" "axoflow_replaced_$stamp" || holds "$names" "axoflow_restore_$stamp"; do
  sleep 1
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
done
restored="axoflow_restore_$stamp"
replaced="axoflow_replaced_$stamp"

backend_running && was_running=true || true
changing=1
say "stopping the backend"
"$AXOFLOW_DOCKER" stop "$AXOFLOW_BACKEND_CONTAINER" >/dev/null 2>&1 || true

say "restoring into a new database"
if ! psql_admin "CREATE DATABASE \"$restored\" OWNER \"$AXOFLOW_DB_USER\"" >/dev/null ||
  ! "$AXOFLOW_DOCKER" exec -i "$AXOFLOW_DB_CONTAINER" pg_restore --exit-on-error --no-owner \
    --no-privileges --username="$AXOFLOW_DB_USER" --dbname="$restored" <"$file"; then
  warn "restore failed: the file could not be restored"
  exit 1
fi

say "swapping the restored database in (the current one is kept as $replaced)"
if ! psql_admin "ALTER DATABASE \"$AXOFLOW_DB_NAME\" RENAME TO \"$replaced\"" >/dev/null ||
  ! psql_admin "ALTER DATABASE \"$restored\" RENAME TO \"$AXOFLOW_DB_NAME\"" >/dev/null; then
  warn "restore failed during the swap"
  exit 1
fi

say "starting the backend"
commit=$(cat "$AXOFLOW_DIR/current-commit" 2>/dev/null || true)
if ! start_backend; then
  changing=0
  warn "the database was restored, but the backend did not start"
  ways_back
  exit 1
fi
# Success needs the same check as a deploy: the container carries the commit and answers tools/list with board and step
# on the restored database. A container that starts and stops again is not a restore.
if ! axoflow_wait_for_answer "$commit"; then
  changing=0
  warn "the database was restored, but the backend does not answer on it (docker logs $AXOFLOW_BACKEND_CONTAINER shows why)"
  ways_back
  exit 1
fi
changing=0
say "restored from $file. The earlier database is kept as $replaced; drop it by hand when it is no longer needed."
