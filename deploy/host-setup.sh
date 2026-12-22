#!/usr/bin/env bash
# One-time host setup on cephi-server. Publishes path URLs on the existing :443 address.
set -euo pipefail

repo_root=$(cd "$(dirname "$0")/.." && pwd)
install_root=/home/cephi/axoflow
nginx_conf=/home/cephi/prog/forgejo/nginx/conf.d/forgejo.conf

mkdir -p "$install_root/bin" "$install_root/dev/site" "$install_root/prod/site"
install -m 755 "$repo_root/deploy/ensure.sh" "$install_root/bin/ensure.sh"
install -m 644 "$repo_root/deploy/compose.yml" "$install_root/dev/compose.yml"
install -m 644 "$repo_root/deploy/compose.yml" "$install_root/prod/compose.yml"
install -m 644 "$repo_root/deploy/nginx.conf" "$install_root/dev/nginx.conf"
install -m 644 "$repo_root/deploy/nginx.conf" "$install_root/prod/nginx.conf"
install -m 644 "$repo_root/deploy/forgejo-locations.conf" "$install_root/forgejo-locations.conf"

if [[ ! -f "$install_root/dev/site/index.html" ]]; then
  printf '%s\n' '<!DOCTYPE html><title>AxoFlow dev</title><p>AxoFlow dev is waiting for the first deploy.</p>' > "$install_root/dev/site/index.html"
  printf '%s\n' '{"environment":"dev","commit":"none","site":"placeholder"}' > "$install_root/dev/site/release.json"
fi
if [[ ! -f "$install_root/prod/site/index.html" ]]; then
  printf '%s\n' '<!DOCTYPE html><title>AxoFlow prod</title><p>AxoFlow prod is waiting for the first deploy.</p>' > "$install_root/prod/site/index.html"
  printf '%s\n' '{"environment":"prod","commit":"none","site":"placeholder"}' > "$install_root/prod/site/release.json"
fi

"$install_root/bin/ensure.sh" dev
"$install_root/bin/ensure.sh" prod

if ! grep -q 'location /job-dev/' "$nginx_conf"; then
  cp "$nginx_conf" "${nginx_conf}.bak.axoflow"
  python3 - "$nginx_conf" "$install_root/forgejo-locations.conf" <<'PY'
from pathlib import Path
import sys
conf = Path(sys.argv[1])
snippet = Path(sys.argv[2]).read_text()
text = conf.read_text()
if not text.rstrip().endswith("}"):
    raise SystemExit("forgejo.conf does not end with a server block")
trimmed = text.rstrip()
conf.write_text(trimmed[:-1] + "\n" + snippet + "}\n")
PY
fi

docker exec forgejo-nginx nginx -t
docker exec forgejo-nginx nginx -s reload

# Path URLs replace the earlier port URLs. Leave the :443 Forgejo serve alone.
tailscale serve --https=8443 off || true
tailscale serve --https=9443 off || true
tailscale serve status
