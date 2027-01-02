#!/bin/sh
# Installs the root shell service on the server that runs the hub. Run it on that server: sudo sh deployment/hub-shell/install.sh
# The hub can't reach it until docker-compose.fleet-shell.yml is added. To remove it: sudo sh deployment/hub-shell/install.sh remove
set -eu
[ "$(id -u)" = 0 ] || { echo "Run this with sudo." >&2; exit 1; }
if [ "${1:-}" = remove ]; then
  systemctl disable --now os-shell.service
  rm -f /etc/systemd/system/os-shell.service /usr/local/sbin/os-shell
  systemctl daemon-reload
  echo "Removed. Start the hub again without docker-compose.fleet-shell.yml."
  exit 0
fi
for need in systemctl setsid python3; do command -v "$need" >/dev/null || { echo "This server has no $need, which the shell needs." >&2; exit 1; }; done
from="$(cd "$(dirname "$0")/../.." && pwd)/os-image/live-build-config/config/includes.chroot"
install -m 0755 "$from/usr/local/sbin/os-shell" /usr/local/sbin/os-shell
install -m 0644 "$from/etc/systemd/system/os-shell.service" /etc/systemd/system/os-shell.service
systemctl daemon-reload
systemctl enable os-shell.service
systemctl restart os-shell.service
sleep 1
systemctl is-active --quiet os-shell.service || { journalctl -u os-shell.service -n 20 --no-pager >&2; exit 1; }
echo "The shell service runs. Now start the hub with docker-compose.fleet-shell.yml added."
