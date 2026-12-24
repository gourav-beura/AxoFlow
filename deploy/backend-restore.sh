#!/usr/bin/env bash
# Restores the dev database and its résumé files from one backup: backend-restore.sh dev <set>. A set is the folder
# backend-backup.sh writes; a .dump file from before the file store can be restored too.
#
# It first checks that the dump reads back with pg_restore --list and that every file of the set has its SHA-256, and
# stops with nothing changed if not. It makes a pre-change backup of the current data, which removes no older backup; an
# incomplete one (the store is damaged or down) is said and does not stop it, because this restore may be the repair. It
# puts back the files that are missing or damaged in the store, reads them back, and confirms that every file the dump
# names is there. An incomplete- set is the exception: it is restored with the files that the set and the store have, and
# the count of the others is said. It deletes no stored file. Then it stops the backend, restores into a new database, and swaps it in: the current database is renamed to axoflow_replaced_<UTC stamp> and kept, so a mistake here
# can be undone. It starts the backend again. If it fails or is interrupted (Ctrl-C, a dropped SSH session) after the
# backend was stopped, it looks at which databases there are, puts the current one back under its name if the swap was
# half done, drops the unfinished one, starts the backend and says what it did, also in backups/restore.log. When the
# backend that starts has the file store, the PDFs that the restored database still holds are moved to it. It needs no
# backend image until it starts the backend. See docs/adr/0049-resume-files-in-minio.md and docs/deploy.md.
set -euo pipefail
# A reader that goes away must not stop the script halfway.
trap '' PIPE
# Kept so that the exit handler can speak even when a signal lands inside a command whose output is thrown away.
exec 3>&1 4>&2

script_dir=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=backend-env.sh
source "$script_dir/backend-env.sh"
axoflow_backend_load "${1:-}" || exit 1
input=${2:-}
input=${input%/}
set_dir=""
file=$input
if [[ -d "$input" ]]; then
  set_dir=$input
  file="$input/database.dump"
fi
if [[ -z "$input" || ! -f "$file" || ! -r "$file" ]] || [[ -n "$set_dir" && ! -f "$set_dir/files.sha256" ]]; then
  axoflow_warn "usage: backend-restore.sh dev <backup set or .dump file>: it must exist, be readable, and a set must hold database.dump and files.sha256"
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
  warn "The database $AXOFLOW_DB_NAME now holds the data from $input. The data from before is kept as the database $replaced, and in the safety backup $safety"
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

# True when the set was kept as incomplete: some of its files were already missing when it was made.
incomplete_set() {
  [[ -n "$set_dir" && "$(basename "$set_dir")" == incomplete-* ]]
}

say "checking the backup $input"
if ! problem=$("$AXOFLOW_DOCKER" exec -i "$AXOFLOW_DB_CONTAINER" pg_restore --list <"$file" 2>&1 >/dev/null); then
  warn "restore refused: the file does not read back with pg_restore --list; nothing was changed. It said: $problem"
  exit 1
fi
if ! keys=$(axoflow_dump_keys "$file"); then
  warn "restore refused: the files that the dump names could not be read from it; nothing was changed"
  exit 1
fi
if [[ -n "$set_dir" ]]; then
  if [[ -s "$set_dir/files.sha256" ]] && ! (cd "$set_dir" && axoflow_sha256_check files.sha256); then
    warn "restore refused: a file of the set is missing or does not have its SHA-256; nothing was changed"
    exit 1
  fi
  while IFS= read -r key; do
    [[ -n "$key" ]] || continue
    if ! grep -qF -- "  files/${key#resumes/}" "$set_dir/files.sha256" && ! incomplete_set; then
      warn "restore refused: the set does not hold every file that its database names; nothing was changed"
      exit 1
    fi
  done <<<"$keys"
fi

say "taking a safety backup of the current data"
backup_status=0
backup_out=$(AXOFLOW_KEEP_ALL=1 AXOFLOW_LOCK_HELD=1 "$script_dir/backend-backup.sh" "$AXOFLOW_ENVIRONMENT" pre-change) ||
  backup_status=$?
# 3 is a set whose dump is good and whose files are not all there.
if (( backup_status != 0 && backup_status != 3 )); then
  warn "restore refused: the safety backup failed; nothing was changed"
  exit 1
fi
safety=$(printf '%s\n' "$backup_out" | sed -n 's/^backup [a-z]*: //p' | tail -n 1)
if (( backup_status == 3 )); then
  say "the safety backup is incomplete, because the file store is damaged or down: $safety. Going on, since this restore may be the repair"
else
  say "safety backup written: $safety"
fi

# The files go back first. Writing them changes no row, so a failure here leaves the current database in use.
if [[ -n "$keys" ]]; then
  say "checking the résumé files in the store"
  axoflow_compose "$AXOFLOW_IMAGE_REPO:$(cat "$AXOFLOW_DIR/current-commit" 2>/dev/null || echo none)" \
    up -d --no-recreate minio >/dev/null || {
    warn "restore refused: the file store could not be started; the database was not changed"
    exit 1
  }
  if ! axoflow_wait_for_storage || ! axoflow_mc mb --ignore-existing "local/$AXOFLOW_BUCKET" >/dev/null; then
    warn "restore refused: the file store does not answer; the database was not changed"
    exit 1
  fi
  stored_sum() {
    axoflow_mc cat "local/$AXOFLOW_BUCKET/$1" 2>/dev/null | axoflow_sha256
  }
  put_back=0
  missing=0
  while IFS= read -r key; do
    name=${key#resumes/}
    sum=${name#*-}
    [[ "$(stored_sum "$key" || true)" == "$sum" ]] && continue
    if [[ -n "$set_dir" && -f "$set_dir/files/$name" ]]; then
      if ! axoflow_mc_stdin pipe "local/$AXOFLOW_BUCKET/$key" <"$set_dir/files/$name" >/dev/null ||
        [[ "$(stored_sum "$key" || true)" != "$sum" ]]; then
        warn "restore failed: a résumé file could not be put back and read back (is the disk full?); the database was not changed"
        exit 1
      fi
      put_back=$((put_back + 1))
    else
      missing=$((missing + 1))
    fi
  done <<<"$keys"
  if (( missing > 0 )); then
    if incomplete_set; then
      say "$missing résumé files that the database names are not in this incomplete set or the store"
    else
      warn "restore refused: $missing résumé files that the database names are not in the store or the backup; the database was not changed"
      exit 1
    fi
  fi
  say "$put_back résumé files were put back"
fi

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
say "restored from $input. The earlier database is kept as $replaced; drop it by hand when it is no longer needed."

# A dump from before the file store holds its PDFs. A backend that has the store has added the column when it started;
# an earlier version of it has not, and keeps them where they are.
moves=$("$AXOFLOW_DOCKER" exec "$AXOFLOW_DB_CONTAINER" psql --username="$AXOFLOW_DB_USER" --dbname="$AXOFLOW_DB_NAME" \
  --set=ON_ERROR_STOP=1 --quiet --no-align --tuples-only \
  -c "SELECT count(*) FROM information_schema.columns WHERE table_name = 'resumes' AND column_name = 'storage_key'" </dev/null) || moves=unknown
if [[ "$moves" != 0 ]]; then
  if moved=$("$AXOFLOW_DOCKER" exec "$AXOFLOW_BACKEND_CONTAINER" axoflow-backend move-resumes 2>&1); then
    say "$moved"
  else
    warn "the database was restored and the backend runs, but not every résumé was moved to the file store: $moved"
    warn "Run it again: docker exec $AXOFLOW_BACKEND_CONTAINER axoflow-backend move-resumes"
    exit 1
  fi
fi
