#!/bin/bash
# Test runner only. Limit queued writes on a RAM-constrained, emulated virtio disk.
# Reboot restores the kernel defaults. Do not apply this to physical machines.
set -euo pipefail
[[ $EUID == 0 && $(cat /sys/class/dmi/id/sys_vendor) == QEMU ]]
[[ -f /run/casting-slot-confirmed && -f /home/rollback-evidence/baseline.json ]]
[[ ! -e /etc/casting-monitor-webhook.json ]]
case $(findmnt -n -o SOURCE /srv/casting) in
  /dev/vda4) ;;
  /dev/mapper/casting-state)
    cryptsetup isLuks --type luks2 /dev/vda4
    [[ -e /sys/dev/block/$(findmnt -nro MAJ:MIN /srv/casting)/slaves/vda4 ]]
    ;;
  *) exit 1 ;;
esac
grep -qw rauc.slot=A /proc/cmdline
state=$(grub-editenv /boot/efi/EFI/BOOT/grubenv list)
grep -qx 'ORDER=A B' <<<"$state"
grep -qx 'B_OK=0' <<<"$state"
exec 9>/run/casting-install-update.lock
flock -n 9
# Retain the interrupted private copy for inspection. Check space before
# retrying because this occupies the original state volume.
shopt -s nullglob
for dir in /srv/casting/rauc/verified.????????; do
  [[ -d "$dir" && ! -L "$dir" && $(stat -c %u:%a "$dir") == 0:700 ]]
  [[ "$dir" =~ /verified\.[A-Za-z0-9]{8}$ ]]
  [[ -f "$dir/update.raucb" && -f "$dir/update.mldsa" ]]
  [[ $(stat -c %Y "$dir") -lt $(awk '$1 == "btime" {print $2}' /proc/stat) ]]
  target=/home/rollback-evidence/${dir##*/}
  [[ ! -e "$target" && ! -L "$target" ]]
  mv -T "$dir" "$target"
  echo "Preserved interrupted test bundle under rollback-evidence"
done
# Bound dirty pages directly. Avoid waiting on the guest's writeback
# throttler behind another writeback cache on the host.
sysctl -w vm.dirty_background_bytes=8388608 vm.dirty_bytes=33554432
if [[ -f /sys/block/vda/queue/wbt_lat_usec ]]; then
  echo 0 >/sys/block/vda/queue/wbt_lat_usec
  grep -qx 0 /sys/block/vda/queue/wbt_lat_usec
fi
