#!/usr/bin/env bash
# From a developer workstation with Docker. No TAP, bridged NIC, or privileged container.
set -euo pipefail
cd "$(dirname "$0")/../../.."
lab=os-image/tests/gateway
disk=$(mktemp -d "${TMPDIR:-/tmp}/gateway-vm.XXXXXXXX")
echo "Disposable fixture and serial log in $disk"
image=hotel-gateway-vm:local
docker build --platform linux/amd64 --build-arg "BASE=${GATEWAY_BASE:-debian:bookworm-slim}" \
  -t "$image" -f "$lab/Dockerfile" .
mounts=(-v "$disk:/out")
if [[ ${1:-} == --persistence ]]; then
  sourceDir=$PWD/os-image/live-build-config/config/includes.chroot
  for f in usr/local/sbin/hotelgw-port-name etc/udev/rules.d/70-hotelgw-ports.rules; do
    mounts+=(-v "$sourceDir/$f:/mapping/$f:ro")
  done
fi
docker run --rm --platform linux/amd64 --network none "${mounts[@]}" "$image"
if [[ -z "${QEMU_IMAGE:-}" ]]; then
  QEMU_IMAGE=hotel-gateway-qemu:local
  docker build -t "$QEMU_IMAGE" - <<'EOF'
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends qemu-system-x86
EOF
fi
if [[ ${1:-} == --persistence ]]; then
  bash "$lab/persistence.sh" "$disk" "$QEMU_IMAGE"
  exit
fi
# The live test deliberately reuses one private disk. Keep the default smoke
# test on a snapshot, and never attach an external network to either.
phases=(gateway)
snapshot=-snapshot
if [[ ${1:-} == --live ]]; then
  phases=(install verify trial recover)
  snapshot=
fi
for phase in "${phases[@]}"; do
  case "$phase" in
    gateway) script=check.mjs ;;
    trial) script=trial.mjs ;;
    *) script=live.mjs ;;
  esac
  echo "$phase" >"$disk/phase"
  cp "$lab/$script" "$disk/check.mjs"
  COPYFILE_DISABLE=1 tar -cf "$disk/lab.tar" -C "$lab" check.sh clients.mjs \
    -C "$PWD/portal-service/deploy" portal-block.nft -C "$disk" check.mjs phase
  docker run --rm --network none -v "$disk:/fixture" -w /fixture --entrypoint timeout "$QEMU_IMAGE" \
    650 qemu-system-x86_64 -machine q35,accel=tcg -cpu max -m 1536 -smp 2 \
    -display none -nic none -no-reboot $snapshot -kernel kernel -initrd initrd \
    -append 'root=/dev/vda rw console=ttyS0 fsck.mode=skip net.ifnames=0 apparmor=0' \
    -drive if=virtio,format=raw,file=root.ext4 \
    -drive if=virtio,format=raw,file=lab.tar,readonly=on \
    -serial "file:$phase.serial" -monitor none
  grep -a 'LAB ' "$disk/$phase.serial"
  grep -aq 'LAB all checks passed' "$disk/$phase.serial"
done
