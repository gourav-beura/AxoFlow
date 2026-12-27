#!/usr/bin/env bash
# The wall outside the worker's browsers (docs/adr/0062-live-filling.md). It drops everything that the worker's
# container network starts towards private, link-local and tailnet addresses and towards this server itself. Replies to
# connections the server opens to the worker pass. It is installed once, by hand, as root:
#
#   sudo bash deploy/worker-firewall.sh install    copies itself, and applies the rules now and at every start
#   sudo bash deploy/worker-firewall.sh apply      applies the rules now
#   sudo bash deploy/worker-firewall.sh remove     takes the rules away
#
# The rules are in the mangle table's PREROUTING chain, which a packet passes before any filter rule of Docker or
# Tailscale, whether it is for this server or forwarded. They name the bridge of the worker's network, so they hold
# whether or not the network exists yet.
set -euo pipefail

bridge=${AXOFLOW_WORKER_BRIDGE:-axoworker0}
chain=${AXOFLOW_FIREWALL_CHAIN:-AXOFLOW-WORKER}
installed=/usr/local/sbin/axoflow-worker-firewall
unit=/etc/systemd/system/axoflow-worker-firewall.service

v4() { iptables -w -t mangle "$@"; }
v6() { ip6tables -w -t mangle "$@"; }

apply() {
  v4 -N "$chain" 2>/dev/null || true
  v4 -F "$chain"
  v4 -A "$chain" -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
  # The server's own addresses, the network's gateway and any public one included.
  v4 -A "$chain" -m addrtype --dst-type LOCAL -j DROP
  local net
  for net in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10; do
    v4 -A "$chain" -d "$net" -j DROP
  done
  v4 -C PREROUTING -i "$bridge" -j "$chain" 2>/dev/null || v4 -I PREROUTING 1 -i "$bridge" -j "$chain"
  # The network has no IPv6. What still arrives over it, such as from a link-local address, is dropped.
  if command -v ip6tables >/dev/null 2>&1; then
    v6 -C PREROUTING -i "$bridge" -j DROP 2>/dev/null || v6 -I PREROUTING 1 -i "$bridge" -j DROP
  fi
}

remove() {
  v4 -D PREROUTING -i "$bridge" -j "$chain" 2>/dev/null || true
  v4 -F "$chain" 2>/dev/null || true
  v4 -X "$chain" 2>/dev/null || true
  if command -v ip6tables >/dev/null 2>&1; then
    v6 -D PREROUTING -i "$bridge" -j DROP 2>/dev/null || true
  fi
}

case "${1:-}" in
  apply) apply ;;
  remove) remove ;;
  install)
    install -m 755 "$0" "$installed"
    cat >"$unit" <<UNIT
[Unit]
Description=Keep the AxoFlow worker's browsers off the private network
Before=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=$installed apply

[Install]
WantedBy=multi-user.target
UNIT
    systemctl daemon-reload
    systemctl enable axoflow-worker-firewall.service
    systemctl restart axoflow-worker-firewall.service
    echo "installed and applied. The worker checks it within ten minutes; docker restart of the worker checks it now."
    ;;
  *)
    echo "usage: worker-firewall.sh install|apply|remove" >&2
    exit 2
    ;;
esac
