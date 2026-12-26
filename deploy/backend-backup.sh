#!/usr/bin/env bash
# Backs up the dev database and the résumé files it names, as one set. Run nightly from cephi's crontab, and before each
# deploy and each restore: backend-backup.sh dev nightly|pre-change. A set is a folder <kind>-<UTC stamp> that holds
# database.dump (custom format), files/ and files.sha256. It gets that name only when `pg_restore --list` reads the dump
# and every file the dump names is there with the right SHA-256. When a file cannot be read, the dump and the good files
# are kept as incomplete-<kind>-<stamp>, nothing older is removed, and the script exits 3. Any other failure removes the
# partial folder and removes no older backup. After a complete nightly set, stored files that no résumé row names and
# that are over 1 day old are removed. It needs the database and file store containers, not the backend image. See
# docs/adr/0049-resume-files-in-minio.md and docs/deploy.md.
set -euo pipefail

script_dir=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=backend-env.sh
source "$script_dir/backend-env.sh"
axoflow_backend_load "${1:-}" || exit 1
kind=${2:-}
case "$kind" in
  nightly | pre-change) ;;
  *)
    echo "usage: backend-backup.sh dev nightly|pre-change" >&2
    exit 2
    ;;
esac

# Cron appends these messages to backups/backup.log, so each failure carries its time.
fail() {
  axoflow_warn "$(axoflow_now) backup failed: $1"
  exit 1
}

backups="$AXOFLOW_DIR/backups"
[[ -d "$backups" ]] || fail "the backup folder $backups does not exist: run deploy/backend-setup.sh dev --apply first"
"$AXOFLOW_DOCKER" container inspect "$AXOFLOW_DB_CONTAINER" >/dev/null 2>&1 ||
  fail "the database container $AXOFLOW_DB_CONTAINER does not exist: nothing to back up"

# A caller that already holds the lock (the deploy and the restore) sets AXOFLOW_LOCK_HELD, so the lock is not waited for
# twice. Otherwise this run takes it, and the one exit handler below releases it and removes a partial file.
if [[ "${AXOFLOW_LOCK_HELD:-0}" != 1 ]]; then
  axoflow_lock || exit 1
fi

umask 077
stamp=$(date -u +%Y%m%dT%H%M%SZ)
# A backup never takes the name of an earlier one: a second one in the same second waits for the next.
while [[ -e "$backups/$kind-$stamp" || -e "$backups/$kind-$stamp.dump" || -e "$backups/incomplete-$kind-$stamp" ]]; do
  sleep 1
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
done
final="$backups/$kind-$stamp"
partial="$backups/.partial-$kind-$stamp-$$"

cleanup() {
  rm -rf "$partial"
  axoflow_unlock
}
trap cleanup EXIT

mkdir "$partial" "$partial/files"
dump="$partial/database.dump"
"$AXOFLOW_DOCKER" exec "$AXOFLOW_DB_CONTAINER" pg_dump --format=custom --username="$AXOFLOW_DB_USER" \
  --dbname="$AXOFLOW_DB_NAME" >"$dump" || fail "pg_dump did not finish (is the database container running?)"
[[ -s "$dump" ]] || fail "the dump is empty"
"$AXOFLOW_DOCKER" exec -i "$AXOFLOW_DB_CONTAINER" pg_restore --list <"$dump" >/dev/null ||
  fail "the dump does not read back with pg_restore --list"

# The files the dump names. The backend never deletes a file, and only this script does, under the same lock, so a file
# that the dump names is in the store however the rows change while it runs.
keys=$(axoflow_dump_keys "$dump") || fail "the files that the dump names could not be read from it"
: >"$partial/files.sha256"
total=0
missed=0
while IFS= read -r key; do
  [[ -n "$key" ]] || continue
  total=$((total + 1))
  name=${key#resumes/}
  sum=${name#*-}
  if axoflow_mc cat "local/$AXOFLOW_BUCKET/$key" >"$partial/files/$name" 2>/dev/null &&
    [[ "$(axoflow_sha256 "$partial/files/$name")" == "$sum" ]]; then
    printf '%s  files/%s\n' "$sum" "$name" >>"$partial/files.sha256"
  else
    rm -f "$partial/files/$name"
    missed=$((missed + 1))
  fi
done <<<"$keys"

if (( missed > 0 )); then
  final="$backups/incomplete-$kind-$stamp"
  mv "$partial" "$final"
  axoflow_warn "$(axoflow_now) backup incomplete: $missed of $total résumé files are missing, damaged or could not be read (is the file store running?). The database and the other files are kept, and no older backup was removed"
  echo "backup incomplete: $final"
  exit 3
fi
mv "$partial" "$final"

# Only after the new set is in place: keep the newest nightly and pre-change backups, and remove the rest. A backup is a
# set's folder, or the .dump file of an earlier version of this script.
prune() {
  local prefix=$1 keep=$2 name
  # The names carry a UTC stamp, so sorting them puts the newest first. A file a person named is not counted or removed.
  { ls -1d "$backups/$prefix-"[0-9]*T[0-9]*Z "$backups/$prefix-"[0-9]*T[0-9]*Z.dump 2>/dev/null || true; } |
    sort -r | tail -n +"$((keep + 1))" | while IFS= read -r name; do
    rm -rf "$name"
  done
}

# Removes the stored files that no résumé row names and that are over 1 day old: an upload that was never saved, or a
# résumé that was replaced. Nothing is removed unless the rows can be read.
remove_unnamed() {
  local named old line key
  "$AXOFLOW_DOCKER" container inspect "$AXOFLOW_MINIO_CONTAINER" >/dev/null 2>&1 || return 0
  named=$("$AXOFLOW_DOCKER" exec "$AXOFLOW_DB_CONTAINER" psql --username="$AXOFLOW_DB_USER" --dbname="$AXOFLOW_DB_NAME" \
    --set=ON_ERROR_STOP=1 --quiet --no-align --tuples-only \
    -c "SELECT storage_key FROM resumes WHERE storage_key IS NOT NULL" 2>/dev/null </dev/null) || return 0
  old=$(axoflow_mc find "local/$AXOFLOW_BUCKET/resumes" --older-than 1d 2>/dev/null) || return 0
  while IFS= read -r line; do
    key=${line#"local/$AXOFLOW_BUCKET/"}
    [[ "$key" =~ ^resumes/[0-9a-f]{32}-[0-9a-f]{64}$ ]] || continue
    grep -qxF -- "$key" <<<"$named" && continue
    axoflow_mc rm "local/$AXOFLOW_BUCKET/$key" >/dev/null 2>&1 ||
      axoflow_warn "$(axoflow_now) an unused résumé file could not be removed; the next nightly backup tries again"
  done <<<"$old"
}

# A restore sets AXOFLOW_KEEP_ALL: its safety backup removes nothing, because the set being restored may be the oldest.
# The next nightly or deploy backup prunes as usual.
if [[ "${AXOFLOW_KEEP_ALL:-0}" != 1 ]]; then
  prune nightly "$AXOFLOW_BACKUP_KEEP_NIGHTLY"
  prune pre-change "$AXOFLOW_BACKUP_KEEP_CHANGE"
  if [[ "$kind" == nightly ]]; then
    remove_unnamed
  fi
fi

echo "backup written: $final"
