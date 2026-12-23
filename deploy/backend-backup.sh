#!/usr/bin/env bash
# Backs up the dev database to a custom-format dump. Run nightly from cephi's crontab, and before each deploy and each
# restore: backend-backup.sh dev nightly|pre-change. A file appears under its final name only when it is complete and
# `pg_restore --list` reads it. A failure removes the partial file and removes no older backup. See
# docs/adr/0040-backend-on-cephi-server.md and docs/deploy.md.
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

backups="$AXOFLOW_DIR/backups"
if [[ ! -d "$backups" ]]; then
  echo "the backup folder $backups does not exist: run deploy/backend-setup.sh dev --apply first" >&2
  exit 1
fi
if ! "$AXOFLOW_DOCKER" container inspect "$AXOFLOW_DB_CONTAINER" >/dev/null 2>&1; then
  echo "the database container $AXOFLOW_DB_CONTAINER does not exist: nothing to back up" >&2
  exit 1
fi

# A caller that already holds the lock (the deploy and the restore) sets AXOFLOW_LOCK_HELD, so the lock is not waited for
# twice. Otherwise this run takes it, and the one exit handler below releases it and removes a partial file.
if [[ "${AXOFLOW_LOCK_HELD:-0}" != 1 ]]; then
  axoflow_lock || exit 1
fi

umask 077
stamp=$(date -u +%Y%m%dT%H%M%SZ)
final="$backups/$kind-$stamp.dump"
partial="$backups/.partial-$kind-$stamp-$$"

cleanup() {
  rm -f "$partial"
  axoflow_unlock
}
trap cleanup EXIT

fail() {
  echo "backup failed: $1" >&2
  exit 1
}

"$AXOFLOW_DOCKER" exec "$AXOFLOW_DB_CONTAINER" pg_dump --format=custom --username="$AXOFLOW_DB_USER" \
  --dbname="$AXOFLOW_DB_NAME" >"$partial" || fail "pg_dump did not finish (is the database container running?)"
[[ -s "$partial" ]] || fail "the dump is empty"
cat "$partial" | "$AXOFLOW_DOCKER" exec -i "$AXOFLOW_DB_CONTAINER" pg_restore --list >/dev/null ||
  fail "the dump does not read back with pg_restore --list"
chmod 600 "$partial"
mv "$partial" "$final"

# Only after the new file is in place: keep the newest nightly and pre-change files, and remove the rest.
prune() {
  local prefix=$1 keep=$2 name
  # The names carry a UTC stamp, so sorting them puts the newest first.
  ls -1 "$backups/$prefix-"*.dump 2>/dev/null | sort -r | tail -n +"$((keep + 1))" | while IFS= read -r name; do
    rm -f "$name"
  done || true
}
prune nightly "$AXOFLOW_BACKUP_KEEP_NIGHTLY"
prune pre-change "$AXOFLOW_BACKUP_KEEP_CHANGE"

echo "backup written: $final"
