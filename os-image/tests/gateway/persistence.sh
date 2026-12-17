#!/usr/bin/env bash
# Called only with the fresh disk directory made by run.sh.
set -euo pipefail
lab=$(cd "$(dirname "$0")" && pwd)
disk=$1
image=$2
test -f "$disk/root.ext4"
nics=()
for n in 1 2 3 4; do
  nics+=(-netdev "hubport,id=nic$n,hubid=$n"
    -device "virtio-net-pci,netdev=nic$n,mac=52:54:00:12:34:0$n")
done
cp "$lab/persistence.mjs" "$disk/check.mjs"
for phase in draft confirm verify; do
  echo "$phase" >"$disk/phase"
  COPYFILE_DISABLE=1 tar -cf "$disk/lab.tar" -C "$lab" check.sh -C "$disk" phase check.mjs
  docker run --rm --network none -v "$disk:/fixture" -w /fixture --entrypoint timeout "$image" \
    300 qemu-system-x86_64 -machine q35,accel=tcg -cpu max -m 1536 -smp 2 \
    -display none -no-reboot "${nics[@]}" -kernel kernel -initrd initrd \
    -append 'root=/dev/vda rw console=ttyS0 fsck.mode=skip net.ifnames=0 apparmor=0 gateway_persistence' \
    -drive if=virtio,format=raw,file=root.ext4 \
    -drive if=virtio,format=raw,file=lab.tar,readonly=on \
    -serial "file:$phase.serial" -monitor none
  grep -a 'LAB ' "$disk/$phase.serial"
  grep -aq 'LAB all checks passed' "$disk/$phase.serial"
done
