#!/bin/bash
# Usage: add-uefi.sh IMAGE
# Lets the finished image start on computers without a legacy BIOS. live-build can't do this for "hdd" images,
# so this adds a small GRUB to the first partition. BIOS computers keep using syslinux. Not signed for Secure Boot.
# Needs grub-common, grub-efi-amd64-bin, mtools and fdisk.
set -euo pipefail
IMG=$1
export MTOOLS_SKIP_CHECK=1
PART="$IMG@@1048576"
WORK=$(mktemp -d)
# Both ways of starting must pass the same options, so copy them from the BIOS menu.
OPTIONS=$(mtype -i "$PART" ::/syslinux/live.cfg | tr -d '\r' | sed -n 's/^[[:space:]]*append //p' | head -1)
[[ "$OPTIONS" == boot=live*persistence* ]] || { echo "No start options found in the image" >&2; exit 1; }
cat > "$WORK/grub.cfg" <<CFG
regexp --set=1:root '^\((.+)\)' "\$cmdpath"
if [ ! -e (\$root)/live/vmlinuz ]; then search --no-floppy --set=root --file /live/vmlinuz; fi
echo "Starting..."
linux (\$root)/live/vmlinuz $OPTIONS
initrd (\$root)/live/initrd.img
boot
CFG
grub-mkstandalone -O x86_64-efi --modules="part_msdos part_gpt fat search search_fs_file regexp test echo linux normal all_video" \
  --fonts= --locales= --themes= -o "$WORK/BOOTX64.EFI" "boot/grub/grub.cfg=$WORK/grub.cfg"
mmd -i "$PART" ::/EFI ::/EFI/BOOT
mcopy -i "$PART" "$WORK/BOOTX64.EFI" ::/EFI/BOOT/BOOTX64.EFI
mdir -b -i "$PART" ::/EFI/BOOT/BOOTX64.EFI
sfdisk --quiet --part-type "$IMG" 1 ef
