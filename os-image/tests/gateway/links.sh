#!/bin/bash
set -euo pipefail
test "$0" = /lab/links.sh && test -b /dev/vdb || exit 1
if grep -qw gateway_persistence /proc/cmdline; then
  # Offline QEMU PCI NICs use the same udev mapping as the appliance.
  udevadm settle --timeout=15
  ip -br link
  exit 0
fi
for n in {1..6}; do
  ip netns add "room$n"
  ip link add "port$n" type veth peer name "client$n" netns "room$n"
  ip link set "port$n" up
  ip -n "room$n" link set lo up
  ip -n "room$n" link set "client$n" up
done
ip -n room1 addr add 192.0.2.1/24 dev client1
ip netns exec room1 dnsmasq --conf-file=/dev/null --port=0 --dhcp-range=192.0.2.15,192.0.2.30,1h --dhcp-leasefile=/run/wan.leases --pid-file=/run/wan.pid
echo "LAB six virtual Ethernet pairs ready"
