#!/bin/bash
set -euo pipefail
# Load the test payload from the local read-only drive. No host network.
test -b /dev/vdb
mkdir -p /run/lab
tar -xf /dev/vdb -C /run/lab
if ! bash /run/lab/check.sh; then
  echo 'LAB failure'
  ip -br addr
  ip route
  nft list ruleset
  journalctl --no-pager -n 40 -u network-config-service -u portal-service -u systemd-networkd -u dnsmasq
  exit 1
fi
echo "LAB all checks passed"
