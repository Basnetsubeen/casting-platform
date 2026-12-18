#!/usr/bin/env bash
set -euo pipefail
if [[ $# != 3 ]]; then
  echo 'Usage: factory-image.sh ROOTFS.ext4 STATE.ext4|STATE.luks NEW_FACTORY.img' >&2
  exit 2
fi
here=$(cd "$(dirname "$0")" && pwd)
root=$1 state=$2 output=$3
[[ -f $root && ! -L $root && -f $state && ! -L $state && $output == *.img && ! -e $output && ! -L $output ]]
for tool in blkid sfdisk grub-mkstandalone grub-editenv mkfs.vfat mcopy mmd tune2fs debugfs e2fsck grub-script-check; do command -v "$tool" >/dev/null; done
[[ $(blkid -p -s TYPE -o value "$root") == ext4 ]]
layout=$(debugfs -R 'cat /etc/fstab' "$root" 2>/dev/null)
if grep -q '^/dev/mapper/casting-state ' <<<"$layout"; then
  cryptsetup isLuks --type luks2 "$state"
else
  grep -q '^PARTLABEL=casting-state ' <<<"$layout"
  [[ $(blkid -p -s TYPE -o value "$state") == ext4 ]]
fi
dir=$(mktemp -d)
image=$(mktemp "${output}.tmp.XXXXXXXX")
trap 'rm -rf "$dir"; rm -f "$image"' EXIT

# Partition 1 is the ESP. Partitions 2–3 hold interchangeable OS images and 4 holds state.
mib=$((1024 * 1024))
esp=1 a=65
slot_size=$(( ($(wc -c < "$root") + mib - 1) / mib ))
state_size=$(( ($(wc -c < "$state") + mib - 1) / mib ))
b=$((a + slot_size))
data=$((b + slot_size))
rescue=$((data + state_size))
truncate -s "$(( (rescue + slot_size + 1) * mib ))" "$image"
sfdisk "$image" <<EOF
label: gpt
start=$((esp * 2048)), size=$((64 * 2048)), type=U, name="casting-esp"
start=$((a * 2048)), size=$((slot_size * 2048)), type=L, name="casting-root-a"
start=$((b * 2048)), size=$((slot_size * 2048)), type=L, name="casting-root-b"
start=$((data * 2048)), size=$((state_size * 2048)), type=L, name="casting-state"
start=$((rescue * 2048)), size=$((slot_size * 2048)), type=L, name="casting-recovery"
EOF
truncate -s 64M "$dir/esp.fat"
mkfs.vfat -F 32 -n HGW-ESP "$dir/esp.fat"
cp "$here/grub.cfg" "$dir/grub.cfg"
if [[ ${CASTING_CONSOLE:-} = serial ]]; then
  sed -i 's/console=ttyS0,115200 console=tty0/console=tty0 console=ttyS0,115200/' "$dir/grub.cfg"
fi
grub-script-check "$dir/grub.cfg"
grub-mkstandalone -O x86_64-efi -o "$dir/BOOTX64.EFI" "boot/grub/grub.cfg=$dir/grub.cfg"
grub-editenv "$dir/grubenv" create
grub-editenv "$dir/grubenv" set 'ORDER=A B' A_OK=1 A_TRY=0 B_OK=0 B_TRY=0 boot_fail_count=0 boot_pending=0 last_attempt=A
# An independent, uncommissioned kernel and userspace survive loss of both slots.
debugfs -R 'cat /usr/local/sbin/casting-recovery' "$root" | cmp - "$here/recovery/casting-recovery"
cp --sparse=always "$root" "$dir/rescue"
tune2fs -U random -L HGW-RESCUE "$dir/rescue"
debugfs -w -R "write $dir/BOOTX64.EFI /boot/casting-rescue.efi" "$dir/rescue"
debugfs -R 'cat /boot/casting-rescue.efi' "$dir/rescue" | cmp - "$dir/BOOTX64.EFI"
e2fsck -fn "$dir/rescue"
dd if="$dir/rescue" of="$image" bs=1M seek="$rescue" conv=notrunc,sparse status=none
mmd -i "$dir/esp.fat" ::/EFI ::/EFI/BOOT
mcopy -i "$dir/esp.fat" "$dir/BOOTX64.EFI" "$dir/grubenv" ::/EFI/BOOT/
dd if="$dir/esp.fat" of="$image" bs=1M seek="$esp" conv=notrunc,sparse status=none
dd if="$root" of="$image" bs=1M seek="$a" conv=notrunc,sparse status=none
# B remains empty until the first verified install.
dd if="$state" of="$image" bs=1M seek="$data" conv=notrunc,sparse,fsync status=none
ln -- "$image" "$output"
