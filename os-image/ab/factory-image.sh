#!/usr/bin/env bash
set -euo pipefail
if [[ $# != 3 ]]; then
  echo 'Usage: factory-image.sh ROOTFS.ext4 STATE.ext4 NEW_FACTORY.img' >&2
  exit 2
fi
here=$(cd "$(dirname "$0")" && pwd)
root=$1 state=$2 output=$3
[[ -f $root && ! -L $root && -f $state && ! -L $state && $output == *.img && ! -e $output && ! -L $output ]]
for tool in blkid sfdisk grub-mkstandalone grub-editenv mkfs.vfat mcopy mmd; do command -v "$tool" >/dev/null; done
[[ $(blkid -p -s TYPE -o value "$root") == ext4 && $(blkid -p -s TYPE -o value "$state") == ext4 ]]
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
truncate -s "$(( (data + state_size + 1) * mib ))" "$image"
sfdisk "$image" <<EOF
label: gpt
start=$((esp * 2048)), size=$((64 * 2048)), type=U, name="casting-esp"
start=$((a * 2048)), size=$((slot_size * 2048)), type=L, name="casting-root-a"
start=$((b * 2048)), size=$((slot_size * 2048)), type=L, name="casting-root-b"
start=$((data * 2048)), size=$((state_size * 2048)), type=L, name="casting-state"
EOF
truncate -s 64M "$dir/esp.fat"
mkfs.vfat -F 32 -n HGW-ESP "$dir/esp.fat"
grub-mkstandalone -O x86_64-efi -o "$dir/BOOTX64.EFI" "boot/grub/grub.cfg=$here/grub.cfg"
grub-editenv "$dir/grubenv" create
grub-editenv "$dir/grubenv" set 'ORDER=A B' A_OK=1 A_TRY=0 B_OK=0 B_TRY=0
mmd -i "$dir/esp.fat" ::/EFI ::/EFI/BOOT
mcopy -i "$dir/esp.fat" "$dir/BOOTX64.EFI" "$dir/grubenv" ::/EFI/BOOT/
dd if="$dir/esp.fat" of="$image" bs=1M seek="$esp" conv=notrunc,sparse status=none
dd if="$root" of="$image" bs=1M seek="$a" conv=notrunc,sparse status=none
# B remains empty until the first verified install.
dd if="$state" of="$image" bs=1M seek="$data" conv=notrunc,sparse,fsync status=none
ln -- "$image" "$output"
