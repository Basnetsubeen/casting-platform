#!/bin/bash
set -euo pipefail
grep -qw 'peak=[ab]\|peak=clients' /proc/cmdline || exit 2
exec >/dev/hvc0 2>&1
trap 'echo HA FAILED at $LINENO; ip -br addr' ERR
export PATH="$PWD:$PATH" LD_LIBRARY_PATH="$PWD" HOTEL_PAIR_ROOT="$PWD/site" HOTEL_PAIR_FLOWS=1
ulimit -n 65536
if grep -qw peak=clients /proc/cmdline; then
    for nic in eth0 eth1 eth2 eth3; do ip link set "$nic" up; done
    for name in isp guest; do
        ip netns add "$name"
        ip link add "$name" type bridge
        ip link set "$name" up
        ip link add "$name-v" type veth peer name end netns "$name"
        ip link set "$name-v" master "$name"
        ip link set "$name-v" up
        ip -n "$name" link set end up
        ip -n "$name" link set lo up
    done
    for nic in eth0 eth2; do ip link set "$nic" master isp; done
    for nic in eth1 eth3; do ip link set "$nic" master guest; done
    ip -n guest link set end address 02:00:00:00:00:50
    ip -n guest address add 10.40.0.2/16 dev end
    # Keep the gateway address off the local route. Return packets for
    # simulated devices go through the generator's one virtual NIC.
    ip -n guest route add local 10.40.0.0/16 dev lo
    ip -n guest route add table local 10.40.0.1/32 dev end src 10.40.0.2
    ip -n guest route add local 10.41.0.0/16 dev lo
    ip -n guest route add default via 10.40.0.1
    ip -n isp address add 192.0.2.2/24 dev end
    # A synthetic public destination reachable ONLY in this namespace.
    ip -n isp address add 93.184.216.34/32 dev end
    (ip netns exec isp python3 -Bu load.py isp || echo HA FAILED) &
    (ip netns exec guest node apps.cjs player || echo HA FAILED) &
    (ip netns exec guest python3 -Bu load.py devices || echo HA FAILED) &
    ip netns exec guest python3 -Bu load.py clients
else
    # Allow the systemd fixture to re-enter the same disk after the power cut.
    sed -i 's/mkdir \/lab/mkdir -p \/lab/' /etc/systemd/system/probe.service
    side=a; if grep -qw peak=b /proc/cmdline; then side=b; fi
    ip link set eth0 name wan
    ip link set eth1 name lan
    for nic in wan lan eth2; do ip link set "$nic" up; done
    conntrack -V
    modprobe nf_conntrack
    echo 0 >/proc/sys/net/netfilter/nf_conntrack_tcp_loose
    echo 1 >/proc/sys/net/ipv4/ip_forward
    rm -f /tmp/apps
    node apps.cjs provision
    python3 -Bu gateway.py "$side"
fi
