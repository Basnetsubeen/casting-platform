#!/bin/sh
# Real-kernel check of port forwarding: the chosen port reaches the chosen device, limited sources hold,
# and nothing else on that device, on another device or from the guest network gets through.
# Run from network-config-service/ (needs Docker):
#   npx tsx test/print-ruleset.mts forwards > /tmp/f.nft
#   docker run --rm --privileged -v /tmp/f.nft:/r.nft:ro -v "$PWD/test/port-forward.sh:/t.sh:ro" debian:bookworm-slim sh /t.sh
set -e
apt-get update -qq >/dev/null && apt-get install -y -qq nftables iproute2 netcat-openbsd >/dev/null 2>&1
for n in wan guest staff gw; do ip netns add $n; ip -n $n link set lo up; done
join() { ip link add $1 type veth peer name $3; ip link set $1 netns $2; ip link set $3 netns gw; ip -n $2 addr add $4 dev $1; ip -n $2 link set $1 up; ip -n gw addr add $5 dev $3; ip -n gw link set $3 up; }
join w0 wan port1 198.51.100.9/24 198.51.100.1/24
join g0 guest port2 10.10.20.50/24 10.10.20.1/24
join s0 staff port5 10.10.40.10/24 10.10.40.1/24
ip -n wan addr add 198.51.100.10/24 dev w0
ip -n wan route add 10.10.40.0/24 via 198.51.100.1
ip -n staff addr add 10.10.40.11/24 dev s0
ip -n staff route add default via 10.10.40.1; ip -n guest route add default via 10.10.20.1
ip netns exec gw sh -c "echo 1 > /proc/sys/net/ipv4/ip_forward"
ip netns exec gw nft -f /r.nft
for p in 443 444 445; do ip netns exec staff nc -lk $p >/dev/null 2>&1 & done
sleep 1; FAILED=0
check() { if ip netns exec $2 nc -z -w2 ${6:+-s $6} $3 $4; then r=open; else r=blocked; fi
  [ "$r" = "$5" ] && echo "PASS $1: $r" || { echo "FAIL $1: got $r want $5"; FAILED=1; }; }
check "internet -> forwarded port" wan 198.51.100.1 8443 open
check "allowed source -> limited port" wan 198.51.100.1 8444 open 198.51.100.9
check "other source -> limited port" wan 198.51.100.1 8444 blocked 198.51.100.10
check "internet -> port that is not forwarded" wan 198.51.100.1 445 blocked
check "internet -> the device directly" wan 10.10.40.10 443 blocked
check "internet -> another staff device" wan 10.10.40.11 443 blocked
check "guest -> the staff device" guest 10.10.40.10 443 blocked
check "guest -> forwarded port on the gateway" guest 10.10.20.1 8443 blocked
[ $FAILED = 0 ] && echo ALL-PASS
[ $FAILED = 0 ]
