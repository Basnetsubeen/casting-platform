#!/bin/sh
# Checks hotelgw-port-name against a fake sysfs. Run on any Linux (or in Docker):
#   docker run --rm -v "$PWD:/w:ro" debian:bookworm-slim sh /w/test-port-name.sh
set -e
here=$(cd "$(dirname "$0")" && pwd)
helper="$here/live-build-config/config/includes.chroot/usr/local/sbin/hotelgw-port-name"
root=$(mktemp -d); trap 'rm -rf "$root"' EXIT
export HOTELGW_SYSFS="$root" HOTELGW_PORT_MAP="$root/port-map"

pci() { mkdir -p "$root/bus/pci/devices/$1"; echo "$2" > "$root/bus/pci/devices/$1/class"; }
nic() { mkdir -p "$root/class/net/$1"; ln -s "../../../bus/pci/devices/$2" "$root/class/net/$1/device"; }

# Seven Ethernet functions with a VGA and a WiFi function in between; kernel names deliberately
# in a different order from PCI order, as async probing produces on real boards.
pci 0000:00:02.0 0x030000                      # VGA: not counted
pci 0000:01:00.0 0x020000; nic eth3 0000:01:00.0
pci 0000:01:00.1 0x020000; nic eth0 0000:01:00.1
pci 0000:02:00.0 0x028000; nic wlan0 0000:02:00.0  # WiFi (0x0280): not counted
pci 0000:03:00.0 0x020000; nic eth5 0000:03:00.0
pci 0000:04:00.0 0x020000; nic eth1 0000:04:00.0
pci 0000:0a:00.0 0x020000; nic eth2 0000:0a:00.0   # 0a sorts after 04, before 10
pci 0000:10:00.0 0x020000; nic eth4 0000:10:00.0
pci 0000:11:00.0 0x020000; nic eth6 0000:11:00.0   # 7th NIC: left alone

fail=0
expect() {
  got=$("$helper" "$1" 2>/dev/null) || got="(none)"
  if [ "$got" = "$2" ]; then echo "PASS $1 -> $2"; else echo "FAIL $1 -> $got, want $2"; fail=1; fi
}
expect eth3 port1; expect eth0 port2; expect eth5 port3; expect eth1 port4
expect eth2 port5; expect eth4 port6; expect eth6 "(none)"; expect wlan0 "(none)"; expect nope "(none)"

# Per-board map overrides PCI order; unlisted or malformed entries are left alone.
printf '0000:10:00.0 port1\n0000:01:00.0 port2\n0000:03:00.0 eth9\n' > "$HOTELGW_PORT_MAP"
expect eth4 port1; expect eth3 port2; expect eth5 "(none)"; expect eth0 "(none)"

# virtio-net (QEMU, the appliance test VM): class/net/X/device is a virtio device under the PCI function.
root=$(mktemp -d); export HOTELGW_SYSFS="$root" HOTELGW_PORT_MAP="$root/port-map"
pci 0000:00:03.0 0x020000; mkdir -p "$root/bus/pci/devices/0000:00:03.0/virtio1"
pci 0000:00:04.0 0x020000; mkdir -p "$root/bus/pci/devices/0000:00:04.0/virtio0"
mkdir -p "$root/class/net/eth0" "$root/class/net/eth1"
ln -s ../../../bus/pci/devices/0000:00:04.0/virtio0 "$root/class/net/eth0/device"
ln -s ../../../bus/pci/devices/0000:00:03.0/virtio1 "$root/class/net/eth1/device"
expect eth1 port1; expect eth0 port2

[ $fail = 0 ] && echo ALL-PASS
