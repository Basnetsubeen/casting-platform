#!/bin/bash
# Build an offline verification template from an unpacked clean appliance root.
set -euo pipefail
if [[ $# != 2 ]]; then echo "usage: $0 CLEAN_APPLIANCE_ROOT NEW_TEMPLATE_DIRECTORY" >&2; exit 2; fi
root=$(realpath "$1")
dest=$(realpath -m "$2")
[[ "$root" != / && "$dest" != "$root" && "$dest/" != "$root/"* ]]
test -x "$root/usr/local/sbin/casting-restore-guest"
test -f "$root/etc/systemd/system/casting-restore-guest.service"
test -f "$root/opt/casting-platform/docker-compose.yml"
test ! -e "$root/var/lib/docker/volumes"
if [[ -d "$root/var/lib/docker/containers" ]]; then
  test -z "$(find "$root/var/lib/docker/containers" -mindepth 1 -maxdepth 1 -print -quit)"
fi
test ! -e "$root/var/lib/casting-backup/backup.json"
shopt -s nullglob
kernels=("$root"/boot/vmlinuz-*)
test "${#kernels[@]}" = 1
kernel=${kernels[0]}
initrd="$root/boot/initrd.img-${kernel##*/vmlinuz-}"
test -f "$initrd"
umask 077
mkdir -- "$dest"
cp -- "$kernel" "$dest/kernel"
cp -- "$initrd" "$dest/initrd"
# Leave room for image loading, the encrypted input, restore staging and PostgreSQL.
used=$(du -sm -- "$root" | cut -f1)
truncate -s "$((used + ${RESTORE_FREE_MIB:-16384}))M" "$dest/root.ext4.partial"
mkfs.ext4 -q -F -d "$root" "$dest/root.ext4.partial"
mv -- "$dest/root.ext4.partial" "$dest/root.ext4"
