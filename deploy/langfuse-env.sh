# The values of Langfuse on cephi-server, in one place. Sourced by langfuse-setup.sh after backend-env.sh, whose lock and
# file store helpers it uses. See docs/adr/0055-langfuse-traces.md.
#
# A value written as `${NAME:-default}` can be overridden by a variable of that name set before the call, which the
# tests use for folders, names and the port. The others, such as the versions, images, base path and retention, are fixed.

axoflow_langfuse_load() {
  LF_DIR="${LF_DIR:-${AXOFLOW_ROOT:-/home/cephi/axoflow}/langfuse}"
  LF_PROJECT="${LF_PROJECT:-axoflow-langfuse}"
  LF_PORT="${LF_PORT:-8151}"
  # The path on the shared :443 address. The web image is built for it, so changing it means another build.
  LF_BASE_PATH=/llmops
  LF_PUBLIC_URL="${LF_PUBLIC_URL:-https://cephilab.tail6bc98a.ts.net$LF_BASE_PATH}"
  LF_RETENTION_DAYS=30

  # The web image is built here from Langfuse's source, because the published one cannot run under a path. The commit is
  # the one of the release tag, and the worker's published image is of the same release.
  LF_VERSION=4.105.0
  LF_SOURCE_COMMIT=58e5d187de71b1c0507f7ec3b2cd24bc9e6d1425
  LF_SOURCE="https://github.com/langfuse/langfuse.git#$LF_SOURCE_COMMIT"
  LF_WEB_IMAGE="axoflow-langfuse-web:$LF_VERSION-llmops"
  LF_WORKER_IMAGE="langfuse/langfuse-worker:4.105.0@sha256:7f25047285bf1dc7f3e76bcf58cf96f8875543499595a4440819983f0d09823a"
  LF_CLICKHOUSE_IMAGE="clickhouse/clickhouse-server:26.3.62.3@sha256:de3e47c64078aa196dae2349e048fc98ba81947f651f5c20e06e46baea8ae40a"
  LF_POSTGRES_IMAGE="postgres:17-bookworm@sha256:b05ed042e6779f57c6a9b67eb475035c254a7ac8b6dfb1280491aa5bd83da3b8"
  LF_REDIS_IMAGE="redis:7.4-bookworm@sha256:19f8c410eb398a34e767a57c9fd37cb9fb6e8c7b34439db8e8b856d861c10669"
  # The one the file store of the backend pins (ADR-0049); its `mc` sets the expiry rule.
  LF_MINIO_IMAGE="cgr.dev/chainguard/minio@sha256:c993248207127cc1e7d551822093bfc1c23b11b23fa27dea9b97544de95571b7"

  LF_WEB_CONTAINER="${LF_WEB_CONTAINER:-axoflow-langfuse-web}"
  LF_WORKER_CONTAINER="${LF_WORKER_CONTAINER:-axoflow-langfuse-worker}"
  LF_CLICKHOUSE_CONTAINER="${LF_CLICKHOUSE_CONTAINER:-axoflow-langfuse-clickhouse}"
  LF_POSTGRES_CONTAINER="${LF_POSTGRES_CONTAINER:-axoflow-langfuse-postgres}"
  LF_REDIS_CONTAINER="${LF_REDIS_CONTAINER:-axoflow-langfuse-redis}"
  LF_MINIO_CONTAINER="${LF_MINIO_CONTAINER:-axoflow-langfuse-minio}"
  LF_VOLUME_PREFIX="${LF_VOLUME_PREFIX:-axoflow-langfuse}"
  LF_VOLUMES=("$LF_VOLUME_PREFIX-postgres" "$LF_VOLUME_PREFIX-clickhouse" "$LF_VOLUME_PREFIX-redis" "$LF_VOLUME_PREFIX-minio")

  # The shared nginx that serves :443, and the Docker network it reaches containers on (deploy/host-setup.sh).
  LF_NGINX_CONF="${AXOFLOW_NGINX_CONF:-/home/cephi/prog/forgejo/nginx/conf.d/forgejo.conf}"
  LF_NGINX_CONTAINER=forgejo-nginx
  LF_NETWORK=forgejo_forgejo

  export LF_PORT LF_BASE_PATH LF_PUBLIC_URL LF_WEB_IMAGE LF_WORKER_IMAGE LF_CLICKHOUSE_IMAGE LF_POSTGRES_IMAGE
  export LF_REDIS_IMAGE LF_MINIO_IMAGE LF_WEB_CONTAINER LF_WORKER_CONTAINER LF_CLICKHOUSE_CONTAINER
  export LF_POSTGRES_CONTAINER LF_REDIS_CONTAINER LF_MINIO_CONTAINER LF_VOLUME_PREFIX LF_NETWORK
  return 0
}

# Runs docker compose for Langfuse with the installed file and secrets. As with the backend, Compose's messages can quote
# lines of the secrets file, so they are shown only in a terminal.
axoflow_langfuse_compose() {
  LF_CLICKHOUSE_CONFIG_SHA=$(axoflow_sha256 "$LF_DIR/langfuse-clickhouse.xml")
  export LF_CLICKHOUSE_CONFIG_SHA
  local command=("$AXOFLOW_DOCKER" compose -p "$LF_PROJECT" --env-file langfuse.env -f langfuse.compose.yml "$@")
  if [[ -t 2 ]]; then
    (cd "$LF_DIR" && "${command[@]}")
    return
  fi
  local status=0
  (cd "$LF_DIR" && "${command[@]}") 2>/dev/null || status=$?
  if (( status != 0 )); then
    axoflow_warn "docker compose failed (exit $status). Its messages are not shown, because they can quote langfuse.env. Run this script again in a terminal to see them."
  fi
  return "$status"
}
