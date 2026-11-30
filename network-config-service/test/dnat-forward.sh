#!/bin/sh
# Real-kernel check that the generated forward rules still match after a Docker-style DNAT.
# Unit tests only check strings; this proves a guest can reach published ports and not the CMS.
# Run from network-config-service/ (needs Docker; works on macOS via Docker Desktop's VM):
#   npx tsx test/print-ruleset.mts > /tmp/r.nft
#   docker run --rm --privileged -v /tmp/r.nft:/r.nft:ro -v "$PWD/test/dnat-forward.sh:/t.sh:ro" debian:bookworm-slim /t.sh
set -e
apt-get update -qq >/dev/null && apt-get install -y -qq nftables iproute2 netcat-openbsd >/dev/null 2>&1
for n in client gw app; do ip netns add $n; done
ip link add c0 type veth peer name port2; ip link set c0 netns client; ip link set port2 netns gw
ip link add a0 type veth peer name br-test; ip link set a0 netns app; ip link set br-test netns gw
ip -n client addr add 10.10.20.50/24 dev c0; ip -n client link set c0 up; ip -n client link set lo up
ip -n client route add default via 10.10.20.1
ip -n gw addr add 10.10.20.1/24 dev port2; ip -n gw link set port2 up
ip -n gw addr add 172.18.0.1/24 dev br-test; ip -n gw link set br-test up; ip -n gw link set lo up
ip -n app addr add 172.18.0.2/24 dev a0; ip -n app link set a0 up; ip -n app link set lo up
ip -n app route add default via 172.18.0.1
ip netns exec gw sh -c "echo 1 > /proc/sys/net/ipv4/ip_forward"
ip netns exec gw nft -f /r.nft
# What Docker does for published ports: DNAT to the container before the forward hook.
ip netns exec gw nft -f - <<'NFT'
table ip dockerlike {
  chain pre {
    type nat hook prerouting priority -100;
    tcp dport { 3000, 4000, 4100, 5173 } dnat to 172.18.0.2
  }
}
NFT
for p in 3000 4000 4100 5173; do ip netns exec app nc -lk $p >/dev/null 2>&1 & done
sleep 1
check() { if ip netns exec client nc -z -w2 10.10.20.1 $1; then r=open; else r=blocked; fi
  [ "$r" = "$2" ] && echo "PASS guest -> gateway:$1 $r" || { echo "FAIL guest -> gateway:$1 got $r want $2"; FAILED=1; }; }
FAILED=0
check 5173 open; check 4000 open; check 4100 open; check 3000 blocked
[ $FAILED = 0 ] && echo ALL-PASS
[ $FAILED = 0 ]
