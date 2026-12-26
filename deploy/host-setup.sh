#!/usr/bin/env bash
# One-time host setup on cephi-server. Publishes /jobs/ on the existing :443 address, and makes /job-dev/ there a
# redirect to the dev app on port 8446 (docs/adr/0050-job-dev-redirects-to-the-dev-app.md). Running it again is safe.
set -euo pipefail

repo_root=$(cd "$(dirname "$0")/.." && pwd)
# The tests point these two at a temporary folder.
install_root=${AXOFLOW_ROOT:-/home/cephi/axoflow}
nginx_conf=${AXOFLOW_NGINX_CONF:-/home/cephi/prog/forgejo/nginx/conf.d/forgejo.conf}
redirect_from=https://cephilab.tail6bc98a.ts.net/job-dev/
redirect_to=https://cephilab.tail6bc98a.ts.net:8446/

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Work out the new nginx file first, so a file that needs a hand edit stops the script before it changes anything.
python3 -I - "$nginx_conf" "$repo_root/deploy/forgejo-locations.conf" "$work/nginx.conf" <<'PY'
from pathlib import Path
import re
import sys

conf, snippet, out = (Path(arg) for arg in sys.argv[1:])
text = conf.read_bytes().decode()
new = snippet.read_text()
dev_at = new.index("    location = /job-dev {")
jobs_at = new.index("    location = /jobs {")
comment, dev, jobs = new[:dev_at], new[dev_at:jobs_at].rstrip("\n") + "\n", new[jobs_at:]

# The /job-dev locations the repo installed before the redirect, and the two comments it put above them.
old_dev = """    location = /job-dev {
        absolute_redirect off;
        return 301 /job-dev/;
    }

    location /job-dev/ {
        proxy_pass http://axoflow-dev:80/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $fwd_proto;
    }
"""
old_comments = [
    "    # AxoFlow. Trailing slash matters: the prototype loads assets with relative URLs.\n",
    "    # AxoFlow. Trailing slash matters: /job-dev and /jobs redirect to the slashed paths.\n"
    "    # Both React packs use absolute asset URLs under their prefix; these locations still strip that prefix.\n",
]


def declares(name, body):
    return re.search(rf"(?m)^[ \t]*location[ \t]+(?:(?:=|\^~|~\*?)[ \t]+)?\^?/{name}(?![\w-])", body) is not None


# `rest` is the file without the two locations this script knows; any other /job-dev location is someone's edit.
has_dev = True
if dev in text:
    rest = text.replace(dev, "", 1)
elif old_dev in text:
    above = next((known for known in old_comments if known + old_dev in text), "")
    rest = text.replace(above + old_dev, "", 1)
    text = text.replace(above + old_dev, (comment if above else "") + dev, 1)
else:
    has_dev = False
    rest = text
if declares("job-dev", rest):
    raise SystemExit(
        f"{conf} has /job-dev locations that differ from the ones this repo installed. Nothing was changed. "
        "Edit them by hand: see deploy/forgejo-locations.conf."
    )

addition = ""
if not has_dev:
    addition = comment + dev + ("" if declares("jobs", rest) else "\n" + jobs)
elif not declares("jobs", rest):
    addition = jobs
if addition:
    trimmed = text.rstrip()
    if not trimmed.endswith("}"):
        raise SystemExit(f"{conf} does not end with a server block")
    text = trimmed[:-1] + "\n" + addition + "}\n"
out.write_bytes(text.encode())
PY

mkdir -p "$install_root/bin" "$install_root/prod/site"
install -m 755 "$repo_root/deploy/ensure.sh" "$install_root/bin/ensure.sh"
install -m 644 "$repo_root/deploy/compose.yml" "$install_root/prod/compose.yml"
install -m 644 "$repo_root/deploy/nginx.conf" "$install_root/prod/nginx.conf"
install -m 644 "$repo_root/deploy/forgejo-locations.conf" "$install_root/forgejo-locations.conf"

if [[ ! -f "$install_root/prod/site/index.html" ]]; then
  printf '%s\n' '<!DOCTYPE html><title>AxoFlow prod</title><p>AxoFlow prod is waiting for the first deploy.</p>' > "$install_root/prod/site/index.html"
  printf '%s\n' '{"environment":"prod","commit":"none","site":"placeholder"}' > "$install_root/prod/site/release.json"
fi

"$install_root/bin/ensure.sh" prod

# The file is written in place, so a bind mount of it keeps working. No earlier backup is overwritten.
backup=""
if ! cmp -s "$work/nginx.conf" "$nginx_conf"; then
  backup="${nginx_conf}.bak.axoflow-job-dev"
  if [[ -e "$backup" ]] && ! cmp -s "$backup" "$nginx_conf"; then
    backup="${backup}.$(date -u +%Y%m%dT%H%M%SZ)"
  fi
  cp -p "$nginx_conf" "$backup"
  cat "$work/nginx.conf" > "$nginx_conf"
  echo "changed ${nginx_conf}; the file before the change is ${backup}"
fi

if ! docker exec forgejo-nginx nginx -t; then
  if [[ -n "$backup" ]]; then
    cat "$backup" > "$nginx_conf"
    echo "nginx -t failed: ${nginx_conf} is put back as it was, and nginx was not reloaded." >&2
  else
    echo "nginx -t failed: nginx was not reloaded. ${nginx_conf} was not changed by this run." >&2
  fi
  exit 1
fi
docker exec forgejo-nginx nginx -s reload

# The old workers answer for a moment after a reload, so try for a few seconds. The redirect is not followed.
answer=""
for _ in 1 2 3 4 5 6 7 8 9 10; do
  answer=$(curl -sS -o /dev/null --max-time 5 -w '%{http_code} %{redirect_url}' "$redirect_from") || true
  [[ "$answer" == "302 ${redirect_to}" ]] && break
  sleep 1
done
if [[ "$answer" != "302 ${redirect_to}" ]]; then
  echo "${redirect_from} answered '${answer}', not a 302 to ${redirect_to}." >&2
  echo "The container axoflow-dev is kept. Running this script again is safe." >&2
  latest=""
  for file in "${nginx_conf}".bak.axoflow-job-dev*; do
    [[ -e "$file" ]] && latest=$file
  done
  [[ -n "$latest" ]] && echo "The nginx file before the move is ${latest}." >&2
  exit 1
fi
echo "${redirect_from} redirects to ${redirect_to}"

# Last: nginx looks up a proxied container's name when it loads, so the container goes only after its location has.
old_site=$(docker ps --all --quiet --filter 'name=^/axoflow-dev$')
if [[ -n "$old_site" ]]; then
  docker rm -f axoflow-dev
fi

# Path URLs replace the earlier port URLs. Leave the :443 Forgejo serve alone.
tailscale serve --https=8443 off || true
tailscale serve --https=9443 off || true
tailscale serve status
