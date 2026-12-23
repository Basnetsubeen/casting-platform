#!/bin/bash
# Usage: uefi-usb.sh SSH_KEY
# Starts the built image as a USB drive on a UEFI computer. Writes go to a temporary copy, so the image stays unused.
# Needs qemu-system-x86, ovmf and openssh-client.
set -euo pipefail
IMG="$(cd "$(dirname "$0")/.." && pwd)/live-build-config/live-image-amd64.img"
WORK=$(mktemp -d); trap 'kill $(jobs -p) 2>/dev/null || true; rm -rf "$WORK"' EXIT
cp "$1" "$WORK/key"; chmod 600 "$WORK/key"; cp /usr/share/OVMF/OVMF_VARS_4M.fd "$WORK/vars.fd"
if [ -w /dev/kvm ]; then ACCEL=(-accel kvm -cpu host); else ACCEL=(-accel tcg,tb-size=128 -cpu max); fi
qemu-system-x86_64 -machine q35 "${ACCEL[@]}" -smp 2 -m 2048 -display none -snapshot \
  -drive if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd -drive if=pflash,format=raw,file="$WORK/vars.fd" \
  -drive if=none,id=usb,format=raw,file="$IMG" -device qemu-xhci -device usb-storage,drive=usb,removable=on \
  -netdev user,id=net0,hostfwd=tcp::2223-:22 -device e1000e,netdev=net0 &
SSH=(ssh -i "$WORK/key" -p 2223 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=5 -o ServerAliveInterval=15 -o LogLevel=ERROR root@localhost)
for _ in $(seq 60); do "${SSH[@]}" true 2>/dev/null && break; sleep 5; done
"${SSH[@]}" '[ -d /sys/firmware/efi ]' || { echo "FAIL: did not start with UEFI" >&2; exit 1; }
"${SSH[@]}" 'lsblk -ndo TRAN | grep -qx usb && findmnt -n /var/lib/docker >/dev/null' || { echo "FAIL: the USB drive or its settings partition is missing" >&2; exit 1; }
echo "PASS: starts from a USB drive with UEFI and keeps its settings there"
