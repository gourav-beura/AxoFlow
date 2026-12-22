#!/usr/bin/env bash
# Start or refresh one AxoFlow site on this host. Bind only to localhost.
set -euo pipefail

environment=${1:-}
case "$environment" in
  dev)
    http_port=8101
    container=axoflow-dev
    ;;
  prod)
    http_port=8102
    container=axoflow-prod
    ;;
  *)
    echo "usage: ensure.sh dev|prod" >&2
    exit 1
    ;;
esac

root="/home/cephi/axoflow/${environment}"
cd "$root"
export AXOFLOW_HTTP_PORT="$http_port"
export AXOFLOW_CONTAINER="$container"
docker compose -p "axoflow-${environment}" -f compose.yml up -d
curl -fsS "http://127.0.0.1:${http_port}/release.json"
