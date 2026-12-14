#!/usr/bin/env bash
# For new appliances only. Never replace the state partition during updates.
set -euo pipefail
umask 077
if [[ $# != 3 ]]; then
  echo 'Usage: state-image.sh PLATFORM.env AUTHORIZED_KEYS NEW_STATE.ext4' >&2
  exit 2
fi
[[ $EUID = 0 && -s "$1" && -s "$2" && "$3" = *.ext4 && ! -e "$3" && ! -L "$3" ]]
root=$(mktemp -d)
out=$(mktemp "$3.tmp.XXXXXXXX")
trap 'rm -rf "$root"; rm -f "$out"' EXIT
mkdir -p "$root"/{identity/etc/ssh,commission,network,rauc,docker,device-manager,pms-service,portal-service,casting-backup,casting-backup-status,casting-monitor}
install -m 0600 "$1" "$root/commission/platform.env"
install -m 0600 "$2" "$root/commission/authorized_keys"
truncate -s 16G "$out"
mkfs.ext4 -q -F -m 1 -L casting-state -d "$root" "$out"
e2fsck -fn "$out"
ln -- "$out" "$3"
