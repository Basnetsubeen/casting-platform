#!/bin/bash
# Stage into an extracted OS image only.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(realpath "$1")
[[ "$root" != / && -f "$root/etc/casting-release" && -s "$root/boot/casting-initrd" ]]
units="$root/etc/systemd/system"
install -m 0644 "$here"/*.target "$here/recovery-menu.service" "$units/"
install -m 0755 "$here/casting-recovery" "$root/usr/local/sbin/"
install -m 0755 "$here/../casting-boot-health" "$root/usr/local/sbin/"
install -m 0644 "$here/../casting-boot-health.service" "$units/boot-healthy.service"
ln -sfn boot-healthy.service "$units/casting-boot-health.service"
ln -sfn ../boot-healthy.service "$units/multi-user.target.wants/boot-healthy.service"
install -d "$root/var/log/journal"
install -d "$units/local-fs.target.wants" "$root/home"
install -m 0644 "$here/home.mount" "$units/home.mount"
ln -sfn ../home.mount "$units/local-fs.target.wants/home.mount"
