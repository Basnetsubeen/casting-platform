#!/bin/bash
set -euo pipefail
grep -qw aurora_wire_test /proc/cmdline
grep -qw role=peer /proc/cmdline
test "$PWD" = /lab && test "$(cat /sys/block/vdb/ro)" = 1 || exit 1
# Each ISP sees only its customer line, with independent NAT state and public addresses.
for i in 0 1; do
  ns=isp$i
  ip netns add "$ns"
  ip link set eth$i netns "$ns"
  ip link add transit$i type veth peer name outside netns "$ns"
  ip addr add 203.0.113.$((65+i*4))/30 dev transit$i
  ip link set transit$i up
  ip -n "$ns" addr add 203.0.113.$((66+i*4))/30 dev outside
  ip -n "$ns" link set outside up
  ip -n "$ns" addr add "$(if [ "$i" = 0 ]; then echo 192.0.2.1/24; else echo 198.51.100.2/24; fi)" dev eth$i
  ip -n "$ns" link set eth$i up
  # Unequal latency and jitter between the two independent providers.
  ip netns exec "$ns" tc qdisc add dev outside root netem delay "$((8+8*i))ms" 1ms
  ip -n "$ns" route add default via 203.0.113.$((65+i*4))
  ip netns exec "$ns" sysctl -qw net.ipv4.ip_forward=1
  ip netns exec "$ns" nft -f - <<EOF
table ip provider {
 chain post { type nat hook postrouting priority srcnat; oifname "outside" masquerade; }
 chain forward { type filter hook forward priority filter; policy drop;
  ct state established,related accept
  iifname "eth$i" ip daddr 203.0.113.80 udp dport $((51901+i)) counter accept
  iifname "eth$i" ip daddr 203.0.113.9 tcp dport 9400 counter accept
 }
}
EOF
done
ip addr add 203.0.113.80/32 dev lo
ip netns add content
ip link add public type veth peer name origin netns content
ip addr add 203.0.113.77/32 peer 203.0.113.9/32 dev public
ip link set public up
ip -n content link set lo up
ip -n content addr add 203.0.113.9/32 peer 203.0.113.77/32 dev origin
ip -n content link set origin up
ip -n content route add default via 203.0.113.77
sysctl -qw net.ipv4.ip_forward=1
python3 aurora-continuity hub --internet public --keys hub
ip netns exec content bash -e <<'OFFICE' &
  ip link add vpn-hub type wireguard
  wg set vpn-hub listen-port 51831 private-key hub.key peer "$(cat hotel.pub)" allowed-ips 10.45.0.0/24
  ip addr add 172.19.0.1/24 dev vpn-hub
  ip link set vpn-hub up
  ip route add 10.45.0.0/24 dev vpn-hub
  node traffic.cjs hub
OFFICE
nice -n 5 yes >/dev/null &
while sleep 4; do
  wg show all transfer | cut -f1,3,4
  wg show all endpoints | cut -f1,3
done
