#!/usr/bin/env bash
# Runs on cephi-server, called by scripts/check-remote.mjs: checks one commit, from a git bundle, in a throwaway
# container beside a throwaway Postgres. Usage: bash remote-check.sh <dir holding repo.bundle and check.Dockerfile>
set -euo pipefail

dir=$1
id="axoflow-check-$(basename "$dir" | tr -cd 'a-zA-Z0-9' | tail -c 12)"
image="axoflow-check:$(sha256sum "$dir/check.Dockerfile" | cut -c1-12)"
postgres="postgres:18.7-bookworm@sha256:d010eedf02d9fddccef1645e12d6ea4154b2b412606e130bc2149740613fcbc0"
minio="cgr.dev/chainguard/minio@sha256:c993248207127cc1e7d551822093bfc1c23b11b23fa27dea9b97544de95571b7"

cleanup() {
  docker rm -f "$id-run" "$id-minio" "$id-db" >/dev/null 2>&1 || true
  docker network rm "$id" >/dev/null 2>&1 || true
  rm -rf "$dir"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

docker image inspect "$image" >/dev/null 2>&1 || docker build -q -t "$image" - <"$dir/check.Dockerfile"

# A network of its own, so the check cannot reach the other services' containers by name. Nothing is published.
docker network create "$id" >/dev/null
password=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')
POSTGRES_PASSWORD=$password docker run -d --name "$id-db" --network "$id" --cpus 2 --memory 2g \
  --tmpfs /var/lib/postgresql --env POSTGRES_PASSWORD "$postgres" >/dev/null
for _ in $(seq 90); do
  docker exec "$id-db" pg_isready -q -h 127.0.0.1 -U postgres && break
  sleep 1
done
docker exec "$id-db" pg_isready -q -h 127.0.0.1 -U postgres

# The file store shares the database's network namespace too, so both are on 127.0.0.1 there.
store_secret=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')
MINIO_ROOT_USER=axoflowcheck MINIO_ROOT_PASSWORD=$store_secret MINIO_BROWSER=off docker run -d --name "$id-minio" \
  --network "container:$id-db" --cpus 2 --memory 2g --tmpfs /data:mode=1777 \
  --env MINIO_ROOT_USER --env MINIO_ROOT_PASSWORD --env MINIO_BROWSER "$minio" server /data >/dev/null
store_ready() {
  docker exec "$id-minio" sh -c \
    'MC_HOST_local="http://$MINIO_ROOT_USER:$MINIO_ROOT_PASSWORD@127.0.0.1:9000" mc --config-dir /tmp/.mc ls local' \
    >/dev/null 2>&1
}
for _ in $(seq 60); do
  store_ready && break
  sleep 1
done
store_ready || { docker logs --tail 20 "$id-minio"; exit 1; }

# The check shares the database's network namespace, so the database is on 127.0.0.1. The cache volume keeps the
# downloaded packages and the Rust build between runs.
AXOFLOW_EXTERNAL_TEST_DB="postgres://postgres:$password@127.0.0.1:5432/postgres" \
  AXOFLOW_EXTERNAL_TEST_STORAGE="http://axoflowcheck:$store_secret@127.0.0.1:9000" \
  docker run --rm --init --name "$id-run" --network "container:$id-db" --cpus 8 --memory 16g \
  --cap-drop ALL --security-opt no-new-privileges \
  --env AXOFLOW_EXTERNAL_TEST_DB \
  --env AXOFLOW_EXTERNAL_TEST_STORAGE \
  --volume axoflow-check-cache:/cache --volume "$dir/repo.bundle:/repo.bundle:ro" \
  "$image" bash -c 'git clone -q /repo.bundle /tmp/repo && cd /tmp/repo && npm ci --no-audit --no-fund && npm run check'
