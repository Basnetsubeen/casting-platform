#!/bin/sh
# Only for an offline disposable virtual machine with an empty network stack.
set -eu
[ "$(ls /sys/class/net)" = lo ] && grep -q 'init=/bin/bash' /proc/cmdline || exit 2
ip link set lo up
client() {
    ip netns add "$1"
    ip link add "$1" type veth peer name eth0 netns "$1"
    ip addr add "10.10.$2.1/24" dev "$1"
    ip link set "$1" up
    ip -n "$1" link set eth0 address 02:00:00:00:00:50
    ip -n "$1" link set eth0 up
    ip -n "$1" addr add "10.10.$2.50/24" dev eth0
    ip -n "$1" route add default via "10.10.$2.1"
}
client port5 40
client vlan30 30
# A third namespace serves as the routed destination. Test both input and forward hooks.
client sink 60
echo 1 > /proc/sys/net/ipv4/ip_forward
ip netns exec sink python3 -m http.server 8181 >/dev/null 2>&1 </dev/null &
python3 -m http.server 8181 >/dev/null 2>&1 </dev/null &
sleep 2
check() {
    for destination in "10.10.$2.1" 10.10.60.50; do
        ip netns exec "$1" python3 -c '
import socket,sys
try:
    socket.create_connection((sys.argv[1],8181),1).close()
    result="open"
except socket.timeout:
    result="blocked"
print(sys.argv[1],result)
assert result==sys.argv[2]' "$destination" "$3"
    done
}
check port5 40 open
check vlan30 30 open
nft -f permanent.nft
check port5 40 blocked
check vlan30 30 open
nft -j list set inet hotelgw_security newcomers
nft -f revoked.nft
check vlan30 30 blocked
nft -f temporary.nft
check vlan30 30 open
sleep 6
check vlan30 30 blocked
