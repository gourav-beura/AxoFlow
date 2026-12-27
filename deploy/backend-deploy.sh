#!/usr/bin/env bash
# Deploys one commit's backend image to the dev backend on cephi-server. CI runs it over SSH after it has sent the image
# and the scripts' manifest to $AXOFLOW_DIR/incoming, named for the commit. Usage: backend-deploy.sh dev <commit>.
# What happened, the backup it made and any rollback are also written to backups/deploy.log, so they can be read after a
# dropped connection.
#
# In order: it refuses a setup that is missing or scripts that differ from the commit's copies; it loads the image; it
# makes a pre-change backup when a database exists (the database container is started first when the data is there but
# the container is not; a failed or incomplete backup stops here, and the running version is untouched); it starts the
# file store and has the new image put, read back and match a small file in it (a failure stops here too); it starts the
# new image and checks it (the container carries the commit, an authenticated tools/list returns board and step, and the dashboard
# answers 403 without a Tailscale login and 401 with one and no session); on failure it
# starts the previous version and checks that. The database is never restored here. It keeps the current image and the
# one before it. Then it moves the résumé PDFs still in Postgres to the file store; a failed move leaves the new version
# running, exits non-zero and says the command to run again. See docs/adr/0040-backend-on-cephi-server.md and docs/deploy.md.
set -euo pipefail
# A dropped SSH session or a cancelled CI job must not stop a deploy halfway, with the new version started and not
# checked: the script goes on without a reader, so that it still goes back to the previous version when it has to.
trap '' HUP PIPE

script_dir=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=backend-env.sh
source "$script_dir/backend-env.sh"
axoflow_backend_load "${1:-}" || exit 1
commit=${2:-}
if [[ ! "$commit" =~ ^[0-9a-f]{40}$ ]]; then
  axoflow_warn "usage: backend-deploy.sh $AXOFLOW_ENVIRONMENT <40-character commit>"
  exit 2
fi

image="$AXOFLOW_IMAGE_REPO:$commit"
backup_file=""
failed_log=""
log="$AXOFLOW_DIR/backups/deploy.log"
incoming="$AXOFLOW_DIR/incoming"
run_dir="$incoming/run.$$"

record() {
  (umask 077 && printf '%s %s\n' "$(axoflow_now)" "deploy $AXOFLOW_ENVIRONMENT $commit: $*" >>"$log") 2>/dev/null || true
}

say() {
  record "$*"
  axoflow_say "deploy $AXOFLOW_ENVIRONMENT $commit: $*"
}

warn() {
  record "$*"
  axoflow_warn "$*"
}

fail() {
  warn "deploy failed: $*"
  exit 1
}

# Starts one commit's image with the compose file.
start() {
  axoflow_compose "$AXOFLOW_IMAGE_REPO:$1" up -d --remove-orphans >/dev/null
}

# This run's files are removed when the script ends, however it ends, and the lock is released. Files that were sent
# for another deploy are left for it. Anything over two days old belongs to no run that is still going.
cleanup() {
  rm -rf "$run_dir"
  find "$incoming" -mindepth 1 -maxdepth 1 -mtime +1 -exec rm -rf {} + 2>/dev/null || true
  axoflow_unlock
}
trap cleanup EXIT

# Takes this commit's files before waiting for the lock, so that no other deploy can remove or replace them.
if [[ -d "$incoming" ]]; then
  mkdir -p "$run_dir"
  mv "$incoming/image-$commit.tar.gz" "$run_dir/image.tar.gz" 2>/dev/null || true
  mv "$incoming/scripts-$commit.sha256" "$run_dir/scripts.sha256" 2>/dev/null || true
fi

# Checks what the installed copies are before anything is loaded or started.
[[ -f "$AXOFLOW_DIR/setup-done" && -f "$AXOFLOW_DIR/db.env" && -f "$AXOFLOW_DIR/backend.env" &&
  -f "$AXOFLOW_DIR/minio.env" ]] ||
  fail "the setup is not applied in $AXOFLOW_DIR: run deploy/backend-setup.sh $AXOFLOW_ENVIRONMENT --apply from this commit"
[[ -f "$run_dir/image.tar.gz" && -f "$run_dir/scripts.sha256" ]] ||
  fail "the image and the scripts manifest of this commit were not received in $incoming"
(cd "$AXOFLOW_DIR" && axoflow_sha256_check "$run_dir/scripts.sha256") ||
  fail "the installed scripts or compose file differ from commit $commit: run deploy/backend-setup.sh $AXOFLOW_ENVIRONMENT --apply from that commit"

axoflow_lock || exit 1

previous=$(cat "$AXOFLOW_DIR/current-commit" 2>/dev/null || true)
previous_kept=$(cat "$AXOFLOW_DIR/previous-commit" 2>/dev/null || true)

say "loading the image"
gunzip -c "$run_dir/image.tar.gz" | "$AXOFLOW_DOCKER" load >/dev/null ||
  fail "the image could not be loaded; the running version is untouched"
revision=$("$AXOFLOW_DOCKER" image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image" 2>/dev/null || true)
[[ "$revision" == "$commit" ]] || fail "the loaded image is not commit $commit"

# The backup depends on the data, not on the container: when the volume holds a database, it is backed up, and the
# database container is started first if it is not running. --no-recreate leaves a container that exists as it is, so a
# changed Compose file, image or db.env replaces it only after the backup, with the new version.
database_exists=0
if "$AXOFLOW_DOCKER" container inspect "$AXOFLOW_DB_CONTAINER" >/dev/null 2>&1 ||
  "$AXOFLOW_DOCKER" volume inspect "$AXOFLOW_DB_VOLUME" >/dev/null 2>&1; then
  database_exists=1
fi
if (( database_exists == 1 )); then
  say "backing up the database before the change"
  axoflow_compose "$image" up -d --no-recreate db >/dev/null ||
    fail "the database could not be started for its backup; the running version is untouched"
  axoflow_wait_for_database ||
    fail "the database did not answer, so no backup was made; the running version is untouched"
  backup_out=$(AXOFLOW_LOCK_HELD=1 "$script_dir/backend-backup.sh" "$AXOFLOW_ENVIRONMENT" pre-change) ||
    fail "the backup before the change failed; the running version is untouched"
  backup_file=$(printf '%s\n' "$backup_out" | sed -n 's/^backup written: //p' | tail -n 1)
  [[ -n "$backup_file" ]] || fail "the backup before the change did not name its file; the running version is untouched"
  record "backup written: $backup_file"
fi

# The store is checked with the new image before that image serves: its settings, its network and its client.
say "starting the file store and checking it"
axoflow_compose "$image" up -d minio >/dev/null ||
  fail "the file store could not be started; the running version is untouched"
axoflow_wait_for_storage || fail "the file store did not answer; the running version is untouched"
axoflow_compose "$image" run --rm --no-deps -T backend check-storage >/dev/null ||
  fail "the new version could not put a file in the store and read it back; the running version is untouched"

# Points the next run's rollback at the version that ran before this one, but not when this commit replaces itself.
rollback_target() {
  if [[ -n "$previous" && "$previous" != "$commit" ]]; then
    printf '%s' "$previous"
  else
    printf '%s' "$previous_kept"
  fi
}

# Records the commit the backend runs, which the next restore starts and the next deploy goes back to.
record_current() {
  printf '%s\n' "$1" >"$AXOFLOW_DIR/current-commit.tmp"
  mv "$AXOFLOW_DIR/current-commit.tmp" "$AXOFLOW_DIR/current-commit"
}

# Keeps what the failed version logged, before the previous version takes its container's place. The logs stay in a
# file on the server: CI's output is public. Nothing is kept when the new version's container was never created.
keep_failed_log() {
  local file="$AXOFLOW_DIR/backups/failed-$commit.log" label
  label=$("$AXOFLOW_DOCKER" inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' \
    "$AXOFLOW_BACKEND_CONTAINER" 2>/dev/null || true)
  [[ "$label" == "$commit" ]] || return 0
  (umask 077 && "$AXOFLOW_DOCKER" logs --tail 200 "$AXOFLOW_BACKEND_CONTAINER" >"$file" 2>&1) || return 0
  failed_log=$file
}

# Starts the previous version again and checks it, then fails with what the user needs to act.
rollback() {
  local reason=$1 back
  back=$(rollback_target)
  keep_failed_log
  say "$reason; starting the previous version again"
  if [[ -n "$back" ]] && "$AXOFLOW_DOCKER" image inspect "$AXOFLOW_IMAGE_REPO:$back" >/dev/null 2>&1; then
    # A failed repeat deploy of the current commit goes back to another one, so the record follows what was started.
    if start "$back" >/dev/null 2>&1; then
      record_current "$back"
    else
      say "compose could not start the previous version ($back)"
    fi
    if axoflow_wait_for_answer "$back"; then
      say "the previous version ($back) is running again and answers"
    else
      say "the previous version ($back) did not answer either"
    fi
  else
    say "there is no previous version to start"
  fi
  warn "the database was NOT restored. If the old version cannot run on the migrated database, restore the pre-change backup:"
  if [[ -n "$backup_file" ]]; then
    warn "  $AXOFLOW_DIR/backend-restore.sh $AXOFLOW_ENVIRONMENT $backup_file"
  else
    warn "  no pre-change backup was made in this run, so there is nothing to restore"
  fi
  if [[ -n "$failed_log" ]]; then
    warn "what the failed version logged is on the server in $failed_log"
  else
    warn "the failed version's container was not created, so it logged nothing"
  fi
  warn "database logs: docker logs $AXOFLOW_DB_CONTAINER"
  fail "commit $commit did not become healthy"
}

say "starting the new version"
if ! start "$commit"; then
  rollback "compose could not start commit $commit"
fi
if ! axoflow_wait_for_answer "$commit" dashboard; then
  rollback "$AXOFLOW_FAILED_CHECK"
fi

# Success: record the commit, and keep this image and the one before it. Remove this app's other images.
next_previous=$(rollback_target)
record_current "$commit"
if [[ -n "$next_previous" ]]; then
  printf '%s\n' "$next_previous" >"$AXOFLOW_DIR/previous-commit.tmp"
  mv "$AXOFLOW_DIR/previous-commit.tmp" "$AXOFLOW_DIR/previous-commit"
fi
"$AXOFLOW_DOCKER" images --format '{{.Repository}}:{{.Tag}}' "$AXOFLOW_IMAGE_REPO" | while IFS= read -r tag; do
  case "$tag" in
    "$AXOFLOW_IMAGE_REPO:$commit" | "$AXOFLOW_IMAGE_REPO:$next_previous") ;;
    "$AXOFLOW_IMAGE_REPO:"*) "$AXOFLOW_DOCKER" rmi "$tag" >/dev/null 2>&1 || true ;;
  esac
done
say "running and checked"

# The worker fills forms (docs/adr/0062-live-filling.md). It is started after the backend is checked, and a worker that
# does not start leaves the new version running: only filling is off.
if ! "$AXOFLOW_DOCKER" image inspect "$AXOFLOW_WORKER_REPO:$commit" >/dev/null 2>&1; then
  warn "no worker image of this commit was received, so the worker is unchanged"
elif [[ ! -f "$AXOFLOW_DIR/worker.env" ]]; then
  warn "the worker has no worker.env, so it is not started and filling forms is off: run backend-setup.sh dev --apply"
elif axoflow_compose "$image" --profile worker up -d --no-deps worker >/dev/null; then
  say "the worker is started"
  "$AXOFLOW_DOCKER" images --format '{{.Repository}}:{{.Tag}}' "$AXOFLOW_WORKER_REPO" | while IFS= read -r tag; do
    case "$tag" in
      "$AXOFLOW_WORKER_REPO:$commit" | "$AXOFLOW_WORKER_REPO:$next_previous") ;;
      "$AXOFLOW_WORKER_REPO:"*) "$AXOFLOW_DOCKER" rmi "$tag" >/dev/null 2>&1 || true ;;
    esac
  done
else
  warn "the worker could not be started. The new version is running, and filling forms is off until the worker runs: docker logs $AXOFLOW_WORKER_CONTAINER"
fi

# After the check, so that a failed move leaves the site working. The command prints counts and row IDs only.
if ! moved=$("$AXOFLOW_DOCKER" exec "$AXOFLOW_BACKEND_CONTAINER" axoflow-backend move-resumes 2>&1); then
  warn "$moved"
  warn "the new version is running, but not every résumé was moved to the file store. Run it again: docker exec $AXOFLOW_BACKEND_CONTAINER axoflow-backend move-resumes"
  fail "the move of the résumé files did not finish"
fi
say "$moved"
exit 0
